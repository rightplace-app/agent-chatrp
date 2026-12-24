import { describe, expect, it, vi } from "vitest";
import { AcpRpc, AcpRpcError } from "../page/acp/rpc";
import { ChatLog, type LogEntry } from "../page/acp/chatLog";
import { ChatQueue } from "../page/acp/queue";
import { applyUpdate, emptyTranscript } from "../page/acp/transcript";
import { AgentSession, type SessionHost, type SessionState } from "../page/acp/session";

describe("AcpRpc", () => {
  it("settles only this page's requests and fails them when the agent stops", async () => {
    const written: string[] = [];
    const rpc = new AcpRpc(async (line) => { written.push(line); }, 100);
    const first = rpc.request("a", {});
    const second = rpc.request("b", {});
    expect(written.map((line) => JSON.parse(line).id)).toEqual([100, 101]);
    rpc.settle(7, "another page's answer");
    rpc.settle(100, { ok: true });
    await expect(first).resolves.toEqual({ ok: true });
    rpc.close("the agent stopped");
    await expect(second).rejects.toBeInstanceOf(AcpRpcError);
  });

  it("numbers requests differently on every page", async () => {
    const ids = new Set<number>();
    for (let page = 0; page < 50; page += 1) void new AcpRpc(async () => {}).request("x", {}, (id) => ids.add(id));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(Number.isSafeInteger(id)).toBe(true);
  });
});

describe("transcript", () => {
  it("folds chunks, tool calls with diffs, plans, modes and usage", () => {
    let t = emptyTranscript();
    t = applyUpdate(t, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "po" } });
    t = applyUpdate(t, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ng" } });
    expect(t.items).toMatchObject([{ kind: "agent", text: "pong" }]);
    t = applyUpdate(t, { sessionUpdate: "tool_call", toolCallId: "c1", title: "write", kind: "edit", status: "pending" });
    t = applyUpdate(t, { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", content: [{ type: "diff", path: "/p/a.txt", oldText: "", newText: "hello\n" }] });
    expect(t.items[1]).toMatchObject({ kind: "tool", status: "completed", diffs: [{ path: "/p/a.txt", newText: "hello\n" }] });
    t = applyUpdate(t, { sessionUpdate: "plan", entries: [{ content: "step", status: "pending" }] });
    t = applyUpdate(t, { sessionUpdate: "current_mode_update", currentModeId: "default" });
    t = applyUpdate(t, { sessionUpdate: "usage_update", used: 10, size: 100 });
    t = applyUpdate(t, { sessionUpdate: "something_new" });
    expect(t.currentModeId).toBe("default");
    expect(t.usage).toMatchObject({ used: 10, size: 100 });
    expect(t.items.map((item) => item.kind)).toEqual(["agent", "tool", "plan"]);
  });
});

type Message = { id?: number; method?: string; params?: Record<string, unknown> };
type Script = (message: Message, emit: (line: object) => void) => void;

/** Core behind the Applet's methods: one agent process per chat, its journal, and events to every page. */
class FakeCore {
  entries: LogEntry[] = [];
  running = false;
  starts = 0;
  stops = 0;
  forgotten = false;
  readonly calls: [string, Record<string, unknown>][] = [];
  private readonly listeners = new Set<{ event: string; handler: (payload: unknown) => void }>();
  constructor(private readonly script: Script, private readonly pageSize = 1000) {}

  private add(dir: LogEntry["dir"], text: string): void {
    this.entries.push({ seq: this.entries.length + 1, at: Date.now(), dir, text });
  }
  private tell(event: string, payload: object): void {
    for (const l of [...this.listeners]) if (l.event === `@rightplace/agent-chat.${event}`) l.handler({ key: "chat-1", ...payload });
  }
  emit = (line: object): void => { this.add("out", JSON.stringify(line)); this.tell("output", { stream: "stdout", chunk: "x" }); };
  stderr(text: string): void { this.tell("output", { stream: "stderr", chunk: text }); }
  exit(status: string): void {
    this.running = false;
    this.add("exit", JSON.stringify({ status }));
    this.tell("status", { status });
  }
  frames(method: string): Message[] {
    return this.entries.filter((e) => e.dir === "in").map((e) => JSON.parse(e.text) as Message).filter((m) => m.method === method);
  }

  /** A page of its own: only the Core is shared. */
  host(): SessionHost {
    return {
      call: async (method, params) => {
        this.calls.push([method, params]);
        if (method === "startAgent") {
          const alreadyRunning = this.running;
          if (!alreadyRunning) { this.running = true; this.starts += 1; this.add("start", "{}"); }
          return { cwd: "/project", alreadyRunning };
        }
        if (method === "sendToAgent") {
          if (!this.running) throw new Error("not running");
          this.add("in", String(params.text).trimEnd());
          const message = JSON.parse(String(params.text)) as Message;
          queueMicrotask(() => this.script(message, this.emit));
          return {};
        }
        if (method === "readChat") {
          const all = this.entries.filter((e) => e.seq > Number(params.after ?? 0));
          return { entries: all.slice(0, this.pageSize), more: all.length > this.pageSize };
        }
        if (method === "stopAgent" && this.running) { this.stops += 1; this.exit("stopped"); }
        if (method === "forgetChat") { if (this.running) throw new Error("conflict"); this.forgotten = true; }
        return {};
      },
      emit: async (event, payload) => { for (const l of [...this.listeners]) if (l.event === event) l.handler(payload); },
      listen: async (event, handler) => {
        const entry = { event, handler };
        this.listeners.add(entry);
        return () => { this.listeners.delete(entry); };
      },
    };
  }
}

const update = (u: object) => ({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s-1", update: u } });
const says = (text: string) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const ASK = { sessionId: "s-1", toolCall: { title: "Writing a.txt", kind: "edit" }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }] };

/** Opens like the providers do; `turn` answers a prompt. */
function agent(turn: Script, options: { load?: boolean } = {}): Script {
  return (message, emit) => {
    const reply = (result: object) => emit({ jsonrpc: "2.0", id: message.id, result });
    if (message.method === "initialize") reply({ protocolVersion: 1, agentCapabilities: { loadSession: options.load ?? true }, authMethods: [] });
    else if (message.method === "session/new") reply({ sessionId: "s-1", modes: { currentModeId: "auto", availableModes: [{ id: "default", name: "Manual" }, { id: "auto", name: "Auto" }] } });
    else if (message.method === "session/set_mode") reply({});
    else turn(message, emit);
  };
}

function page(core: FakeCore, info: Partial<{ id: string; name: string; initialModeId: string }> = {}, modes?: { last(): Promise<string | null>; chosen(modeId: string): void }) {
  const ids: string[] = [];
  const view = { state: null as unknown as SessionState, ids, session: null as unknown as AgentSession };
  view.session = new AgentSession(core.host(), "chat-1", { id: "claude-code", name: "Claude Code", icon: "claude-code", ...info }, (s) => { view.state = s; }, (id) => ids.push(id), modes);
  return view;
}
const shown = (state: SessionState) => state.transcript.items.map((item) => `${item.kind}:${"text" in item ? item.text : ""}`);

describe("AgentSession", () => {
  it("opens a session in the asking mode, runs a turn and answers a permission request", async () => {
    const core = new FakeCore(agent((message, emit) => {
      if (message.method !== "session/prompt") return;
      emit(says("pong"));
      emit({ jsonrpc: "2.0", id: 99, method: "session/request_permission", params: ASK });
      setTimeout(() => emit({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } }), 120);
    }));
    const a = page(core, { initialModeId: "default" });
    await a.session.start(null);
    expect(a.ids).toEqual(["s-1"]);
    expect(a.state.phase).toBe("ready");
    expect(a.state.transcript.currentModeId).toBe("default");
    const turn = a.session.prompt("hi");
    expect(a.state.phase).toBe("turn");
    await vi.waitFor(() => expect(a.state.permissions).toHaveLength(1));
    a.session.answerPermission(a.state.permissions[0].id, "reject");
    expect(a.state.permissions).toEqual([]);
    await turn;
    expect(a.state.phase).toBe("ready");
    expect(shown(a.state)).toEqual(["user:hi", "agent:pong"]);
    const answer = core.entries.find((e) => e.dir === "in" && e.text.includes('"id":99'));
    expect(JSON.parse(answer!.text)).toEqual({ jsonrpc: "2.0", id: 99, result: { outcome: { outcome: "selected", optionId: "reject" } } });
  });

  it("shows a failed turn as an error and keeps the session usable", async () => {
    const core = new FakeCore(agent((m, emit) => emit({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "Internal error" } }), { load: false }));
    const a = page(core);
    await a.session.start("old-session");
    expect(a.state.transcript.items[0]).toMatchObject({ kind: "notice" });
    await a.session.prompt("hi");
    expect(a.state.phase).toBe("ready");
    expect(a.state.transcript.items.at(-1)).toMatchObject({ kind: "notice", tone: "error", text: "Internal error (-32603). The provider gave no reason." });
  });

  it("shows the provider's own reason for a failed turn, and its error output when it gives none", async () => {
    const data: unknown[] = [{ details: "Model x needs a context window of 64,000 tokens." }, { details: "" }];
    const core: FakeCore = new FakeCore(agent((m, emit) => {
      if (data.length === 1) core.stderr("TimeoutError: no answer from the gateway\n");
      emit({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "Internal error", data: data.shift() } });
    }));
    const a = page(core);
    await a.session.start(null);
    await a.session.prompt("one");
    expect(a.state.transcript.items.at(-1)).toMatchObject({ text: "Internal error (-32603): Model x needs a context window of 64,000 tokens." });
    await a.session.prompt("two");
    expect(a.state.transcript.items.slice(-2)).toMatchObject([
      { text: "Internal error (-32603). The provider gave no reason." },
      { text: "TimeoutError: no answer from the gateway" },
    ]);
  });

  it("asks to sign in with the agent's own program when -32000 comes with no auth methods", async () => {
    const core = new FakeCore(agent((m, emit) => emit({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "Authentication required" } })));
    const a = page(core);
    await a.session.start(null);
    await a.session.prompt("hi");
    expect(a.state.phase).toBe("auth");
    expect(a.state.transcript.items.at(-1)).toMatchObject({ text: "Sign in with Claude Code's own program, then send again." });
  });

  describe("a provider that wants a sign-in before it opens a conversation", () => {
    // What Grok Build 1.0.116 answers without credentials (2026-12-23).
    const refusal = { code: -32000, message: "Authentication required", data: "no auth method id provided" };
    const methods = [{ id: "grok.com", name: "Grok", description: "Sign in with Grok" }];
    const provider = (signIn: Script, given: { in: boolean } = { in: false }): Script => (m, emit) => {
      if (m.method === "initialize") emit({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: methods } });
      else if (m.method === "session/new") emit(given.in ? { jsonrpc: "2.0", id: m.id, result: { sessionId: "s-1" } } : { jsonrpc: "2.0", id: m.id, error: refusal });
      else signIn(m, emit);
    };

    it("offers its sign-in, and opens the conversation when it is done", async () => {
      const given = { in: false };
      let finish = () => {};
      const core = new FakeCore(provider((m, emit) => {
        if (m.method === "authenticate") finish = () => { given.in = true; emit({ jsonrpc: "2.0", id: m.id, result: {} }); };
      }, given));
      const a = page(core, { name: "Grok Build" });
      const started = a.session.start(null);
      await vi.waitFor(() => expect(a.state.phase).toBe("auth"));
      expect(a.state).toMatchObject({ error: null, authMethods: methods, signingIn: null });
      expect(a.session.opened).toBe(false);
      expect(await a.session.prompt("too early")).toBe(false);
      const done = a.session.authenticate("grok.com");
      await vi.waitFor(() => expect(a.state.signingIn).toBe("grok.com"));
      finish();
      expect(await done).toBe(true);
      await started;
      expect(a.state).toMatchObject({ phase: "ready", signingIn: null, sessionId: "s-1" });
      expect(core.starts).toBe(1);
    });

    it("says why a sign-in failed and offers it again", async () => {
      const core = new FakeCore(provider((m, emit) => emit({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "The code expired" } })));
      const a = page(core);
      void a.session.start(null);
      await vi.waitFor(() => expect(a.state.phase).toBe("auth"));
      expect(await a.session.authenticate("grok.com")).toBe(false);
      expect(a.state).toMatchObject({ phase: "auth", signingIn: null });
      expect(a.state.signInError).toContain("The code expired");
    });

    it("starts the provider again to end a sign-in nobody finishes", async () => {
      const core = new FakeCore(provider(() => {}));
      const a = page(core);
      void a.session.start(null);
      await vi.waitFor(() => expect(a.state.phase).toBe("auth"));
      const waiting = a.session.authenticate("grok.com");
      await vi.waitFor(() => expect(a.state.signingIn).toBe("grok.com"));
      await a.session.startAgain();
      expect(await waiting).toBe(false);
      await vi.waitFor(() => expect(core.starts).toBe(2));
      await vi.waitFor(() => expect(a.state).toMatchObject({ phase: "auth", signingIn: null, error: null }));
    });

    it("keeps an error that is not about a sign-in as an error", async () => {
      const core = new FakeCore((m, emit) => emit({ jsonrpc: "2.0", id: m.id, ...(m.method === "initialize" ? { result: { protocolVersion: 1 } } : { error: { code: -32000, message: "The folder is locked" } }) }));
      const a = page(core);
      await a.session.start(null);
      expect(a.state.phase).toBe("failed");
      expect(a.state.error).toContain("The folder is locked");
    });
  });

  it("reports a provider that exits while starting with its own error output", async () => {
    const core: FakeCore = new FakeCore(() => { core.stderr("bad option\n"); core.exit("failed"); });
    const a = page(core);
    await a.session.start(null);
    expect(a.state.phase).toBe("failed");
    expect(a.state.error).toContain("bad option");
  });
});

describe("a chat after the app was quit in the middle of a turn", () => {
  it("keeps its waiting messages: the old turn is not taken for a running one", async () => {
    // Quitting the app leaves no exit entry: the journal ends in an open turn.
    const core = new FakeCore(agent((m, emit) => { if (m.method === "session/load") emit({ jsonrpc: "2.0", id: m.id, result: {} }); }));
    const old = (dir: LogEntry["dir"], body: object): LogEntry => ({ seq: core.entries.length + 1, at: 1000, dir, text: JSON.stringify(body) });
    core.entries.push(old("start", {}));
    for (const [id, method, result] of [[1, "initialize", {}], [2, "session/new", { sessionId: "s-1" }]] as const) {
      core.entries.push(old("in", { id, method, params: {} }));
      core.entries.push(old("out", { id, result }));
    }
    core.entries.push(old("in", { id: 3, method: "session/prompt", params: { prompt: [{ type: "text", text: "hi" }] } }));
    const row = { id: "q1", state: "queued", message: { text: "later" }, claimedAt: null, requestId: null, startSeq: null, createdAt: 2000 };
    let paused: string | null = null;
    const sent = vi.fn(async () => "sent" as const);
    const view: { queue?: ChatQueue } = {};
    const session = new AgentSession(core.host(), "chat-1", { id: "a", name: "A", icon: "a" }, () => view.queue?.look(), () => {});
    view.queue = new ChatQueue({
      call: async (method, params) => { if (method === "pauseQueue") paused = (params.reason as string) ?? null; return method === "listQueue" ? { rows: [row], paused } : { claimed: true, message: row.message, data: [] }; },
      emit: async () => {},
    }, "chat-1", session, sent, () => {}, (error) => { throw error; });
    const real = Date.now();
    for (const entry of core.entries) entry.at = real - 60_000;
    row.createdAt = real - 50_000;
    await session.start("s-1");
    await vi.waitFor(() => expect(paused).toBe("waiting"));
    expect(session.queueFacts().phase).toBe("ready");
    expect(sent).not.toHaveBeenCalled();
    view.queue.close();
  });
});

describe("one chat on two pages", () => {
  const slowTurn = () => {
    const open: { finish?: () => void } = {};
    const core = new FakeCore(agent((message, emit) => {
      if (message.method !== "session/prompt") return;
      emit(says("one "));
      emit({ jsonrpc: "2.0", id: 99, method: "session/request_permission", params: ASK });
      open.finish = () => { emit(says("two")); emit({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } }); };
    }), 3);
    return { core, open };
  };

  it("attaches to the running agent in the middle of a turn, without stopping it or repeating anything", async () => {
    const { core, open } = slowTurn();
    const a = page(core);
    await a.session.start(null);
    const turn = a.session.prompt("hi");
    await vi.waitFor(() => expect(a.state.permissions).toHaveLength(1));
    const b = page(core);
    await b.session.start("s-1");
    expect([core.starts, core.stops]).toEqual([1, 0]);
    expect(core.frames("initialize")).toHaveLength(1);
    expect(core.frames("session/load")).toHaveLength(0);
    expect(b.state.phase).toBe("turn");
    expect(shown(b.state)).toEqual(["user:hi", "agent:one "]);
    // The second page answers; the request leaves the first page too.
    b.session.answerPermission(b.state.permissions[0].id, "allow");
    await vi.waitFor(() => expect(a.state.permissions).toEqual([]));
    open.finish!();
    await turn;
    await vi.waitFor(() => expect(b.state.phase).toBe("ready"));
    expect(shown(a.state)).toEqual(["user:hi", "agent:one two"]);
    expect(shown(b.state)).toEqual(shown(a.state));
  });

  it("shows on both pages what either one sends", async () => {
    const core = new FakeCore(agent((m, emit) => {
      emit(says(`re ${((m.params?.prompt as { text: string }[])[0]).text}`));
      emit({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn" } });
    }));
    const [a, b] = [page(core), page(core)];
    await Promise.all([a.session.start(null), b.session.start(null)]);
    expect(core.starts).toBe(1);
    expect(core.frames("session/new")).toHaveLength(1);
    await a.session.prompt("A");
    await vi.waitFor(() => expect([b.state.phase, b.state.transcript.items.length]).toEqual(["ready", 2]));
    await b.session.prompt("B");
    const all = ["user:A", "agent:re A", "user:B", "agent:re B"];
    await vi.waitFor(() => expect(shown(a.state)).toEqual(all));
    expect(shown(b.state)).toEqual(all);
    // One page leaves: the agent runs on and the other page goes on.
    a.session.leave();
    expect(core.stops).toBe(0);
    await b.session.prompt("C");
    expect(shown(b.state).slice(-2)).toEqual(["user:C", "agent:re C"]);
  });

  it("starts an ended chat again and keeps one copy of the conversation the agent replays", async () => {
    const core = new FakeCore(agent((m, emit) => {
      if (m.method === "session/load") {
        emit(update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "hi" } }));
        emit(says("pong"));
        emit({ jsonrpc: "2.0", id: m.id, result: {} });
      } else if (m.method === "session/prompt") {
        emit(says("pong"));
        emit({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn" } });
      }
    }));
    const a = page(core);
    await a.session.start(null);
    await a.session.prompt("hi");
    core.exit("stopped");
    await vi.waitFor(() => expect(a.state.phase).toBe("ended"));
    await a.session.restart();
    expect(a.state.phase).toBe("ready");
    expect(shown(a.state)).toEqual(["user:hi", "agent:pong"]);
    // A page that opens the chat later reads the same from the journal.
    const b = page(core);
    await b.session.start("s-1");
    expect(shown(b.state)).toEqual(["user:hi", "agent:pong"]);
    expect(core.starts).toBe(2);
  });

  it("starts a new chat in the mode last chosen for the provider, and keeps a chat's own mode over a restart", async () => {
    const answer = (m: Message, emit: (line: object) => void) => {
      if (m.method === "session/load") emit({ jsonrpc: "2.0", id: m.id, result: { modes: { currentModeId: "auto", availableModes: [{ id: "default", name: "Manual" }, { id: "auto", name: "Auto" }, { id: "plan", name: "Plan" }] } } });
    };
    let last: string | null = "auto";
    const memory = { last: async () => last, chosen: (id: string) => { last = id; } };
    const core = new FakeCore(agent(answer));
    const a = page(core, { initialModeId: "default" }, memory);
    await a.session.start(null);
    // The provider already starts in the remembered mode: nothing is sent, and the asking mode is not forced.
    expect(core.frames("session/set_mode")).toHaveLength(0);
    await a.session.chooseMode("default");
    expect(last).toBe("default");
    expect(a.state.transcript.currentModeId).toBe("default");
    // Another chat changes the remembered mode; this one still comes back in its own.
    last = "auto";
    core.exit("stopped");
    await vi.waitFor(() => expect(a.state.phase).toBe("ended"));
    await a.session.restart();
    await vi.waitFor(() => expect(a.state.transcript.currentModeId).toBe("default"));
    expect(core.frames("session/set_mode").map((m) => m.params?.modeId)).toEqual(["default", "default"]);
  });

  it("uses a mode chosen while the provider is stopped when it starts again", async () => {
    const core = new FakeCore(agent((m, emit) => {
      if (m.method === "session/load") emit({ jsonrpc: "2.0", id: m.id, result: { modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Manual" }, { id: "auto", name: "Auto" }] } } });
    }));
    const a = page(core, { initialModeId: "default" });
    await a.session.start(null);
    core.exit("stopped");
    await vi.waitFor(() => expect(a.state.phase).toBe("ended"));
    await a.session.chooseMode("auto");
    await a.session.restart();
    await vi.waitFor(() => expect(a.state.transcript.currentModeId).toBe("auto"));
  });

  it("opens the conversation itself when the page that started the agent went away", async () => {
    vi.useFakeTimers();
    try {
      const core = new FakeCore(agent(() => {}));
      await core.host().call("startAgent", {});
      const b = page(core);
      const started = b.session.start(null);
      await vi.advanceTimersByTimeAsync(6000);
      await started;
      expect(b.state.phase).toBe("ready");
      expect(core.starts).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("removes the journal of a new chat nobody sent", async () => {
    const core = new FakeCore(agent(() => {}));
    const a = page(core);
    await a.session.start(null);
    await a.session.discard();
    expect([core.stops, core.forgotten]).toEqual([1, true]);
  });
});

describe("ChatLog", () => {
  it("folds an entry once and keeps the conversation when a reload of it fails", () => {
    const log = new ChatLog("X");
    let seq = 0;
    const put = (dir: LogEntry["dir"], body: object) => log.apply({ seq: ++seq, at: 0, dir, text: JSON.stringify(body) });
    put("start", {});
    put("in", { id: 1, method: "session/new", params: {} });
    put("out", { id: 1, result: { sessionId: "s" } });
    put("in", { id: 2, method: "session/prompt", params: { prompt: [{ type: "text", text: "look" }, { type: "image", mimeType: "image/png", data: "AAAA" }] } });
    expect(log.transcript.items).toMatchObject([{ kind: "user", text: "look", attachments: [{ kind: "image" }] }]);
    log.apply({ seq, at: 0, dir: "in", text: JSON.stringify({ id: 2, method: "session/prompt", params: { prompt: [] } }) });
    expect(log.transcript.items).toHaveLength(1);
    put("exit", { status: "failed" });
    expect(log.transcript.items.at(-1)).toMatchObject({ kind: "notice", text: "The agent stopped before it finished." });
    put("start", {});
    put("in", { id: 3, method: "session/load", params: { sessionId: "s" } });
    put("out", { id: 3, error: { code: -32002, message: "Resource not found" } });
    expect(log.opening).toBe("failed");
    expect(log.transcript.items[0]).toMatchObject({ kind: "user", text: "look" });
  });
});

describe("tool calls that never ended", () => {
  const open = () => {
    const log = new ChatLog("X");
    let seq = 0;
    const put = (dir: LogEntry["dir"], body: object) => log.apply({ seq: ++seq, at: 0, dir, text: JSON.stringify(body) });
    const tool = (status: string) => put("out", { method: "session/update", params: { update: { sessionUpdate: "tool_call", toolCallId: "t", title: "Write a.txt", status } } });
    const status = () => log.transcript.items.map((item) => (item.kind === "tool" ? item.status : null)).filter(Boolean);
    put("start", {});
    put("in", { id: 1, method: "session/new", params: {} });
    put("out", { id: 1, result: { sessionId: "s" } });
    put("in", { id: 2, method: "session/prompt", params: { prompt: [{ type: "text", text: "write" }] } });
    tool("pending");
    expect(status()).toEqual(["pending"]);
    return { log, put, tool, status };
  };

  it("are interrupted when the app quit without an exit entry, also after the agent replays them", () => {
    const { put, tool, status } = open();
    put("start", {});
    expect(status()).toEqual(["interrupted"]);
    put("in", { id: 1, method: "session/load", params: { sessionId: "s" } });
    tool("pending");
    put("out", { id: 1, result: {} });
    expect(status()).toEqual(["interrupted"]);
    put("in", { id: 2, method: "session/prompt", params: { prompt: [{ type: "text", text: "again" }] } });
    put("out", { method: "session/update", params: { update: { sessionUpdate: "tool_call_update", toolCallId: "t", status: "in_progress" } } });
    expect(status()).toEqual(["in_progress"]);
  });

  it("are interrupted when the process ends or the turn is cancelled or fails", () => {
    const ends: [LogEntry["dir"], object][] = [["exit", { status: "failed" }], ["out", { id: 2, result: { stopReason: "cancelled" } }], ["out", { id: 2, error: { code: -32603, message: "no" } }]];
    for (const [dir, body] of ends) {
      const { put, status } = open();
      put(dir, body);
      expect(status()).toEqual(["interrupted"]);
    }
  });
});

describe("session models (ACP session model API)", async () => {
  const { selectOptions } = await import("../page/acp/modelCache");
  const { ACP_MODEL_OPTION } = await import("../page/acp/modelCache");
  const state = (transcript: Partial<ReturnType<typeof emptyTranscript>>) =>
    ({ transcript: { ...emptyTranscript(), ...transcript } }) as unknown as SessionState;
  const models = { availableModels: [{ modelId: "auto", name: "Auto" }, { modelId: "gemini-2.5-pro", name: "gemini-2.5-pro" }], currentModelId: "auto" };

  it("shows session models as the model option when no config option names a model", () => {
    const [model] = selectOptions(state({ models }).transcript);
    expect(model).toMatchObject({ id: ACP_MODEL_OPTION, category: "model", currentValue: "auto" });
    expect(model.options?.map((o) => o.value)).toEqual(["auto", "gemini-2.5-pro"]);
  });

  it("prefers a model config option when the provider sends both", () => {
    const configOptions = [{ id: "model", name: "Model", category: "model", currentValue: "a", options: [{ value: "a", name: "A" }] }];
    expect(selectOptions(state({ models, configOptions }).transcript).map((o) => o.id)).toEqual(["model"]);
  });

  it("follows current_model_update", () => {
    const next = applyUpdate({ ...emptyTranscript(), models }, { sessionUpdate: "current_model_update", currentModelId: "gemini-2.5-pro" });
    expect(next.models?.currentModelId).toBe("gemini-2.5-pro");
  });
});
