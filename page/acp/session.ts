/**
 * One chat with one agent: starts the agent through Agent Chat's own methods
 * (which forward to Core's agents.* rows), speaks ACP v1 over its stdin and
 * stdout, and keeps the transcript. Design §4.4 (one turn), plan W7.
 */
import { AcpRpc, AcpRpcError } from "./rpc.js";
import { LineSplitter } from "./lines.js";
import { addNotice, addUserText, applyUpdate, emptyTranscript, type Attachment, type SessionModels, type Transcript } from "./transcript.js";
import type { ContentBlock } from "./prompt.js";

export const PROTOCOL_VERSION = 1;
/** The config option id the picker uses for a provider's ACP session models (session/set_model). */
export const ACP_MODEL_OPTION = "acp-session-model";
const OUTPUT_EVENT = "@rightplace/agent-chat.output";
const STATUS_EVENT = "@rightplace/agent-chat.status";

/** `kind`: `agent` (a program that speaks ACP) or `localModel` (a model on this device, Settings > Providers > Local models). */
export interface AgentInfo { id: string; name: string; icon: string; version?: string | null; initialModeId?: string | null; kind?: "agent" | "localModel" }
export interface PermissionOption { optionId: string; name: string; kind: string }
export interface PermissionAsk { id: number; title: string; toolKind: string; options: PermissionOption[] }
export interface SessionMode { id: string; name: string; description?: string | null }
export interface AuthMethod { id: string; name: string; description?: string | null; type?: string }

export type Phase = "starting" | "ready" | "turn" | "auth" | "ended" | "failed";

/** While starting: the agent's program is starting, or its conversation is being opened. */
export type StartStep = "process" | "session";

export interface SessionState {
  phase: Phase;
  transcript: Transcript;
  sessionId: string | null;
  modes: SessionMode[];
  permissions: PermissionAsk[];
  authMethods: AuthMethod[];
  error: string | null;
  /** The step of `starting`; null in every other phase. */
  startStep: StartStep | null;
  /** The folder the agent runs in, once Core has started it. */
  cwd: string | null;
  /** When the current phase began (ms since epoch), for elapsed time. */
  since: number;
}

/** What the session needs from the Applet: its own methods and event listening. */
export interface SessionHost {
  call(method: "startAgent" | "sendToAgent" | "stopAgent", params: Record<string, unknown>): Promise<unknown>;
  listen(event: string, handler: (payload: unknown) => void): Promise<() => void>;
}

export class AgentSession {
  private state: SessionState = { phase: "starting", transcript: emptyTranscript(), sessionId: null, modes: [], permissions: [], authMethods: [], error: null, startStep: "process", cwd: null, since: Date.now() };
  private readonly splitter = new LineSplitter();
  private readonly rpc: AcpRpc;
  private unlisten: (() => void)[] = [];
  private permissionSeq = 1;
  private readonly answers = new Map<number, (optionId: string | null) => void>();
  private agentCapabilities: Record<string, unknown> = {};
  private initialized = false;
  readonly stderr: string[] = [];

  constructor(
    private readonly host: SessionHost,
    readonly key: string,
    readonly agent: AgentInfo,
    private readonly onChange: (state: SessionState) => void,
    private readonly onSessionId: (sessionId: string) => void,
  ) {
    this.rpc = new AcpRpc((line) => this.host.call("sendToAgent", { key: this.key, text: line }).then(() => {}), {
      notification: (method, params) => this.onNotification(method, params),
      request: (method, params) => this.onRequest(method, params),
    });
  }

  get snapshot(): SessionState {
    return this.state;
  }

  private set(patch: Partial<SessionState>): void {
    const next = { ...this.state, ...patch };
    if (patch.phase && patch.phase !== this.state.phase) {
      next.since = Date.now();
      if (patch.phase !== "starting") next.startStep = null;
    }
    this.state = next;
    this.onChange(this.state);
  }

  private update(fn: (t: Transcript) => Transcript): void {
    this.set({ transcript: fn(this.state.transcript) });
  }

  /** Starts the agent and opens (or reopens) its session. */
  async start(previousSessionId: string | null, folder?: string | null): Promise<void> {
    try {
      type Started = { cwd?: string; alreadyRunning?: boolean };
      // `folder` is relative to the project folder; none runs the provider in the project folder.
      const request = { key: this.key, agentId: this.agent.id, ...(folder ? { cwd: folder } : {}) };
      let started = (await this.host.call("startAgent", request)) as Started;
      // The chat's agent may still run from an earlier page (chats run with
      // the tab closed). This page did not start it and cannot pick up its
      // conversation midway, so it is restarted and the conversation reopened
      // with session/load. Stopping takes a moment; wait for it.
      for (let tries = 0; started?.alreadyRunning && tries < 20; tries += 1) {
        if (tries === 0) await this.host.call("stopAgent", { key: this.key }).catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 250));
        started = (await this.host.call("startAgent", request)) as Started;
      }
      if (started?.alreadyRunning) throw new Error("The chat's provider is still stopping; open the chat again in a moment");
      // Listen once this page's own process runs, so an earlier process's
      // "stopped" never ends this session. The agent speaks only after
      // initialize, which is sent below.
      this.unlisten.push(await this.host.listen(OUTPUT_EVENT, (payload) => this.onOutput(payload)));
      this.unlisten.push(await this.host.listen(STATUS_EVENT, (payload) => this.onStatus(payload)));
      const cwd = started?.cwd;
      if (!cwd) throw new Error("Core did not report the agent's folder");
      this.set({ cwd, startStep: "session" });
      const init = await this.rpc.request<{ agentCapabilities?: Record<string, unknown>; authMethods?: AuthMethod[] }>("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, auth: { terminal: true } },
        clientInfo: { name: "rightplace-agent-chat", title: "RightPlace Agent Chat", version: "0.1.0" },
      });
      this.agentCapabilities = init?.agentCapabilities ?? {};
      this.initialized = true;
      this.set({ authMethods: init?.authMethods ?? [] });
      await this.openSession(cwd, previousSessionId);
    } catch (error) {
      this.fail(error);
    }
  }

  private async openSession(cwd: string, previousSessionId: string | null): Promise<void> {
    type Opened = { sessionId?: string; modes?: { currentModeId?: string; availableModes?: SessionMode[] } | null; configOptions?: unknown[] | null; models?: SessionModels | null };
    let opened: Opened;
    let sessionId: string;
    if (previousSessionId && this.agentCapabilities.loadSession) {
      opened = await this.rpc.request<Opened>("session/load", { sessionId: previousSessionId, cwd, mcpServers: [] });
      sessionId = previousSessionId;
    } else {
      if (previousSessionId) this.update((t) => addNotice(t, "This agent cannot reopen an earlier conversation, so this is a new one."));
      opened = await this.rpc.request<Opened>("session/new", { cwd, mcpServers: [] });
      sessionId = String(opened?.sessionId ?? "");
    }
    if (!sessionId) throw new Error("the agent returned no session");
    const modes = opened?.modes?.availableModes ?? [];
    this.set({ sessionId, modes, phase: "ready" });
    this.update((t) => ({ ...t, currentModeId: opened?.modes?.currentModeId ?? t.currentModeId, configOptions: opened?.configOptions ?? t.configOptions, models: readModels(opened?.models) ?? t.models }));
    this.onSessionId(sessionId);
    // D10: start in the asking mode Core names for this agent, when offered.
    const wanted = this.agent.initialModeId;
    if (!previousSessionId && wanted && modes.some((mode) => mode.id === wanted) && this.state.transcript.currentModeId !== wanted) {
      await this.setMode(wanted).catch(() => {});
    }
  }

  /** Whether the agent takes a mentioned file whole (`promptCapabilities.embeddedContext`). */
  get embeddedContext(): boolean {
    return this.promptCapabilities.embeddedContext;
  }

  /** The agent's prompt capabilities from `initialize`; null until it answered. */
  get promptCapabilities(): { image: boolean; embeddedContext: boolean; known: boolean } {
    const prompt = this.agentCapabilities.promptCapabilities as { image?: unknown; embeddedContext?: unknown } | undefined;
    return { image: prompt?.image === true, embeddedContext: prompt?.embeddedContext === true, known: this.initialized };
  }

  /** Adds a notice to the chat (for example an attachment the agent cannot take). */
  notice(text: string, tone: "info" | "error" = "info"): void {
    this.update((t) => addNotice(t, text, tone));
  }

  /** Sends one turn: `text`, or the given content blocks (text first, then mentions; see prompt.ts). */
  async prompt(text: string, blocks?: ContentBlock[], attachments?: Attachment[]): Promise<void> {
    const sessionId = this.state.sessionId;
    if (!sessionId || this.state.phase === "turn") return;
    this.update((t) => addUserText(t, text, attachments));
    this.set({ phase: "turn", error: null });
    try {
      const prompt = blocks?.length ? blocks : [{ type: "text", text }];
      const result = await this.rpc.request<{ stopReason?: string }>("session/prompt", { sessionId, prompt });
      if (result?.stopReason && result.stopReason !== "end_turn") this.update((t) => addNotice(t, `Stopped: ${result.stopReason}`));
      this.set({ phase: "ready" });
    } catch (error) {
      if (error instanceof AcpRpcError && error.error.code === -32000) {
        this.set({ phase: "auth" });
        const methods = this.state.authMethods;
        this.update((t) =>
          addNotice(t, methods.length ? "The agent asks you to sign in." : `Sign in with ${this.agent.name}'s own program, then send again.`, "error"),
        );
        return;
      }
      // A failed turn is a JSON-RPC error, not a stop reason (phase 0); the session stays usable.
      this.update((t) => addNotice(t, error instanceof Error ? error.message : String(error), "error"));
      this.set({ phase: "ready" });
    }
  }

  /** Stop: cancel the turn and answer every pending permission request `cancelled`. */
  async cancel(): Promise<void> {
    const sessionId = this.state.sessionId;
    for (const [, answer] of this.answers) answer(null);
    this.answers.clear();
    this.set({ permissions: [] });
    if (sessionId) await this.rpc.notify("session/cancel", { sessionId }).catch(() => {});
  }

  answerPermission(id: number, optionId: string | null): void {
    const answer = this.answers.get(id);
    if (!answer) return;
    this.answers.delete(id);
    this.set({ permissions: this.state.permissions.filter((ask) => ask.id !== id) });
    answer(optionId);
  }

  async setMode(modeId: string): Promise<void> {
    const sessionId = this.state.sessionId;
    if (!sessionId) return;
    await this.rpc.request("session/set_mode", { sessionId, modeId });
    this.update((t) => ({ ...t, currentModeId: modeId }));
  }

  async setOption(configId: string, value: string | boolean): Promise<void> {
    const sessionId = this.state.sessionId;
    if (!sessionId) return;
    if (configId === ACP_MODEL_OPTION && typeof value === "string") {
      await this.rpc.request("session/set_model", { sessionId, modelId: value });
      this.update((t) => (t.models ? { ...t, models: { ...t.models, currentModelId: value } } : t));
      return;
    }
    const result = await this.rpc.request<{ configOptions?: unknown[] }>("session/set_config_option", { sessionId, configId, value });
    if (result?.configOptions) this.update((t) => ({ ...t, configOptions: result.configOptions ?? t.configOptions }));
  }

  async authenticate(methodId: string): Promise<void> {
    await this.rpc.request("authenticate", { methodId });
    this.set({ phase: this.state.sessionId ? "ready" : this.state.phase });
  }

  /** Ends the agent process; called when the chat closes or the page unmounts. */
  async stop(): Promise<void> {
    await this.cancel();
    for (const off of this.unlisten.splice(0)) off();
    this.rpc.close("the chat was closed");
    await this.host.call("stopAgent", { key: this.key }).catch(() => {});
    this.set({ phase: "ended" });
  }

  get busy(): boolean {
    return this.state.phase === "turn" || this.state.permissions.length > 0;
  }

  private onOutput(payload: unknown): void {
    const event = payload as { key?: string; stream?: string; chunk?: string };
    if (!event || event.key !== this.key || typeof event.chunk !== "string") return;
    if (event.stream === "stderr") {
      this.stderr.push(event.chunk);
      if (this.stderr.length > 200) this.stderr.splice(0, this.stderr.length - 200);
      return;
    }
    for (const line of this.splitter.feed(event.chunk)) this.rpc.handleLine(line);
  }

  private onStatus(payload: unknown): void {
    const event = payload as { key?: string; status?: string };
    if (!event || event.key !== this.key) return;
    if (event.status === "stopped" || event.status === "failed" || event.status === "success" || event.status === "cancelled") {
      this.rpc.close("the agent stopped");
      // While starting, the pending request fails with this close and fail()
      // reports it with the provider's own error output.
      if (this.state.phase === "starting" || this.state.phase === "failed") return;
      if (this.state.phase !== "ended") {
        this.update((t) => addNotice(t, "The agent stopped.", event.status === "failed" ? "error" : "info"));
        this.set({ phase: "ended", permissions: [] });
      }
    }
  }

  private onNotification(method: string, params: unknown): void {
    if (method !== "session/update") return;
    const update = (params as { update?: Record<string, unknown> })?.update;
    if (update) this.update((t) => applyUpdate(t, update));
  }

  private onRequest(method: string, params: unknown): Promise<unknown> {
    if (method !== "session/request_permission") {
      return Promise.reject(new AcpRpcError({ code: -32601, message: `${method} is not supported` }));
    }
    const request = params as { toolCall?: { title?: string; kind?: string }; options?: PermissionOption[] };
    const id = this.permissionSeq++;
    const ask: PermissionAsk = {
      id,
      title: request?.toolCall?.title ?? "The agent asks for permission",
      toolKind: request?.toolCall?.kind ?? "other",
      options: request?.options ?? [],
    };
    this.set({ permissions: [...this.state.permissions, ask] });
    return new Promise((resolve) => {
      this.answers.set(id, (optionId) =>
        resolve({ outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } }),
      );
    });
  }

  /** The provider's last error output lines (warnings about deprecations left out), at most 600 characters. */
  errorOutput(): string {
    const lines = this.stderr.join("").split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !/DeprecationWarning|--trace-deprecation/.test(line));
    return lines.slice(-8).join("\n").slice(-600);
  }

  private fail(error: unknown): void {
    let message = error instanceof Error ? error.message : String(error);
    // An agent's error often says what went wrong only in `data`.
    if (error instanceof AcpRpcError && error.error.data !== undefined) {
      const data = typeof error.error.data === "string" ? error.error.data : JSON.stringify(error.error.data);
      message = `${message} (${error.error.code}): ${data.slice(0, 600)}`;
    }
    // A provider that exits on its own says why only on its error output.
    const output = this.errorOutput();
    if (output && !message.includes(output.slice(0, 80))) message = `${message}\n${output}`;
    this.update((t) => addNotice(t, message, "error"));
    this.set({ phase: "failed", error: message });
  }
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
