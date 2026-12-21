import { describe, expect, it, vi } from "vitest";
import { LineSplitter } from "../page/acp/lines";
import { AcpRpc, AcpRpcError } from "../page/acp/rpc";
import { applyUpdate, emptyTranscript } from "../page/acp/transcript";
import { AgentSession, type SessionHost, type SessionState } from "../page/acp/session";

describe("LineSplitter", () => {
  it("keeps a JSON line whole across chunks of any size", () => {
    const splitter = new LineSplitter();
    const line = JSON.stringify({ jsonrpc: "2.0", method: "x", params: { a: 1 } });
    expect(splitter.feed(line.slice(0, 5))).toEqual([]);
    expect(splitter.feed(line.slice(5, 20))).toEqual([]);
    expect(splitter.feed(`${line.slice(20)}\n{"b"`)).toEqual([line]);
    expect(splitter.pending).toBe('{"b"');
    expect(splitter.feed(":2}\r\n\n")).toEqual(['{"b":2}']);
  });

  it("has no line length limit (a 200 KiB diff)", () => {
    const splitter = new LineSplitter();
    const big = JSON.stringify({ text: "x".repeat(200 * 1024) });
    const out: string[] = [];
    for (let at = 0; at < big.length; at += 8192) out.push(...splitter.feed(big.slice(at, at + 8192)));
    out.push(...splitter.feed("\n"));
    expect(out).toEqual([big]);
  });
});

describe("AcpRpc", () => {
  it("matches responses to requests, passes notifications and answers agent requests", async () => {
    const written: string[] = [];
    const notifications: [string, unknown][] = [];
    const rpc = new AcpRpc(async (line) => { written.push(line); }, {
      notification: (method, params) => notifications.push([method, params]),
      request: async (method) => (method === "ok" ? { done: true } : Promise.reject(new AcpRpcError({ code: -32601, message: "no" }))),
    });
    const pending = rpc.request("initialize", { protocolVersion: 1 });
    expect(JSON.parse(written[0])).toMatchObject({ id: 1, method: "initialize" });
    rpc.handleLine('{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}');
    await expect(pending).resolves.toEqual({ protocolVersion: 1 });
    rpc.handleLine('{"jsonrpc":"2.0","method":"session/update","params":{"u":1}}');
    expect(notifications).toEqual([["session/update", { u: 1 }]]);
    rpc.handleLine('{"jsonrpc":"2.0","id":"a","method":"ok"}');
    rpc.handleLine('{"jsonrpc":"2.0","id":"b","method":"nope"}');
    await vi.waitFor(() => expect(written.length).toBe(3));
    expect(JSON.parse(written[1])).toEqual({ jsonrpc: "2.0", id: "a", result: { done: true } });
    expect(JSON.parse(written[2]).error.code).toBe(-32601);
    const failing = rpc.request("session/prompt", {});
    rpc.handleLine('{"jsonrpc":"2.0","id":2,"error":{"code":-32603,"message":"Internal error"}}');
    await expect(failing).rejects.toBeInstanceOf(AcpRpcError);
    rpc.handleLine("not json");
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

/** A fake agent behind the Applet's methods: answers ACP like Gemini CLI did in phase 0. */
function fakeHost(script: (message: { id?: number; method?: string; params?: Record<string, unknown> }, emit: (line: object) => void) => void) {
  const listeners = new Map<string, (payload: unknown) => void>();
  const calls: [string, Record<string, unknown>][] = [];
  const emit = (line: object) => listeners.get("@rightplace/agent-chat.output")?.({ key: "chat-1", stream: "stdout", chunk: `${JSON.stringify(line)}\n` });
  const host: SessionHost = {
    async call(method, params) {
      calls.push([method, params]);
      if (method === "startAgent") return { cwd: "/project", processKey: "p" };
      if (method === "sendToAgent") {
        for (const line of String(params.text).split("\n").filter(Boolean)) queueMicrotask(() => script(JSON.parse(line), emit));
      }
      return {};
    },
    async listen(event, handler) {
      listeners.set(event, handler);
      return () => listeners.delete(event);
    },
  };
  return { host, calls, status: (status: string) => listeners.get("@rightplace/agent-chat.status")?.({ key: "chat-1", status }) };
}

describe("AgentSession", () => {
  it("initializes, opens a session in the asking mode, runs a turn and answers a permission request", async () => {
    let lastState: SessionState | null = null;
    const { host, calls } = fakeHost((message, emit) => {
      if (message.method === "initialize") emit({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] } });
      if (message.method === "session/new") emit({ jsonrpc: "2.0", id: message.id, result: { sessionId: "s-1", modes: { currentModeId: "auto", availableModes: [{ id: "default", name: "Manual" }, { id: "auto", name: "Auto" }] } } });
      if (message.method === "session/set_mode") emit({ jsonrpc: "2.0", id: message.id, result: {} });
      if (message.method === "session/prompt") {
        emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "pong" } } } });
        emit({ jsonrpc: "2.0", id: 99, method: "session/request_permission", params: { sessionId: "s-1", toolCall: { title: "Writing a.txt", kind: "edit" }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }] } });
        setTimeout(() => emit({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } }), 20);
      }
    });
    const ids: string[] = [];
    const session = new AgentSession(host, "chat-1", { id: "claude-code", name: "Claude Code", icon: "claude-code", initialModeId: "default" }, (s) => { lastState = s; }, (id) => ids.push(id));
    await session.start(null);
    expect(ids).toEqual(["s-1"]);
    expect(lastState!.transcript.currentModeId).toBe("default");
    expect(calls.find(([m]) => m === "startAgent")?.[1]).toEqual({ key: "chat-1", agentId: "claude-code" });
    const turn = session.prompt("hi");
    await vi.waitFor(() => expect(lastState!.permissions).toHaveLength(1));
    session.answerPermission(lastState!.permissions[0].id, "reject");
    await turn;
    expect(lastState!.phase).toBe("ready");
    expect(lastState!.transcript.items.map((i) => i.kind)).toEqual(["user", "agent"]);
    const answer = calls.map(([, p]) => String(p.text ?? "")).find((text) => text.includes('"id":99'));
    expect(JSON.parse(answer!)).toEqual({ jsonrpc: "2.0", id: 99, result: { outcome: { outcome: "selected", optionId: "reject" } } });
  });

  it("shows a failed turn as an error and keeps the session usable", async () => {
    let lastState: SessionState | null = null;
    const { host } = fakeHost((message, emit) => {
      if (message.method === "initialize") emit({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      if (message.method === "session/new") emit({ jsonrpc: "2.0", id: message.id, result: { sessionId: "s-2" } });
      if (message.method === "session/prompt") emit({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "Internal error" } });
    });
    const session = new AgentSession(host, "chat-1", { id: "hermes", name: "Hermes", icon: "hermes" }, (s) => { lastState = s; }, () => {});
    await session.start("old-session");
    expect(lastState!.transcript.items[0]).toMatchObject({ kind: "notice" });
    await session.prompt("hi");
    expect(lastState!.phase).toBe("ready");
    expect(lastState!.transcript.items.at(-1)).toMatchObject({ kind: "notice", tone: "error", text: "Internal error" });
  });

  it("asks to sign in with the agent's own program when -32000 comes with no auth methods", async () => {
    let lastState: SessionState | null = null;
    const { host } = fakeHost((message, emit) => {
      if (message.method === "initialize") emit({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
      if (message.method === "session/new") emit({ jsonrpc: "2.0", id: message.id, result: { sessionId: "s-3" } });
      if (message.method === "session/prompt") emit({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: "Authentication required" } });
    });
    const session = new AgentSession(host, "chat-1", { id: "claude-code", name: "Claude Code", icon: "claude-code" }, (s) => { lastState = s; }, () => {});
    await session.start(null);
    await session.prompt("hi");
    expect(lastState!.phase).toBe("auth");
    expect(lastState!.transcript.items.at(-1)).toMatchObject({ text: "Sign in with Claude Code's own program, then send again." });
  });
});

describe("session models (ACP session model API)", async () => {
  const { selectOptions } = await import("../page/ModelPicker");
  const { ACP_MODEL_OPTION } = await import("../page/acp/session");
  const state = (transcript: Partial<ReturnType<typeof emptyTranscript>>) =>
    ({ transcript: { ...emptyTranscript(), ...transcript } }) as unknown as SessionState;
  const models = { availableModels: [{ modelId: "auto", name: "Auto" }, { modelId: "gemini-2.5-pro", name: "gemini-2.5-pro" }], currentModelId: "auto" };

  it("shows session models as the model option when no config option names a model", () => {
    const [model] = selectOptions(state({ models }));
    expect(model).toMatchObject({ id: ACP_MODEL_OPTION, category: "model", currentValue: "auto" });
    expect(model.options?.map((o) => o.value)).toEqual(["auto", "gemini-2.5-pro"]);
  });

  it("prefers a model config option when the provider sends both", () => {
    const configOptions = [{ id: "model", name: "Model", category: "model", currentValue: "a", options: [{ value: "a", name: "A" }] }];
    expect(selectOptions(state({ models, configOptions })).map((o) => o.id)).toEqual(["model"]);
  });

  it("follows current_model_update", () => {
    const next = applyUpdate({ ...emptyTranscript(), models }, { sessionUpdate: "current_model_update", currentModelId: "gemini-2.5-pro" });
    expect(next.models?.currentModelId).toBe("gemini-2.5-pro");
  });
});
