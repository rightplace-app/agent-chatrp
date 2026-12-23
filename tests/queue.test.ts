import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatLog } from "../page/acp/chatLog";
import { ChatQueue, CLAIM_MS, freshMemory, nextStep, type QueueFacts, type QueueRow, type QueueSession, type QueueSituation, type QueueView, type SendOutcome } from "../page/acp/queue";

const NOW = 1_000_000;
const row = (id: string, over: Partial<QueueRow> = {}): QueueRow => ({ id, state: "queued", message: { text: id }, claimedAt: null, requestId: null, startSeq: null, createdAt: NOW - 1000, ...over });
const facts = (over: Partial<QueueFacts> = {}): QueueFacts => ({ phase: "ready", known: true, permissions: 0, startSeq: 1, startedAt: NOW - 2000, lastAt: NOW - 500, turnEnd: null, sent: () => false, ...over });
const situation = (over: Partial<QueueSituation> & { rows?: QueueRow[]; paused?: string | null } = {}): QueueSituation => {
  const { rows = [row("a"), row("b")], paused = null, ...rest } = over;
  return { view: { rows, paused }, facts: facts(), memory: { settled: true, phase: "ready", turnSeq: 0 }, now: new Set(), inFlight: null, editing: null, time: NOW, ...rest };
};

describe("what a queue does next", () => {
  it("sends the first message when the chat is ready, and nothing during a turn, a permission request or an edit", () => {
    expect(nextStep(situation())).toMatchObject({ do: "send", row: { id: "a" }, force: false });
    expect(nextStep(situation({ facts: facts({ phase: "turn" }) }))).toEqual({ do: "nothing" });
    expect(nextStep(situation({ facts: facts({ permissions: 1 }) }))).toEqual({ do: "nothing" });
    expect(nextStep(situation({ editing: "a" }))).toEqual({ do: "nothing" });
    expect(nextStep(situation({ facts: facts({ known: false }) }))).toEqual({ do: "nothing" });
  });

  it("holds a paused queue, except for a message the person sends now", () => {
    expect(nextStep(situation({ paused: "stopped" }))).toEqual({ do: "nothing" });
    expect(nextStep(situation({ paused: "stopped", now: new Set(["b"]) }))).toMatchObject({ do: "send", row: { id: "b" }, force: true });
  });

  it("goes on after an ended or stopped turn and pauses after a failed or cut one", () => {
    const after = (outcome: string) => nextStep(situation({ facts: facts({ turnEnd: { seq: 9, outcome } }) }));
    expect(after("end_turn")).toMatchObject({ do: "send" });
    expect(after("cancelled")).toMatchObject({ do: "send" });
    expect(after("failed")).toEqual({ do: "pause", reason: "failed" });
    expect(after("max_tokens")).toEqual({ do: "pause", reason: "turn:max_tokens" });
  });

  it("reacts once to a failed turn, so Resume is not undone", () => {
    const s = situation({ facts: facts({ turnEnd: { seq: 9, outcome: "failed" } }) });
    expect(nextStep(s)).toMatchObject({ do: "pause" });
    expect(nextStep(s)).toMatchObject({ do: "send" });
  });

  it("pauses when the provider ends, cannot start or wants a sign-in", () => {
    for (const [phase, reason] of [["ended", "ended"], ["failed", "failed-start"], ["auth", "signin"]] as const) {
      expect(nextStep(situation({ facts: facts({ phase }) }))).toEqual({ do: "pause", reason });
    }
  });

  it("does not start sending just because a chat was opened", () => {
    const old = { rows: [row("a", { createdAt: NOW - 600_000 })] };
    // The app was restarted: the message is older than the process.
    expect(nextStep(situation({ ...old, memory: freshMemory() }))).toEqual({ do: "pause", reason: "waiting" });
    // The turn ended while no window was open.
    expect(nextStep(situation({ memory: freshMemory(), facts: facts({ startedAt: NOW - 900_000, lastAt: NOW - 60_000 }) }))).toEqual({ do: "pause", reason: "waiting" });
    // A turn is still running: this window sends after it.
    const memory = freshMemory();
    expect(nextStep(situation({ ...old, memory, facts: facts({ phase: "turn" }) }))).toEqual({ do: "nothing" });
    expect(nextStep(situation({ ...old, memory }))).toMatchObject({ do: "send" });
    // The first message of a new chat, whose provider it started.
    expect(nextStep(situation({ ...old, memory: freshMemory(), now: new Set(["a"]) }))).toMatchObject({ do: "send" });
  });

  it("removes a taken message once the journal shows its prompt, and gives it back when it never does", () => {
    const taken = [row("a", { state: "sending", requestId: 7, startSeq: 1, claimedAt: NOW - 1000 }), row("b")];
    expect(nextStep(situation({ rows: taken, facts: facts({ sent: (start, id) => start === 1 && id === 7 }) }))).toEqual({ do: "remove", id: "a" });
    expect(nextStep(situation({ rows: taken }))).toEqual({ do: "wait", ms: CLAIM_MS - 1000 });
    expect(nextStep(situation({ rows: taken, time: NOW + CLAIM_MS }))).toEqual({ do: "release", id: "a" });
    expect(nextStep(situation({ rows: taken, time: NOW + CLAIM_MS, inFlight: "a" }))).toEqual({ do: "nothing" });
  });
});

describe("the journal", () => {
  it("shows a prompt only to the process it was written to, and how a turn ended", () => {
    const log = new ChatLog("Test");
    const say = (seq: number, dir: "start" | "in" | "out" | "exit", body: object) => log.apply({ seq, at: seq * 10, dir, text: JSON.stringify(body) });
    say(1, "start", {});
    say(2, "in", { id: 5, method: "session/prompt", params: { prompt: [] } });
    expect([log.promptSent(1, 5), log.promptSent(1, 6)]).toEqual([true, false]);
    say(3, "out", { id: 5, result: { stopReason: "max_tokens" } });
    expect(log.turnEnd).toEqual({ seq: 3, outcome: "max_tokens", tokens: 0 });
    say(4, "in", { id: 6, method: "session/prompt", params: { prompt: [] } });
    say(5, "exit", { status: "failed" });
    expect(log.turnEnd).toEqual({ seq: 5, outcome: "failed", tokens: 0 });
    say(6, "start", {});
    expect([log.startSeq, log.startedAt, log.promptSent(6, 5)]).toEqual([6, 60, false]);
  });
});

/** The Applet's database and provider, shared by the pages of one chat. */
class Shared {
  rows: (QueueRow & { data: string[] })[] = [];
  paused: string | null = null;
  phase: QueueFacts["phase"] = "turn";
  prompts: { id: number; text: string }[] = [];
  turnEnd: QueueFacts["turnEnd"] = null;
  seq = 1;
  failWrites = false;
  readonly pages: { queue: ChatQueue; view: QueueView }[] = [];

  page(name: string): { queue: ChatQueue; view: QueueView } {
    let next = this.pages.length * 1000 + 1;
    const session: QueueSession = {
      queueFacts: () => ({ phase: this.phase, known: true, permissions: 0, startSeq: 1, startedAt: Date.now() - 1000, lastAt: Date.now(), turnEnd: this.turnEnd, sent: (_start, id) => this.prompts.some((p) => p.id === id) }),
      reserveId: () => next++,
      restart: async () => { this.phase = "ready"; this.tell(); },
      cancel: async () => { if (this.phase === "turn") this.end("cancelled"); },
    };
    const page = { view: { rows: [], paused: null } as QueueView } as { queue: ChatQueue; view: QueueView };
    page.queue = new ChatQueue(
      {
        call: async (method, params) => { await Promise.resolve(); return this.call(method, params); },
        emit: async () => { for (const other of this.pages) void other.queue.changed(); },
      },
      "chat-1", session,
      async (message, _data, id): Promise<SendOutcome> => {
        if (this.failWrites) return "unsent";
        this.prompts.push({ id, text: message.text });
        this.phase = "turn";
        this.tell();
        return "sent";
      },
      (view) => { page.view = view; }, (error) => { throw error; }, name,
    );
    this.pages.push(page);
    return page;
  }
  tell(): void { for (const page of this.pages) page.queue.look(); }
  end(outcome: string): void { this.phase = "ready"; this.turnEnd = { seq: ++this.seq, outcome }; this.tell(); }

  private call(method: string, p: Record<string, unknown>): unknown {
    const found = this.rows.find((r) => r.id === p.queuedId);
    if (method === "listQueue") return { rows: this.rows.map(({ data: _data, ...rest }) => ({ ...rest })), paused: this.paused };
    if (method === "addQueued") this.rows.push({ ...row(String(p.queuedId), { createdAt: Date.now() }), message: p.message as QueueRow["message"], data: p.data as string[] });
    if (method === "removeQueued") this.rows = this.rows.filter((r) => r !== found);
    if (method === "pauseQueue") this.paused = (p.reason as string) ?? null;
    if (method === "releaseQueued" && found) Object.assign(found, { state: "queued", requestId: null });
    if (method === "moveQueued" && found) {
      this.rows = this.rows.filter((r) => r !== found);
      const at = this.rows.findIndex((r) => r.id === p.before);
      this.rows.splice(at < 0 ? this.rows.length : at, 0, found);
    }
    if (method === "claimQueued") {
      const free = found?.state === "queued" && !this.rows.some((r) => r.state === "sending") && (p.force || (this.rows[0] === found && this.paused === null));
      if (!found || !free) return { claimed: false };
      Object.assign(found, { state: "sending", requestId: p.requestId, startSeq: p.startSeq, claimedAt: Date.now() });
      return { claimed: true, message: found.message, data: found.data };
    }
    return { ok: true };
  }
}

describe("two pages of one chat", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const settle = () => vi.advanceTimersByTimeAsync(2000);
  const texts = (s: Shared) => s.prompts.map((p) => p.text);
  const add = (page: { queue: ChatQueue }, text: string, now = false) => page.queue.add({ text }, [], now);

  it("sends each message once, in the shown order, one per turn", async () => {
    const chat = new Shared();
    const [a, b] = [chat.page("a"), chat.page("b")];
    chat.tell();
    await add(a, "one"); await add(a, "two"); await add(b, "three");
    await settle();
    expect(b.view.rows.map((r) => r.message.text)).toEqual(["one", "two", "three"]);
    await b.queue.move(b.view.rows[2].id, b.view.rows[0].id);
    for (let turn = 0; turn < 4; turn += 1) { chat.end("end_turn"); await settle(); }
    expect(texts(chat)).toEqual(["three", "one", "two"]);
    expect([a.view.rows, b.view.rows]).toEqual([[], []]);
  });

  it("keeps what waits after Stop, until Resume", async () => {
    const chat = new Shared();
    const [a, b] = [chat.page("a"), chat.page("b")];
    chat.tell();
    await add(a, "one");
    await settle();
    await b.queue.stop();
    await settle();
    expect(texts(chat)).toEqual([]);
    expect(a.view.paused).toBe("stopped");
    await a.queue.resume();
    await settle();
    expect(texts(chat)).toEqual(["one"]);
  });

  it("sends one now by stopping the turn, and the others after it", async () => {
    const chat = new Shared();
    const a = chat.page("a");
    chat.tell();
    await add(a, "one"); await add(a, "two");
    await settle();
    await a.queue.sendNow(a.view.rows[1].id);
    await settle();
    expect(texts(chat)).toEqual(["two"]);
    chat.end("end_turn");
    await settle();
    expect(texts(chat)).toEqual(["two", "one"]);
  });

  it("puts a message back and pauses when it could not be written", async () => {
    const chat = new Shared();
    const a = chat.page("a");
    chat.tell();
    await add(a, "one");
    chat.failWrites = true;
    chat.end("end_turn");
    await settle();
    expect(a.view).toMatchObject({ paused: "unsent", rows: [{ state: "queued" }] });
    chat.failWrites = false;
    await a.queue.resume();
    await settle();
    expect(texts(chat)).toEqual(["one"]);
  });
});
