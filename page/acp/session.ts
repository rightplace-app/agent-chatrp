/**
 * One page's view of one chat. The agent belongs to the chat, not to a page:
 * the first page starts it, and any other page (a second window, a reopened
 * tab) attaches to the running one. What is shown comes only from Core's
 * journal of the chat (chatLog.ts), read again whenever the agent or another
 * page wrote something, so every page shows the same conversation. Design
 * §4.4 (one turn), §11.1 and §11.2.
 */
import { startError, type AppletStore } from "../folders.js";
import { askCopies } from "./askCopies.js";
import { AcpRpc, AcpRpcError, errorDetail, errorText } from "./rpc.js";
import { ChatLog, type LogEntry } from "./chatLog.js";
import { addNotice, emptyTranscript, type Attachment, type Transcript } from "./transcript.js";
import type { ContentBlock } from "./prompt.js";
import type { QueueFacts } from "./queue.js";
import { identityBlock, systemPromptParams, textHash } from "./identity.js";
import { guideBlock, splitGuide } from "./callGuide.js";
import { ACP_MODEL_OPTION, optionFor, selectOptions, withPick, type OptionPick } from "./modelCache.js";

export const PROTOCOL_VERSION = 1;
const OUTPUT_EVENT = "@rightplace/agent-chat.output";
const STATUS_EVENT = "@rightplace/agent-chat.status";
/** A page wrote to a chat's agent. Core records the frame but sends no event for it, so the page says so. */
export const WRITTEN_EVENT = "@rightplace/agent-chat.written";
/** Shortest pause between two journal reads while output keeps coming. */
const READ_PAUSE_MS = 40;
/** How long an attached page waits for the page that started the agent to open the conversation before it does so itself. */
const TAKEOVER_MS = 5000;
/** How long a call waits for its agent's model and mode to be chosen, less than a claimed message is held (queue.ts). */
const CHOOSE_WAIT_MS = 8000;
/** How long a chat that is thrown away waits for its provider to delete the conversation. */
const DELETE_WAIT_MS = 3000;
/** How long a provider may take to stop before it is started again. */
const STOP_WAIT_MS = 10_000;

export interface AgentInfo { id: string; name: string; icon: string; version?: string | null; initialModeId?: string | null }
export interface PermissionOption { optionId: string; name: string; kind: string }
export interface PermissionAsk { id: number; title: string; toolKind: string; options: PermissionOption[] }
export interface SessionMode { id: string; name: string; description?: string | null }
export interface AuthMethod { id: string; name: string; description?: string | null; type?: string; _meta?: Record<string, unknown> | null }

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
  /** The sign-in method the provider is working on, and why the last sign-in failed. */
  signingIn?: string | null;
  signInError?: string | null;
  error: string | null;
  /** The step of `starting`; null in every other phase. */
  startStep: StartStep | null;
  /** The folder the agent runs in, once Core has started it. */
  cwd: string | null;
  /** The session option (such as the model) a change was asked for and not answered yet. */
  changing?: string | null;
  /** Options the person chose that the provider does not have yet; they are set before the next message goes out. */
  picked?: readonly OptionPick[];
  /** When the current phase began (ms since epoch), for elapsed time. */
  since: number;
}

/** What the session needs from the Applet: its own methods and event listening. */
export interface SessionHost {
  call(method: "startAgent" | "sendToAgent" | "stopAgent" | "readChat" | "forgetChat", params: Record<string, unknown>): Promise<unknown>;
  listen(event: string, handler: (payload: unknown) => void): Promise<() => void>;
  /** Tells every page of the Applet, in every window. */
  emit(event: string, payload: unknown): Promise<unknown>;
  /** What this computer remembers for the whole Applet; without it no hidden copy is made (askCopy). */
  store?: AppletStore;
}

/** Who the chat's agent is, when it was called by name (identity.ts). */
export interface CalledAs {
  text: string;
  /** Hash of the text its provider was given last; null for a chat that has none yet. */
  given: string | null;
  /** The agent's own model and mode, when it has them. */
  model: string | null;
  mode: string | null;
  /** The Memory silos it may search. */
  silos: string[];
  /** The provider has the text with this hash now. */
  onGiven(hash: string): void;
}

/** How the model of a plain chat calls agents, and the hash of what it was told last. */
export type Guide = Pick<CalledAs, "text" | "given" | "onGiven">;

export class AgentSession {
  private toGuide: Guide | null = null;
  /** The silos the program was last given; null for a plain chat. */
  private silos: string | null = null;
  private state: SessionState = { phase: "starting", transcript: emptyTranscript(), sessionId: null, modes: [], permissions: [], authMethods: [], error: null, startStep: "process", cwd: null, since: Date.now() };
  private readonly log: ChatLog;
  private readonly rpc: AcpRpc;
  private unlisten: (() => void)[] = [];
  private listening: Promise<void> | null = null;
  private left = false;
  private lastChange = 0;
  private picks: readonly OptionPick[] = [];
  private settingPicks: Promise<void> | null = null;
  /** The next message is a call: it goes out with the agent's model and mode, whatever the chat had. */
  private calling = false;
  private folder: string | null = null;
  private previousSessionId: string | null = null;
  /** The provider's conversation this chat begins as a copy of (`session/fork`). */
  private forkOf: string | null = null;
  private forkAt: string | null = null;
  /** Told of the copy as soon as the provider has made it. */
  private onCopied: ((sessionId: string) => Promise<void>) | null = null;
  /** The mode chosen on this page, also while the provider was not running. */
  private chosenMode: string | null = null;
  /** Set when a start fails; cleared by the next start. */
  private failure: string | null = null;
  /** The prompt this page is writing; the turn shows before the journal has it. */
  private sending: number | null = null;
  private reading: Promise<void> | null = null;
  private unread = false;
  /** The journal has been read to its end once. */
  private caughtUp = false;
  /**
   * Core has said which process the chat has now. Before that the journal may
   * end in a turn that no longer runs: quitting the app writes no exit entry.
   */
  private attached = false;
  private waiters: (() => void)[] = [];
  readonly stderr: string[] = [];
  /** The provider's error output since the last prompt was sent. */
  private turnStderr: string[] = [];

  constructor(
    private readonly host: SessionHost,
    readonly key: string,
    readonly agent: AgentInfo,
    private readonly onChange: (state: SessionState) => void,
    private readonly onSessionId: (sessionId: string) => void,
    /** The mode the person last chose for this provider, and where a new choice is kept. */
    private readonly modes: { last(): Promise<string | null>; chosen(modeId: string): void } = { last: async () => null, chosen: () => {} },
    private as: CalledAs | null = null,
    picks: readonly OptionPick[] = [],
  ) {
    this.picks = picks;
    if (picks.length) this.state = { ...this.state, picked: picks };
    this.log = new ChatLog(agent.name);
    this.rpc = new AcpRpc((line) => this.host.call("sendToAgent", { key: this.key, text: line }).then(() => {
      void this.read();
      void this.host.emit(WRITTEN_EVENT, { key: this.key }).catch(() => {});
    }));
  }

  get snapshot(): SessionState {
    return this.state;
  }

  private phase(): Phase {
    const { log } = this;
    if (this.failure !== null) return "failed";
    if (log.exited && !log.running) return this.state.startStep || this.again ? "starting" : "ended";
    if (log.opening === "auth") return "auth";
    if (log.opening !== "opened") return "starting";
    if ((this.sending !== null && log.awaits(this.sending)) || log.turnOpen) return "turn";
    return log.authNeeded ? "auth" : "ready";
  }

  /** Publishes what the journal (and this page's own failure) say now. */
  private publish(patch: Partial<{ [K in "cwd" | "startStep" | "changing" | "picked"]: SessionState[K] }> = {}): void {
    if (this.left) return;
    const { log } = this;
    const phase = this.phase();
    this.state = {
      ...this.state,
      ...patch,
      phase,
      transcript: log.transcript,
      sessionId: log.sessionId,
      modes: log.modes,
      authMethods: log.authMethods,
      signingIn: log.signingIn,
      signInError: log.signInError && errorText(log.signInError),
      permissions: log.permissions.map(permissionAsk),
      error: this.failure,
      since: phase === this.state.phase ? this.state.since : Date.now(),
    };
    if (phase !== "starting") this.state.startStep = null;
    this.onChange(this.state);
  }

  /** Starts the chat's agent, or attaches to it when it already runs. */
  async start(previousSessionId: string | null, folder?: string | null): Promise<void> {
    this.attached = false;
    this.previousSessionId = previousSessionId;
    this.folder = folder ?? null;
    this.failure = null;
    this.stderr.length = 0;
    this.state = { ...this.state, startStep: "process" };
    this.publish();
    try {
      await this.listen();
      // The conversation so far shows at once, before the agent is up.
      await this.read();
      // `folder` is relative to the project folder, or absolute outside it; none runs the provider in the project folder.
      const started = (await this.host.call("startAgent", { key: this.key, agentId: this.agent.id, ...(folder ? { cwd: folder } : {}), ...this.reach() })) as { cwd?: string; alreadyRunning?: boolean };
      if (this.left) return;
      const cwd = started?.cwd;
      if (!cwd) throw new Error("Core did not report the agent's folder");
      this.publish({ cwd, startStep: "session" });
      await this.read();
      this.attached = true;
      this.publish();
      await this.openConversation(cwd, !started.alreadyRunning);
    } catch (error) {
      this.attached = true;
      if (this.again && !this.left) {
        this.again = false;
        return this.start(this.previousSessionId, this.folder);
      }
      if (!this.left) this.fail(startError(error, this.folder));
    }
  }

  /** A conversation of its own begins here: not one that is opened again, copied or run for an agent. */
  get isNew(): boolean {
    return this.previousSessionId === null && this.forkOf === null && this.as === null;
  }

  /** Whether the provider copies a conversation, and opens the copy with what was said. */
  get canFork(): boolean {
    const sessions = this.log.capabilities.sessionCapabilities as { fork?: unknown } | undefined;
    return !!sessions?.fork && this.log.capabilities.loadSession === true;
  }

  /**
   * Starts this chat as a copy of the provider's conversation `sessionId`, in
   * the mode that conversation is in. The other chat is not touched: the copy
   * is made by this chat's own process. With `cursorId` the copy ends there.
   * Throws when there is no copy.
   */
  async startFork(sessionId: string, folder: string | null, modeId: string | null, cursorId?: string): Promise<void> {
    this.forkOf = sessionId;
    this.forkAt = cursorId ?? null;
    this.chosenMode = modeId;
    await this.start(null, folder);
    if (this.failure !== null) throw new Error(this.failure);
  }

  /** Whether `askCopy` can answer: a plain chat whose provider copies conversations and deletes the copy again. */
  get canAskCopy(): boolean {
    const sessions = this.log.capabilities.sessionCapabilities as { delete?: unknown } | undefined;
    return !!this.host.store && this.canFork && !!sessions?.delete && this.as === null && !!this.log.sessionId;
  }

  /**
   * The answer to `text` from a copy of this conversation that nobody sees and that is removed again, here and at
   * the provider. This chat gets nothing: no message, nothing in its history or its context. A copy left behind by
   * a window that closed in the middle is removed the next time.
   */
  async askCopy(text: string): Promise<string> {
    const from = this.log.sessionId;
    if (!from) throw new Error("the chat has no conversation yet");
    const copy = new AgentSession(this.host, `ask-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`, this.agent, () => {}, () => {});
    const copies = askCopies(this.host.store, this.agent.id);
    // Written down before it exists: a copy that cannot be remembered is not made.
    await copies.remember({ key: copy.key, sessionId: null, at: Date.now() });
    copy.onCopied = (sessionId) => copies.remember({ key: copy.key, sessionId, at: Date.now() });
    try {
      await copy.startFork(from, this.folder, null);
      void this.removeLeft(copy, copies).catch(() => {});
      const before = copy.snapshot.transcript.items.length;
      if (!(await copy.prompt(text))) throw new Error("the copy did not answer");
      return copy.snapshot.transcript.items.slice(before).map((item) => (item.kind === "agent" ? item.text : "")).join("");
    } finally {
      // Kept in mind when it could not be removed, for the next time.
      await copy.discard().then((gone) => (gone ? copies.forget(copy.key) : undefined)).catch(() => {});
    }
  }

  private async removeLeft(copy: AgentSession, copies: ReturnType<typeof askCopies>): Promise<void> {
    for (const left of await copies.leftBehind()) {
      if (left.sessionId) await copy.rpc.request("session/delete", { sessionId: left.sessionId });
      await this.host.call("stopAgent", { key: left.key }).catch(() => {});
      await forgetChat(this.host, left.key);
      await copies.forget(left.key);
    }
  }

  /** Takes the conversation back to a cursor with `rewind`; the provider says so in the journal, for every page. */
  async rewind(cursorId: string): Promise<void> {
    if (!this.log.sessionId || this.phase() !== "ready") throw new Error("the chat is working");
    await this.rpc.request("session/rewind", { sessionId: this.log.sessionId, cursorId });
  }

  /** Starts again a chat whose agent ended (idle limit, a crash, Core restarted) and continues its conversation. */
  restart(): Promise<void> {
    return this.start(this.log.sessionId ?? this.previousSessionId, this.folder);
  }

  /**
   * Opens the ACP conversation: `initialize`, then `session/load` or
   * `session/new`. The page that started the agent does it; a page that
   * attached follows the journal, and takes over only when nothing moves (the
   * starting page went away in the middle).
   */
  private async openConversation(cwd: string, mine: boolean): Promise<void> {
    this.opens = true;
    try {
      await this.openUntilReady(cwd, mine);
    } finally {
      this.opens = false;
    }
  }

  private async openUntilReady(cwd: string, mine: boolean): Promise<void> {
    const { log } = this;
    let opener = mine;
    while (!this.left) {
      if (log.exited) throw new Error("The agent stopped while starting.");
      if (log.opening === "opened") break;
      if (log.opening === "failed") throw log.openError ? new AcpRpcError(log.openError) : new Error("the conversation did not open");
      if (log.opening === "auth") {
        // A copy has nobody to sign in for it.
        if (this.forkOf) throw new Error(`${this.agent.name} asks you to sign in.`);
        await this.changed();
        continue;
      }
      const waiting = log.opening === "initializing" || log.opening === "opening";
      if (waiting || !opener) {
        const at = log.seq;
        await this.changed(waiting ? undefined : TAKEOVER_MS);
        if (!waiting && log.seq === at) opener = true;
        continue;
      }
      if (log.opening === "none") {
        await this.rpc.request("initialize", {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, auth: { terminal: true }, session: { cursors: {}, rewind: {} } },
          clientInfo: { name: "rightplace-agent-chat", title: "RightPlace Agent Chat", version: "0.1.0" },
        });
      } else {
        // Without a sign-in the conversation waits for one instead of failing.
        await this.openSession(cwd).catch((error) => { if (log.opening !== "auth") throw error; });
      }
    }
    if (this.left) return;
    this.publish();
    await this.setPicks();
  }

  /** `openConversation` runs. */
  private opens = false;
  /** The provider is being stopped to start again (`startAgain`). */
  private again = false;

  private async openSession(cwd: string): Promise<void> {
    if (this.forkOf && !this.previousSessionId) {
      const copy = await this.rpc.request<{ sessionId?: string } | null>("session/fork", { sessionId: this.forkOf, cwd, mcpServers: [], ...(this.forkAt ? { cursorId: this.forkAt } : {}) });
      if (!copy?.sessionId) throw new Error(`${this.agent.name} made no copy of this conversation.`);
      this.previousSessionId = copy.sessionId;
      await this.onCopied?.(copy.sessionId);
    }
    const previous = this.previousSessionId;
    const load = previous !== null && this.log.capabilities.loadSession === true;
    // The mode this chat was in, from its journal, before the provider answers with its own default.
    const before = previous ? this.modeState().current : null;
    if (previous && !load && !this.log.transcript.items.some((item) => item.kind === "user")) {
      this.log.local((t) => addNotice(t, "This agent cannot reopen an earlier conversation, so this is a new one."));
    }
    const system = this.as && systemPromptParams(this.log.capabilities, this.as.text);
    // A new conversation has not been told who it is, whatever an earlier one was.
    if (this.as && !load) this.as.given = null;
    await this.rpc.request(load ? "session/load" : "session/new", { ...(load ? { sessionId: previous } : {}), cwd, mcpServers: [], ...system });
    if (this.log.sessionId) this.onSessionId(this.log.sessionId);
    if (system) this.toldWho();
    // A chat keeps its mode when its provider starts again. A new one starts in
    // its agent's own mode, else in the one the person last chose for the
    // provider, else in the asking mode Core names for it (D10).
    const wanted = this.chosenMode ?? before ?? this.as?.mode ?? (await this.modes.last().catch(() => null)) ?? this.agent.initialModeId;
    if (wanted) await this.useMode(wanted).catch(() => {});
  }

  /** What the program may use of RightPlace: a called agent its silos, a plain chat the tools. */
  private reach(): Record<string, unknown> {
    this.silos = this.as ? this.as.silos.join() : null;
    return this.as ? { silos: this.as.silos } : { tools: true };
  }

  /** The next message calls the agent, as it is now. */
  callAs(as: CalledAs): void {
    this.as = as;
    this.calling = true;
  }

  /** The next message of this plain chat goes out with the guide to calling agents, if its provider has another one. */
  guide(guide: Guide): void {
    this.toGuide = guide.given === textHash(guide.text) ? null : guide;
  }

  /** Before a call goes out: the agent's own model and mode. */
  private async chooseForCall(as: CalledAs): Promise<void> {
    this.calling = false;
    // Other silos than its program was started with hold from now on.
    if (this.silos !== as.silos.join()) {
      await this.host.call("startAgent", { key: this.key, agentId: this.agent.id, ...(this.folder ? { cwd: this.folder } : {}), ...this.reach() });
    }
    const chosen = (async () => {
      await this.useModel(as.model);
      if (as.mode) { this.chosenMode = as.mode; await this.useMode(as.mode).catch(() => {}); }
    })();
    await Promise.race([chosen, new Promise((resolve) => setTimeout(resolve, CHOOSE_WAIT_MS))]);
  }

  private toldWho(): void {
    const hash = textHash(this.as!.text);
    if (this.as!.given === hash) return;
    this.as!.given = hash;
    this.as!.onGiven(hash);
  }

  /** The called agent's own model, when the provider lists it. */
  private async useModel(model: string | null): Promise<void> {
    if (!model) return;
    type Select = { id: string; category?: string | null; currentValue?: string; options?: { value: string }[] };
    const { configOptions, models } = this.log.transcript;
    const option = ((configOptions ?? []) as Select[]).find((o) => o.category === "model" && Array.isArray(o.options));
    const listed = option ? option.options!.some((o) => o.value === model) : models?.availableModels.some((m) => m.modelId === model);
    if (!listed) { this.notice(`${this.agent.name} does not offer the model ${model} now, so its own model is used.`); return; }
    if ((option?.currentValue ?? models?.currentModelId) === model) return;
    await this.setOption(option?.id ?? ACP_MODEL_OPTION, model).catch((error) => this.notice(`The model ${model} could not be chosen: ${error instanceof Error ? error.message : String(error)}`, "error"));
  }

  private listen(): Promise<void> {
    this.listening ??= (async () => {
      const off = [
        await this.host.listen(OUTPUT_EVENT, (payload) => this.onOutput(payload)),
        await this.host.listen(STATUS_EVENT, (payload) => { if (this.isMine(payload)) void this.read(); }),
        await this.host.listen(WRITTEN_EVENT, (payload) => { if (this.isMine(payload)) void this.read(); }),
      ];
      if (this.left) for (const stop of off) stop();
      else this.unlisten.push(...off);
    })();
    return this.listening;
  }

  private isMine(payload: unknown): boolean {
    return (payload as { key?: string } | null)?.key === this.key;
  }

  private onOutput(payload: unknown): void {
    if (!this.isMine(payload)) return;
    const event = payload as { stream?: string; chunk?: string };
    if (event.stream === "stderr" && typeof event.chunk === "string") {
      this.stderr.push(event.chunk);
      if (this.stderr.length > 200) this.stderr.splice(0, this.stderr.length - 200);
      this.turnStderr = [...this.turnStderr, event.chunk].slice(-200);
      return;
    }
    void this.read();
  }

  /**
   * Folds everything new in the journal. One read runs at a time; output that
   * arrives meanwhile is read right after, with a pause that grows with the
   * cost of a read, so a fast answer in a long chat does not keep Core busy.
   * Resolves when a read that began after this call is folded.
   */
  private read(): Promise<void> {
    this.unread = true;
    this.reading ??= this.readAll();
    return this.reading;
  }

  private async readAll(): Promise<void> {
    let failures = 0;
    try {
      while (this.unread && !this.left) {
        this.unread = false;
        const began = Date.now();
        try {
          const page = (await this.host.call("readChat", { id: this.key, after: this.log.seq })) as { entries?: LogEntry[]; more?: boolean } | null;
          failures = 0;
          this.fold(page?.entries ?? []);
          if (page?.more) { this.unread = true; continue; }
          this.caughtUp = true;
        } catch (error) {
          failures += 1;
          if (failures >= 5) throw error;
          this.unread = true;
        }
        if (this.unread) await new Promise((resolve) => setTimeout(resolve, Math.max(READ_PAUSE_MS, 2 * (Date.now() - began))));
      }
    } catch (error) {
      if (!this.left) this.fail(new Error(`The chat could not be read: ${error instanceof Error ? error.message : String(error)}`));
    } finally {
      // In the same step as the loop's last check: output that arrives from
      // here on starts a new read instead of being missed.
      this.reading = null;
    }
  }

  private fold(entries: LogEntry[]): void {
    if (this.left || !entries.length) return;
    const settled = entries.flatMap((entry) => this.log.apply(entry));
    this.publish();
    for (const { id, result, error } of settled) this.rpc.settle(id, result, error);
    if (this.log.exited) this.rpc.close("the agent stopped");
    // Requests this client does not offer: said so, once, by any page.
    for (const { rpcId, method } of this.log.unknownRequests.splice(0)) {
      void this.rpc.answer(rpcId, { error: { code: -32601, message: `${method} is not supported` } }).catch(() => {});
    }
    for (const wake of this.waiters.splice(0)) wake();
  }

  /** Resolves when the journal moved, or after `limit` ms. */
  private changed(limit?: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = limit === undefined ? undefined : setTimeout(resolve, limit);
      this.waiters.push(() => { clearTimeout(timer); resolve(); });
    });
  }

  /** Whether the agent takes a mentioned file whole (`promptCapabilities.embeddedContext`). */
  get embeddedContext(): boolean {
    return this.promptCapabilities.embeddedContext;
  }

  /** The agent's prompt capabilities from `initialize`; not `known` until it answered. */
  get promptCapabilities(): { image: boolean; embeddedContext: boolean; known: boolean } {
    const prompt = this.log.capabilities.promptCapabilities as { image?: unknown; embeddedContext?: unknown } | undefined;
    const known = this.log.opening !== "none" && this.log.opening !== "initializing";
    return { image: prompt?.image === true, embeddedContext: prompt?.embeddedContext === true, known };
  }

  /** Adds a notice to the chat on this page (for example an attachment the agent cannot take). */
  notice(text: string, tone: "info" | "error" = "info"): void {
    this.log.local((t) => addNotice(t, text, tone));
    this.publish();
  }

  /** What the chat's queue goes by (queue.ts). */
  queueFacts(): QueueFacts {
    const { log } = this;
    return {
      phase: this.phase(), known: this.caughtUp && this.attached, permissions: log.permissions.length,
      startSeq: log.startSeq, startedAt: log.startedAt, lastAt: log.lastAt, turnEnd: log.turnEnd,
      sent: (startSeq, id) => log.promptSent(startSeq, id),
    };
  }

  /** How the turn of the last prompt ended; null when it did not (it runs, or its process is gone). */
  get lastTurn(): string | null {
    const { turnEnd, lastPromptSeq } = this.log;
    return turnEnd && turnEnd.seq > lastPromptSeq ? turnEnd.outcome : null;
  }

  /** The tokens that turn used, as its provider says; 0 when it says nothing. */
  get lastTurnTokens(): number {
    return this.lastTurn === null ? 0 : this.log.turnEnd!.tokens;
  }

  /** The id a prompt will carry, before it is written. */
  reserveId(): number {
    return this.rpc.reserveId();
  }

  /**
   * Sends one turn: `text`, or the given content blocks (text first, then
   * mentions; see prompt.ts). Resolves when the turn ended; false when the
   * prompt was not written.
   */
  async prompt(text: string, blocks?: ContentBlock[], attachments?: Attachment[], requestId?: number): Promise<boolean> {
    const sessionId = this.log.sessionId;
    if (!sessionId || !this.opened || this.phase() === "turn") return false;
    // Never with another model than the one shown: a choice made during the start is set first.
    if (this.picks.length) {
      await Promise.race([this.setPicks(), new Promise((resolve) => setTimeout(resolve, CHOOSE_WAIT_MS))]);
      if (this.left || this.phase() === "turn") return false;
      if (this.picks.length) {
        this.notice(`${this.agent.name} has not set ${this.picks[0].label} yet, so the message was not sent.`, "error");
        return false;
      }
    }
    if (this.as && this.calling) {
      await this.chooseForCall(this.as);
      if (this.left || this.phase() === "turn") return false;
    }
    let written = true;
    const prompt: ContentBlock[] = blocks?.length ? [...blocks] : [{ type: "text", text }];
    // A provider without a system prompt of ours, or one that runs on with an
    // older text, is told in front of the message.
    // A command of the provider's is one only at the very start of a message, so
    // what there is to tell waits for the next message.
    const command = text.startsWith("/") && this.log.transcript.commands.some(({ name }) => name === text.slice(1).split(/\s/, 1)[0]);
    const tell = !command && this.as !== null && this.as.given !== textHash(this.as.text);
    const guide = command ? null : this.toGuide;
    if (!command) this.toGuide = null;
    const who = tell ? identityBlock(this.as!.text, this.as!.given !== null) : guide ? guideBlock(guide.text, this.log.transcript.items.some((item) => item.kind === "user" && splitGuide(item.text).guide !== null)) : "";
    if (who) prompt.unshift({ type: "text", text: who });
    let mine: number | null = null;
    this.turnStderr = [];
    try {
      await this.rpc.request("session/prompt", { sessionId, prompt }, (id) => {
        mine = id;
        this.sending = id;
        this.log.remember(id, who + text, attachments);
        this.publish();
      }, requestId);
      if (tell) this.toldWho();
      if (guide) guide.onGiven(textHash(guide.text));
    } catch (error) {
      written = error instanceof AcpRpcError;
      // The journal already shows an error the agent answered with, and an agent that stopped.
      if (!(error instanceof AcpRpcError)) this.log.local((t) => addNotice(t, error instanceof Error ? error.message : String(error), "error"));
      else if (!errorDetail(error.error)) {
        // Without a reason in the answer, what the provider wrote on its error output in this turn may say it.
        const output = this.errorOutput(this.turnStderr);
        if (output) this.log.local((t) => addNotice(t, output, "error"));
      }
    } finally {
      if (this.sending === mine) this.sending = null;
      this.publish();
    }
    return written;
  }

  /** Stop: cancel the turn and answer every pending permission request `cancelled`. */
  async cancel(): Promise<void> {
    const sessionId = this.log.sessionId;
    for (const ask of this.log.permissions) this.answerPermission(ask.seq, null);
    if (sessionId) await this.rpc.notify("session/cancel", { sessionId }).catch(() => {});
  }

  answerPermission(id: number, optionId: string | null): void {
    const ask = this.log.permissions.find((open) => open.seq === id);
    if (!ask) return;
    this.log.permissions = this.log.permissions.filter((open) => open !== ask);
    this.publish();
    const outcome = optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" };
    void this.rpc.answer(ask.rpcId, { result: { outcome } }).catch((error) => this.notice(`The answer was not sent: ${String(error)}`, "error"));
  }

  /** The person's choice of mode: used now, kept for new chats, and used again when an ended provider restarts. */
  async chooseMode(modeId: string): Promise<void> {
    this.chosenMode = modeId;
    this.modes.chosen(modeId);
    if (this.log.running) await this.useMode(modeId);
  }

  /** The provider's modes, from ACP session modes or from its "mode" option, and the one in use. */
  private modeState(): { current: string | null; ids: string[]; optionId: string | null } {
    const { log } = this;
    if (log.modes.length) return { current: log.transcript.currentModeId ?? null, ids: log.modes.map((mode) => mode.id), optionId: null };
    type Select = { id: string; category?: string | null; currentValue?: string; options?: { value: string }[] };
    const option = ((log.transcript.configOptions ?? []) as Select[]).find((o) => o.category === "mode" && Array.isArray(o.options));
    return { current: option?.currentValue ?? null, ids: option?.options?.map((o) => o.value) ?? [], optionId: option?.id ?? null };
  }

  /** Switches to `modeId` when the provider has it and does not use it yet. */
  private async useMode(modeId: string): Promise<void> {
    const { current, ids, optionId } = this.modeState();
    if (current === modeId || !ids.includes(modeId)) return;
    await (optionId === null ? this.setMode(modeId) : this.setOption(optionId, modeId));
  }

  async setMode(modeId: string): Promise<void> {
    const sessionId = this.log.sessionId;
    if (sessionId) await this.rpc.request("session/set_mode", { sessionId, modeId });
  }

  /** The person's choice of an option: set now, or once the conversation is open. A refusal is said in the chat, where the old value stays. */
  async pick(pick: OptionPick): Promise<void> {
    this.picks = withPick(this.picks, pick);
    this.publish({ picked: this.picks });
    if (this.log.opening === "opened" && this.log.running) await this.setPicks();
  }

  private setPicks(): Promise<void> {
    this.settingPicks ??= (async () => {
      // The model first: a provider may list other options for another model.
      for (let next; !this.left && (next = this.picks.find((p) => p.option.category === "model") ?? this.picks[0]);) {
        await this.setPick(next);
        // The person may have chosen another value for it meanwhile.
        this.picks = this.picks.filter((p) => p !== next);
        this.publish({ picked: this.picks });
      }
    })().finally(() => { this.settingPicks = null; });
    return this.settingPicks;
  }

  private async setPick(pick: OptionPick): Promise<void> {
    const option = optionFor(selectOptions(this.state.transcript), pick);
    if (option?.currentValue === pick.value) return;
    const what = pick.option.category === "model" ? "the model" : pick.option.name.toLowerCase();
    if (!option?.options?.some((o) => o.value === pick.value)) {
      const now = option?.options?.find((o) => o.value === option.currentValue)?.name;
      this.notice(`${this.agent.name} does not offer ${what} ${pick.label} now, so ${now ? `${now} is used` : "its own choice is used"}.`);
      return;
    }
    await this.setOption(option.id, pick.value).catch((cause: unknown) =>
      this.notice(`${this.agent.name} did not change ${what}: ${cause instanceof Error ? cause.message : String(cause)}`, "error"));
  }

  /** Changes a session option. `changing` names it until the provider has answered. */
  async setOption(configId: string, value: string | boolean): Promise<void> {
    const sessionId = this.log.sessionId;
    if (!sessionId) return;
    const change = ++this.lastChange;
    this.publish({ changing: configId });
    try {
      await this.sendOption(sessionId, configId, value);
    } finally {
      if (!this.left && change === this.lastChange) this.publish({ changing: null });
    }
  }

  private async sendOption(sessionId: string, configId: string, value: string | boolean): Promise<void> {
    if (configId === ACP_MODEL_OPTION && typeof value === "string") await this.rpc.request("session/set_model", { sessionId, modelId: value });
    else await this.rpc.request("session/set_config_option", { sessionId, configId, value });
  }

  /**
   * Asks the provider to sign the person in with one of its own methods: it
   * opens the browser itself and keeps what it gets; nothing of it comes here.
   * True when it says the sign-in is done. Why it failed is in the state.
   */
  async authenticate(methodId: string): Promise<boolean> {
    if (this.log.signingIn !== null) return false;
    return this.rpc.request("authenticate", { methodId }).then(() => true, () => false);
  }

  /** Whether the provider has this conversation open: a sign-in can be asked before that, or in the middle. */
  get opened(): boolean {
    return this.log.opening === "opened";
  }

  /**
   * Starts the provider again: after a sign-in in its own program, which a
   * running one does not notice, or to end a sign-in nobody finishes (ACP has
   * no way to take `authenticate` back).
   */
  async startAgain(): Promise<void> {
    if (this.again) return;
    this.again = true;
    try {
      const opens = this.opens;
      await this.host.call("stopAgent", { key: this.key });
      // A start that waits for the sign-in sees the end itself and begins anew.
      if (opens) return;
      const until = Date.now() + STOP_WAIT_MS;
      while (!this.left && !this.log.exited && Date.now() < until) await this.changed(500);
      this.again = false;
      if (!this.left) await this.restart();
    } catch (error) {
      this.again = false;
      throw error;
    }
  }

  /** Leaves the chat: this page stops following it and the agent keeps running. */
  leave(): void {
    if (this.left) return;
    this.left = true;
    for (const off of this.unlisten.splice(0)) off();
    this.rpc.close("the chat was closed");
    for (const wake of this.waiters.splice(0)) wake();
  }

  /** Ends the chat's agent, for every page that shows the chat. */
  async stop(): Promise<void> {
    if (this.log.running && this.log.turnOpen) await this.cancel();
    this.leave();
    await this.host.call("stopAgent", { key: this.key }).catch(() => {});
  }

  /** Ends the agent and removes the chat's journal (a new chat nobody sent, a deleted chat). False when a copy may still be at the provider. */
  async discard(): Promise<boolean> {
    if (this.log.running && this.log.turnOpen) await this.cancel();
    // A copy nobody keeps must not stay in the provider's own list of conversations.
    const sessions = this.log.capabilities.sessionCapabilities as { delete?: unknown } | undefined;
    let gone = !this.forkOf || !this.previousSessionId;
    if (this.forkOf && this.log.sessionId && this.log.sessionId !== this.forkOf && sessions?.delete && this.log.running) {
      const asked = this.rpc.request("session/delete", { sessionId: this.log.sessionId }).then(() => { gone = true; }).catch(() => {});
      await Promise.race([asked, new Promise((resolve) => setTimeout(resolve, DELETE_WAIT_MS))]);
    }
    await this.stop();
    await forgetChat(this.host, this.key);
    return gone;
  }

  /** The provider's last error output lines (warnings about deprecations left out), at most 600 characters. */
  errorOutput(chunks: readonly string[] = this.stderr): string {
    const lines = chunks.join("").split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !/DeprecationWarning|--trace-deprecation/.test(line));
    return lines.slice(-8).join("\n").slice(-600);
  }

  private fail(error: unknown): void {
    let message = error instanceof Error ? error.message : String(error);
    // A provider that exits on its own says why only on its error output.
    const output = this.errorOutput();
    if (output && !message.includes(output.slice(0, 80))) message = `${message}\n${output}`;
    this.failure = message;
    this.log.local((t) => addNotice(t, message, "error"));
    this.publish();
  }
}

/** Removes a chat's journal. Core refuses while the agent is still ending, so this waits for it. */
export async function forgetChat(host: SessionHost, id: string): Promise<void> {
  for (let tries = 0; tries < 20; tries += 1) {
    try {
      await host.call("forgetChat", { id });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

function permissionAsk(open: { seq: number; params: unknown }): PermissionAsk {
  const request = open.params as { toolCall?: { title?: string; kind?: string }; options?: PermissionOption[] } | undefined;
  return {
    id: open.seq,
    title: request?.toolCall?.title ?? "The agent asks for permission",
    toolKind: request?.toolCall?.kind ?? "other",
    options: request?.options ?? [],
  };
}
