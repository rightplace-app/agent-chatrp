/**
 * Messages that wait for a chat's turn to end. The list is in the Applet's
 * device database, so every page of the chat shows the same one and it
 * survives a restart. Any page that runs the chat sends from it: it claims a
 * message with the JSON-RPC id the prompt will carry, and the message leaves
 * the list once Core's journal shows that prompt. Core writes the journal
 * before the provider gets the frame, so the journal alone says whether a
 * message went out. Nothing is ever sent again by itself: a message that was
 * claimed and is not in the journal goes back, and the queue pauses.
 * Design: rightplace-project docs/proposals/2026-12-21-agent-chat-composer-queue-git-design.md, section 3.
 */
import type { Mention } from "./prompt.js";
import type { PendingAttachment } from "./attachments.js";
import type { Phase } from "./session.js";

export const QUEUE_EVENT = "@rightplace/agent-chat.queue";
export const MAX_QUEUED = 20;
/** A claim whose prompt is not in the journal after this long was not sent. */
export const CLAIM_MS = 15_000;
/** A chat opened when nothing happened for this long does not start sending by itself. */
const QUIET_MS = 10_000;
/** A message is written this long before its provider starts at most, when it is what started it. */
const START_SLACK_MS = 5_000;
const RETRY_MS = 1_000;

export type AttachmentInfo = Omit<PendingAttachment, "data">;
export interface QueuedMessage { text: string; typed?: string; mentions?: Mention[]; attachments?: AttachmentInfo[] }
export interface QueueRow {
  id: string;
  state: "queued" | "sending";
  message: QueuedMessage;
  claimedAt: number | null;
  requestId: number | null;
  startSeq: number | null;
  createdAt: number;
}
export interface QueueView { rows: QueueRow[]; paused: string | null }

/** What the chat's session knows, from Core's journal. */
export interface QueueFacts {
  phase: Phase;
  /** The journal has been read to its end, and belongs to the process the chat has now. */
  known: boolean;
  permissions: number;
  /** Journal entry and time of the running process's start. */
  startSeq: number;
  startedAt: number;
  lastAt: number;
  /** How the last turn ended: ACP's stop reason, or `failed`. */
  turnEnd: { seq: number; outcome: string } | null;
  sent(startSeq: number, requestId: number): boolean;
}

/** What this page has already reacted to. */
export interface QueueMemory { settled: boolean; phase: Phase | null; turnSeq: number }
export const freshMemory = (): QueueMemory => ({ settled: false, phase: null, turnSeq: 0 });

export type QueueStep =
  | { do: "nothing" }
  | { do: "wait"; ms: number }
  | { do: "remove"; id: string }
  | { do: "release"; id: string }
  | { do: "pause"; reason: string }
  | { do: "send"; row: QueueRow; force: boolean };

export interface QueueSituation {
  view: QueueView;
  facts: QueueFacts;
  memory: QueueMemory;
  /** Messages the person sent just now on this page: they go first, also while the queue is paused. */
  now: ReadonlySet<string>;
  /** The message this page is sending. */
  inFlight: string | null;
  /** The message being edited on this page; it is not sent meanwhile. */
  editing: string | null;
  time: number;
}

const STOPPED: Partial<Record<Phase, string>> = { ended: "ended", failed: "failed-start", auth: "signin" };

/** The one next thing to do for a chat's queue. Pure except for `memory`, which it brings up to date. */
export function nextStep({ view, facts, memory, now, inFlight, editing, time }: QueueSituation): QueueStep {
  if (!facts.known) return { do: "nothing" };
  const taken = view.rows.find((row) => row.state === "sending");
  if (taken) {
    if (taken.requestId !== null && facts.sent(taken.startSeq ?? 0, taken.requestId)) return { do: "remove", id: taken.id };
    if (taken.id === inFlight) return { do: "nothing" };
    const left = (taken.claimedAt ?? 0) + CLAIM_MS - time;
    return left <= 0 ? { do: "release", id: taken.id } : { do: "wait", ms: left };
  }
  if (facts.phase === "starting") { memory.phase = "starting"; return { do: "nothing" }; }

  const waiting = view.rows;
  const { phase, turnEnd } = facts;
  const firstLook = !memory.settled;
  const entered = memory.phase !== phase;
  const ended = !firstLook && turnEnd && turnEnd.seq > memory.turnSeq ? turnEnd.outcome : null;
  memory.settled = true;
  memory.phase = phase;
  memory.turnSeq = Math.max(memory.turnSeq, turnEnd?.seq ?? 0);
  if (!waiting.length) return { do: "nothing" };

  const stopped = STOPPED[phase];
  if (stopped) return entered && (view.paused !== stopped || now.size) ? { do: "pause", reason: stopped } : { do: "nothing" };
  if (view.paused === null) {
    if (ended && ended !== "end_turn" && ended !== "cancelled") return { do: "pause", reason: ended === "failed" ? "failed" : `turn:${ended}` };
    // Opening a chat is not a wish to send what was left in it.
    const left = waiting.some((row) => !now.has(row.id) && (row.createdAt < facts.startedAt - START_SLACK_MS || time - facts.lastAt > QUIET_MS));
    if (firstLook && phase === "ready" && left) return { do: "pause", reason: "waiting" };
  }
  if (phase !== "ready" || facts.permissions > 0 || inFlight) return { do: "nothing" };
  const asked = waiting.find((row) => now.has(row.id));
  if (asked) return { do: "send", row: asked, force: true };
  if (view.paused !== null || waiting[0].id === editing) return { do: "nothing" };
  return { do: "send", row: waiting[0], force: false };
}

/** Why the queue is paused, in words. */
export function pauseText(reason: string): string {
  switch (reason) {
    case "stopped": return "You pressed Stop";
    case "failed": return "The last turn failed";
    case "ended": return "The provider stopped";
    case "failed-start": return "The provider could not start";
    case "signin": return "Sign-in needed";
    case "unsent": return "A message was not sent";
    case "waiting": return "Waiting since you were away";
    case "archived": return "The chat was archived";
    default: return reason.startsWith("turn:") ? `The last turn ended early (${reason.slice(5).replace(/_/g, " ")})` : "Paused";
  }
}

export interface QueueHost {
  call(method: "listQueue" | "addQueued" | "editQueued" | "moveQueued" | "removeQueued" | "claimQueued" | "releaseQueued" | "pauseQueue", params: Record<string, unknown>): Promise<unknown>;
  emit(event: string, payload: unknown): Promise<unknown>;
}

export interface QueueSession {
  queueFacts(): QueueFacts;
  reserveId(): number;
  restart(): Promise<void>;
  cancel(): Promise<void>;
}

/** `sent`: the provider has it; `unsent`: it was not written; `nothing`: there was nothing to send. */
export type SendOutcome = "sent" | "unsent" | "nothing";
export type SendMessage = (message: QueuedMessage, data: string[], requestId: number) => Promise<SendOutcome>;

const newQueuedId = () => `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const PAGE_ID = `page-${Math.random().toString(36).slice(2, 12)}`;

/** One page's hold on one chat's queue. */
export class ChatQueue {
  view: QueueView = { rows: [], paused: null };
  private loaded = false;
  private closed = false;
  private readonly memory = freshMemory();
  private readonly now = new Set<string>();
  private inFlight: string | null = null;
  private editing: string | null = null;
  private running = false;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly host: QueueHost,
    private readonly key: string,
    private readonly session: QueueSession,
    private readonly send: SendMessage,
    private readonly onChange: (view: QueueView) => void,
    private readonly onError: (error: unknown) => void,
    private readonly page = PAGE_ID,
  ) {}

  /** Reads the list again (another page changed it) and goes on. */
  async changed(): Promise<void> {
    await this.load();
    this.look();
  }

  /** The chat moved on: see whether something is due. */
  look(): void {
    if (this.running) { this.again = true; return; }
    this.running = true;
    void this.work().catch((error) => { if (!this.closed) this.onError(error); }).finally(() => { this.running = false; });
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
  }

  /** `at once`: the person sent it with no turn running, so it does not wait behind the others. */
  async add(message: QueuedMessage, data: string[], atOnce: boolean): Promise<void> {
    const id = newQueuedId();
    if (atOnce) this.now.add(id);
    try {
      await this.change("addQueued", { id: this.key, queuedId: id, message, data });
    } catch (error) {
      this.now.delete(id);
      throw error;
    }
  }

  /** A message put in the list elsewhere for this chat to go on with now, also when the chat is only being opened. A paused queue stays paused. */
  async expect(id: string): Promise<void> {
    await this.load();
    if (this.view.paused === null) this.now.add(id);
    void this.host.emit(QUEUE_EVENT, { key: this.key }).catch(() => {});
    this.look();
  }

  /** False when the message had already gone out. */
  async edit(id: string, message: Pick<QueuedMessage, "text" | "typed" | "mentions">): Promise<boolean> {
    const result = (await this.change("editQueued", { queuedId: id, message })) as { edited?: boolean } | null;
    return result?.edited === true;
  }

  hold(id: string | null): void {
    this.editing = id;
    if (id === null) this.look();
  }

  move(id: string, before: string | null): Promise<unknown> {
    return this.change("moveQueued", { id: this.key, queuedId: id, ...(before ? { before } : {}) });
  }

  remove(id: string): Promise<unknown> {
    this.now.delete(id);
    return this.change("removeQueued", { queuedId: id });
  }

  /** Sends this one next: a running turn is stopped, a provider that ended starts again. */
  async sendNow(id: string): Promise<void> {
    this.now.add(id);
    await this.wake();
    const { phase } = this.session.queueFacts();
    if (phase === "turn") await this.session.cancel();
    this.look();
  }

  async resume(): Promise<void> {
    await this.change("pauseQueue", { id: this.key });
    await this.wake();
    this.look();
  }

  /** Stop: what waits stays, and goes out only when the person says so. */
  async stop(): Promise<void> {
    if (this.view.rows.some((row) => row.state === "queued")) {
      this.now.clear();
      await this.change("pauseQueue", { id: this.key, reason: "stopped" }).catch(this.onError);
    }
    await this.session.cancel();
  }

  /** Starts a provider that ended or failed; one that runs is left alone. */
  private async wake(): Promise<void> {
    const { phase } = this.session.queueFacts();
    if (phase === "ended" || phase === "failed") void this.session.restart();
  }

  private async load(): Promise<void> {
    const view = (await this.host.call("listQueue", { id: this.key })) as Partial<QueueView> | null;
    if (this.closed) return;
    this.loaded = true;
    this.view = { rows: view?.rows ?? [], paused: view?.paused ?? null };
    this.onChange(this.view);
  }

  private async change(method: Parameters<QueueHost["call"]>[0], params: Record<string, unknown>): Promise<unknown> {
    const result = await this.host.call(method, params);
    await this.load();
    void this.host.emit(QUEUE_EVENT, { key: this.key }).catch(() => {});
    this.look();
    return result;
  }

  private later(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.look(), ms);
  }

  private async work(): Promise<void> {
    if (!this.loaded) await this.load();
    while (!this.closed) {
      this.again = false;
      const step = nextStep({ view: this.view, facts: this.session.queueFacts(), memory: this.memory, now: this.now, inFlight: this.inFlight, editing: this.editing, time: Date.now() });
      if (step.do === "wait") this.later(step.ms);
      if (step.do === "nothing" || step.do === "wait") {
        if (this.again) continue;
        return;
      }
      if (step.do === "remove") {
        if (this.inFlight === step.id) this.inFlight = null;
        await this.change("removeQueued", { queuedId: step.id });
      } else if (step.do === "release") {
        await this.giveBack(step.id);
      } else if (step.do === "pause") {
        this.now.clear();
        await this.change("pauseQueue", { id: this.key, reason: step.reason });
      } else if (!(await this.claim(step.row, step.force))) {
        // Another page was faster; its change arrives as an event.
        this.later(RETRY_MS);
        return;
      }
    }
  }

  private async giveBack(id: string): Promise<void> {
    await this.host.call("releaseQueued", { queuedId: id });
    await this.change("pauseQueue", { id: this.key, reason: "unsent" });
  }

  private async claim(row: QueueRow, force: boolean): Promise<boolean> {
    const requestId = this.session.reserveId();
    this.inFlight = row.id;
    const clear = () => { if (this.inFlight === row.id) this.inFlight = null; };
    try {
      const taken = (await this.host.call("claimQueued", {
        queuedId: row.id, page: this.page, requestId, startSeq: this.session.queueFacts().startSeq, force,
      })) as { claimed?: boolean; message?: QueuedMessage; data?: string[] } | null;
      await this.load();
      if (!taken?.claimed || !taken.message) {
        clear();
        if (!this.view.rows.some((other) => other.id === row.id)) this.now.delete(row.id);
        return false;
      }
      this.now.delete(row.id);
      void this.host.emit(QUEUE_EVENT, { key: this.key }).catch(() => {});
      void this.send(taken.message, taken.data ?? [], requestId).catch((): SendOutcome => "unsent").then(async (outcome) => {
        clear();
        if (this.closed) return;
        if (outcome === "unsent") await this.giveBack(row.id);
        else if (outcome === "nothing") await this.change("removeQueued", { queuedId: row.id });
        this.look();
      }).catch(this.onError);
      return true;
    } catch (error) {
      clear();
      throw error;
    }
  }
}
