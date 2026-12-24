/**
 * What a chat shows, built from Core's journal of the chat (`agents.read`,
 * ACP client design 11.2): every frame any page wrote to the agent and every
 * line the agent wrote, in one order. Each page that shows the chat folds the
 * same entries, so two windows agree on the messages, the running turn and
 * the open permission requests without talking to each other. Pure: no I/O.
 */
import { errorText, type RpcError } from "./rpc.js";
import { addNotice, addUserPrompt, addUserText, applyUpdate, COMPACT_COMMANDS, compactionOf, emptyTranscript, interruptTools, keepAgents, keepTimes, type Attachment, type SessionModels, type Transcript } from "./transcript.js";

export interface LogEntry { seq: number; at: number; dir: "start" | "in" | "out" | "exit"; text: string; cut?: boolean }

export interface OpenPermission { seq: number; rpcId: number | string; params: unknown }
export interface LogMode { id: string; name: string; description?: string | null }
export interface LogAuthMethod { id: string; name: string; description?: string | null; type?: string; _meta?: Record<string, unknown> | null }

/** How far the current process is with opening the conversation. */
export type Opening = "none" | "initializing" | "initialized" | "opening" | "opened" | "auth" | "failed";

/** -32000 is ACP's "sign in first", and also a number any program may use for an error of its own: the words decide. */
const asksToSignIn = (error: RpcError | undefined): boolean =>
  error?.code === -32000 && /auth|sign.?in|log.?in|credential/i.test(errorText(error));

type Json = Record<string, unknown>;
interface OpenRequest { method: string; params: Json }

/** A response the page's own request may be waiting for. */
export interface Settled { id: number | string; result?: unknown; error?: RpcError }

/** The tokens of a turn, from its answer's `usage`; without those read again from the provider's cache, which every step repeats. */
function turnTokens(usage: unknown): number {
  const { totalTokens, cachedReadTokens } = (usage ?? {}) as Record<string, unknown>;
  return Math.max(0, Math.round((Number(totalTokens) || 0) - (Number(cachedReadTokens) || 0)));
}

export class ChatLog {
  /** The last entry folded. */
  seq = 0;
  /** When it was written (ms). */
  lastAt = 0;
  /** The entry and the time of the latest process start. */
  startSeq = 0;
  startedAt = 0;
  /** How the last turn ended: the provider's stop reason, or `failed`; and the tokens it says it used. */
  turnEnd: { seq: number; outcome: string; tokens: number } | null = null;
  /** The entry of the last prompt written. */
  lastPromptSeq = 0;
  /** The entry of every prompt written, by request id. */
  private readonly prompts = new Map<string, number>();
  /** A process has started and has not ended. */
  running = false;
  exited = false;
  opening: Opening = "none";
  /** Why the conversation did not open (the provider's error). */
  openError: RpcError | null = null;
  capabilities: Json = {};
  authMethods: LogAuthMethod[] = [];
  modes: LogMode[] = [];
  sessionId: string | null = null;
  /** The provider asked for a sign-in and has not had one since. */
  authNeeded = false;
  /** The sign-in the provider is working on (its method), and why the last one failed. */
  signingIn: string | null = null;
  signInError: RpcError | null = null;
  permissions: OpenPermission[] = [];
  /** Agent requests this client does not offer, not answered yet. */
  unknownRequests: { rpcId: number | string; method: string }[] = [];

  private shown: Transcript = emptyTranscript();
  /** Where the provider last said how full the context is. */
  private usageSeq = 0;
  /** What was known of the context before a reload, and the model it was measured for. */
  private before: (Pick<Transcript, "usage" | "compacted"> & { model: string | null }) | null = null;
  /** The conversation the agent replays while `session/load` runs. */
  private replay: Transcript | null = null;
  private readonly requests = new Map<string, OpenRequest>();
  /** What this page typed for its own prompts, by request id (text and thumbnails as typed). */
  private readonly typed = new Map<string, { text: string; attachments?: Attachment[] }>();

  constructor(private readonly agentName: string) {}

  get transcript(): Transcript {
    // The earlier conversation stays on screen until the replay is complete.
    return this.replay && !this.shown.items.length ? this.replay : this.shown;
  }

  get turnOpen(): boolean {
    for (const request of this.requests.values()) if (request.method === "session/prompt") return true;
    return false;
  }

  /** Whether prompt `id` was written to the process that started at entry `startSeq`. */
  promptSent(startSeq: number, id: number): boolean {
    return (this.prompts.get(String(id)) ?? 0) > startSeq;
  }

  /** Changes what is shown on this page only (a notice). */
  local(fn: (t: Transcript) => Transcript): void {
    this.shown = fn(this.shown);
  }

  /** Remembers how this page's prompt `id` was typed; it is shown when its frame arrives. */
  remember(id: number | string, text: string, attachments?: Attachment[]): void {
    this.typed.set(String(id), { text, attachments });
  }

  /** Whether this page's prompt `id` has not reached the journal yet. */
  awaits(id: number | string): boolean {
    return this.typed.has(String(id));
  }

  /** Folds one entry; returns the responses in it. Entries already folded are skipped. */
  apply(entry: LogEntry): Settled[] {
    if (entry.seq <= this.seq) return [];
    this.seq = entry.seq;
    this.lastAt = entry.at;
    if (entry.dir === "start") { this.processStarted(); return []; }
    if (entry.dir === "exit") { this.processEnded(entry.text); return []; }
    if (entry.cut) return [];
    const settled: Settled[] = [];
    for (const line of entry.text.split("\n")) {
      const message = parse(line);
      if (!message) continue;
      if (entry.dir === "in") this.sent(message);
      else {
        const response = this.received(message, entry.seq);
        if (response) settled.push(response);
      }
    }
    return settled;
  }

  private update(fn: (t: Transcript) => Transcript): void {
    if (this.replay) this.replay = fn(this.replay);
    else this.shown = fn(this.shown);
  }

  private processStarted(): void {
    this.startSeq = this.seq;
    this.startedAt = this.lastAt;
    this.running = true;
    this.exited = false;
    this.opening = "none";
    this.openError = null;
    this.authNeeded = false;
    this.signingIn = null;
    this.signInError = null;
    this.endReplay(false);
    this.requests.clear();
    this.permissions = [];
    this.unknownRequests = [];
  }

  private processEnded(record: string): void {
    const status = (parse(record)?.status as string | undefined) ?? "";
    const midTurn = this.turnOpen;
    this.running = false;
    this.exited = true;
    this.endReplay(false);
    this.requests.clear();
    this.permissions = [];
    this.unknownRequests = [];
    if (midTurn) this.turnEnd = { seq: this.seq, outcome: "failed", tokens: 0 };
    if (midTurn) this.update((t) => addNotice(t, "The agent stopped before it finished.", "error"));
    else if (status === "failed" && this.opening === "opened") this.update((t) => addNotice(t, "The agent stopped.", "error"));
  }

  private endReplay(complete: boolean): void {
    if (this.replay && (complete ? this.replay.items.length > 0 : !this.shown.items.length)) {
      this.shown = keepAgents({ ...this.replay, items: keepTimes(this.replay.items, this.shown.items) }, this.shown);
    }
    this.replay = null;
    // Reached only between processes and when a reload ends, so no call shown here is still running.
    this.shown = interruptTools(this.shown);
  }

  private sent(message: Json): void {
    const id = message.id as number | string | undefined;
    const method = typeof message.method === "string" ? message.method : null;
    if (id === undefined || id === null) return;
    if (!method) {
      // A page answered an agent request.
      this.permissions = this.permissions.filter((ask) => ask.rpcId !== id);
      this.unknownRequests = this.unknownRequests.filter((ask) => ask.rpcId !== id);
      return;
    }
    const params = (message.params ?? {}) as Json;
    this.requests.set(String(id), { method, params });
    if (method === "initialize") this.opening = "initializing";
    if (method === "authenticate") { this.signingIn = String(params.methodId ?? ""); this.signInError = null; }
    if (method === "session/new" || method === "session/load") {
      this.opening = "opening";
      this.openError = null;
      // The same conversation is as full as before, and not every provider says so again.
      this.before = method === "session/load" ? { usage: this.shown.usage, compacted: this.shown.compacted, model: modelOf(this.shown) } : null;
      if (method === "session/load") this.replay = emptyTranscript();
      else if (this.shown.items.some((item) => item.kind === "user")) {
        this.shown = { ...addNotice(this.shown, "This agent cannot reopen an earlier conversation, so this is a new one."), usage: null, compacted: undefined };
      }
    }
    if (method === "session/prompt") {
      this.prompts.set(String(id), this.seq);
      this.lastPromptSeq = this.seq;
      this.authNeeded = false;
      const own = this.typed.get(String(id));
      this.typed.delete(String(id));
      this.update((t) => (own ? addUserText(t, own.text, own.attachments, this.lastAt) : addUserPrompt(t, params.prompt, this.lastAt)));
    }
  }

  private received(message: Json, seq: number): Settled | null {
    const id = message.id as number | string | undefined | null;
    const method = typeof message.method === "string" ? message.method : null;
    const hasId = id !== undefined && id !== null;
    if (method && hasId) {
      if (method === "session/request_permission") this.permissions = [...this.permissions, { seq, rpcId: id, params: message.params }];
      else this.unknownRequests.push({ rpcId: id, method });
      return null;
    }
    if (method) {
      const update = (message.params as { update?: Json } | undefined)?.update;
      if (method === "session/update" && update) {
        const at = this.replay ? undefined : this.lastAt;
        const from = (message.params as Json).sessionId;
        const other = typeof from === "string" && this.sessionId !== null && from !== this.sessionId ? from : undefined;
        this.update((t) => applyUpdate(t, update, at, other));
        if (update.sessionUpdate === "usage_update" && !other) this.usageSeq = seq;
        const compacted = this.replay || other ? null : compactionOf(update, this.lastAt);
        if (compacted) this.update((t) => ({ ...t, compacted }));
      }
      return null;
    }
    if (!hasId) return null;
    const request = this.requests.get(String(id));
    this.requests.delete(String(id));
    const error = message.error ? (message.error as RpcError) : undefined;
    if (request?.method === "session/prompt") {
      // A compacted chat is smaller than was last told. How full it is now, not every provider says before its next answer.
      const asked = String(id), from = this.prompts.get(asked);
      if (!error && isCompact(request.params.prompt) && from !== undefined && this.usageSeq < from && this.shown.usage) this.shown = { ...this.shown, usage: { ...this.shown.usage, used: 0 } };
      const result = message.result as Json | null | undefined;
      this.turnEnd = { seq, outcome: error ? "failed" : typeof result?.stopReason === "string" ? result.stopReason : "end_turn", tokens: turnTokens(result?.usage) };
    }
    if (request) this.answered(request, message.result as Json | null | undefined, error);
    return { id, result: message.result, error };
  }

  private answered(request: OpenRequest, result: Json | null | undefined, error: RpcError | undefined): void {
    const { method, params } = request;
    if (method === "initialize") {
      if (error) { this.opening = "failed"; this.openError = error; return; }
      this.opening = "initialized";
      this.capabilities = (result?.agentCapabilities as Json) ?? {};
      this.authMethods = (result?.authMethods as LogAuthMethod[]) ?? [];
    } else if (method === "session/new" || method === "session/load") {
      this.endReplay(!error);
      const sessionId = method === "session/load" ? String(params.sessionId ?? "") : String(result?.sessionId ?? "");
      if (asksToSignIn(error)) { this.opening = "auth"; this.authNeeded = true; return; }
      if (error || !sessionId) {
        this.opening = "failed";
        this.openError = error ?? { code: -32603, message: "the agent returned no session" };
        return;
      }
      this.opening = "opened";
      this.sessionId = sessionId;
      const modes = result?.modes as { currentModeId?: string; availableModes?: LogMode[] } | null | undefined;
      this.modes = modes?.availableModes ?? [];
      this.shown = {
        ...this.shown,
        currentModeId: modes?.currentModeId ?? this.shown.currentModeId,
        configOptions: (result?.configOptions as unknown[] | null | undefined) ?? this.shown.configOptions,
        models: readModels(result?.models) ?? this.shown.models,
      };
      if (this.before) {
        const { usage, compacted, model } = this.before;
        this.shown = { ...this.shown, compacted };
        // Another model has another size, which is unknown until the provider reports it.
        if (usage?.used && !this.shown.usage?.used) this.shown.usage = modelOf(this.shown) === model ? usage : { ...usage, size: 0 };
      }
      this.before = null;
    } else if (method === "session/prompt") {
      if (this.turnEnd?.outcome !== "end_turn") this.update(interruptTools);
      if (error?.code === -32000) {
        this.authNeeded = true;
        this.update((t) => addNotice(t, this.authMethods.length ? "The agent asks you to sign in." : `Sign in with ${this.agentName}'s own program, then send again.`, "error"));
      } else if (error) {
        // A failed turn is a JSON-RPC error, not a stop reason (phase 0); the session stays usable.
        this.update((t) => addNotice(t, errorText(error), "error"));
      } else {
        const reason = result?.stopReason;
        if (typeof reason === "string" && reason !== "end_turn") this.update((t) => addNotice(t, `Stopped: ${reason}`));
      }
    } else if (method === "authenticate") {
      this.signingIn = null;
      this.signInError = error ?? null;
      if (error) return;
      this.authNeeded = false;
      // The conversation that could not open without a sign-in opens now.
      if (this.opening === "auth") this.opening = "initialized";
    } else if (error) {
      return;
    } else if (method === "session/set_mode") {
      this.update((t) => ({ ...t, currentModeId: String(params.modeId ?? t.currentModeId) }));
    } else if (method === "session/set_model") {
      this.update((t) => (t.models ? { ...t, models: { ...t.models, currentModelId: String(params.modelId) } } : t));
    } else if (method === "session/set_config_option" && Array.isArray(result?.configOptions)) {
      this.update((t) => ({ ...t, configOptions: result.configOptions as unknown[] }));
    }
  }
}

function parse(text: string): Json | null {
  if (!text.trim()) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" ? (value as Json) : null;
  } catch {
    return null;
  }
}

/** Whether a prompt is only the provider's command to compact the chat. */
const isCompact = (prompt: unknown) => Array.isArray(prompt) && prompt.length === 1 && COMPACT_COMMANDS.some((name) => (prompt[0] as { text?: unknown })?.text === `/${name}`);

/** The model a transcript says is in use. */
function modelOf({ configOptions, models }: Transcript): string | null {
  const option = ((configOptions ?? []) as { category?: string | null; currentValue?: string }[]).find((o) => o.category === "model");
  return option?.currentValue ?? models?.currentModelId ?? null;
}

/** The `models` a provider sends with session/new or session/load, when it is well formed. */
function readModels(value: unknown): SessionModels | null {
  const models = value as { availableModels?: unknown; currentModelId?: unknown } | null | undefined;
  if (!models || !Array.isArray(models.availableModels)) return null;
  const availableModels = models.availableModels
    .filter((m): m is { modelId: string; name?: unknown; description?: unknown } => typeof (m as { modelId?: unknown })?.modelId === "string")
    .map((m) => ({ modelId: m.modelId, name: typeof m.name === "string" && m.name ? m.name : m.modelId, description: typeof m.description === "string" ? m.description : null }));
  return availableModels.length ? { availableModels, currentModelId: typeof models.currentModelId === "string" ? models.currentModelId : null } : null;
}
