import { expect, test, vi } from "vitest";
import { AgentSession, type SessionHost } from "../page/acp/session.js";
import { askCopies, LEFT_BEHIND_MS } from "../page/acp/askCopies.js";

/** Core and a provider that copies conversations, for any number of chats. */
function world(options: { deletes?: boolean } = {}) {
  const rows = new Map<string, string>();
  const journals = new Map<string, { seq: number; at: number; dir: string; text: string }[]>();
  const conversations = new Set(["s-1"]);
  const asked: { key: string; method: string; params: Record<string, any> }[] = [];
  const heard = new Set<(payload: unknown) => void>();
  let copies = 0;
  const store = { get: async ({ scopeKey }: { scopeKey: string }) => rows.get(scopeKey) ?? null, set: async ({ scopeKey, valueJson }: { scopeKey: string; valueJson: string }) => { rows.set(scopeKey, valueJson); } };
  const put = (key: string, dir: string, text: string) => { const j = journals.get(key) ?? []; journals.set(key, j); j.push({ seq: j.length + 1, at: 0, dir, text }); for (const h of [...heard]) h({ key, stream: "stdout", chunk: "x" }); };
  const host = {
    store,
    call: async (method: string, params: Record<string, any>) => {
      if (method === "startAgent") { put(params.key, "start", "{}"); return { cwd: "/p", alreadyRunning: false }; }
      if (method === "stopAgent") { if (journals.has(params.key)) put(params.key, "exit", "{}"); return {}; }
      if (method === "forgetChat") { journals.delete(params.id); return {}; }
      if (method === "readChat") return { entries: (journals.get(params.id ?? params.key) ?? []).filter((e) => e.seq > Number(params.after ?? 0)), more: false };
      if (method !== "sendToAgent") return {};
      put(params.key, "in", String(params.text).trimEnd());
      const m = JSON.parse(params.text) as { id: number; method: string; params: Record<string, any> };
      asked.push({ key: params.key, method: m.method, params: m.params });
      const out = (line: object) => queueMicrotask(() => put(params.key, "out", JSON.stringify({ jsonrpc: "2.0", ...line })));
      const reply = (result: object) => out({ id: m.id, result });
      if (m.method === "initialize") reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {}, delete: {} } } });
      else if (m.method === "session/new") reply({ sessionId: "s-1" });
      else if (m.method === "session/fork") { const id = `copy-${++copies}`; conversations.add(id); reply({ sessionId: id }); }
      else if (m.method === "session/delete") { if (options.deletes === false) out({ id: m.id, error: { code: -1, message: "no" } }); else { conversations.delete(m.params.sessionId); reply({}); } }
      else if (m.method === "session/prompt") { out({ method: "session/update", params: { sessionId: m.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "the answer" } } } }); reply({ stopReason: "end_turn" }); }
      else reply({});
      return {};
    },
    emit: async () => {},
    listen: async (event: string, handler: (payload: unknown) => void) => { if (!event.endsWith(".output")) return () => {}; heard.add(handler); return () => heard.delete(handler); },
  } as unknown as SessionHost;
  const open = async () => { const session = new AgentSession(host, "chat", { id: "p", name: "P", icon: "p" }, () => {}, () => {}); await session.start(null); return session; };
  return { rows, journals, conversations, asked, host, store, open, kept: () => JSON.parse(rows.get("askCopies:p") ?? "[]") as { key: string; sessionId: string | null }[] };
}

test("a hidden copy answers and is gone afterwards; the chat itself gets nothing", async () => {
  const w = world();
  const session = await w.open();
  const before = w.journals.get("chat")!.length;
  expect(session.canAskCopy).toBe(true);
  expect(await session.askCopy("/context")).toBe("the answer");
  expect(w.journals.get("chat")).toHaveLength(before);
  expect([...w.journals.keys()]).toEqual(["chat"]);
  expect([...w.conversations]).toEqual(["s-1"]);
  expect(w.kept()).toEqual([]);
  expect(w.asked.find((a) => a.method === "session/prompt")!.params.sessionId).toBe("copy-1");
});

test("a copy left behind is removed the next time; a young one may belong to another window", async () => {
  const w = world();
  w.conversations.add("old").add("young");
  w.journals.set("ask-old", []).set("ask-young", []);
  const copies = askCopies(w.store, "p");
  await copies.remember({ key: "ask-old", sessionId: "old", at: Date.now() - LEFT_BEHIND_MS - 1 });
  await copies.remember({ key: "ask-young", sessionId: "young", at: Date.now() });
  await (await w.open()).askCopy("/context");
  await vi.waitFor(() => expect(w.kept().map((c) => c.key)).toEqual(["ask-young"]));
  expect([...w.conversations].sort()).toEqual(["s-1", "young"]);
  expect(w.journals.has("ask-old")).toBe(false);
});

test("a copy the provider did not delete stays remembered, and without a store none is made", async () => {
  const w = world({ deletes: false });
  const session = await w.open();
  await session.askCopy("/context");
  expect(w.kept()).toMatchObject([{ sessionId: "copy-1" }]);
  const { store: _none, ...bare } = w.host;
  const other = new AgentSession(bare as SessionHost, "chat", { id: "p", name: "P", icon: "p" }, () => {}, () => {});
  await other.start(null);
  expect(other.canAskCopy).toBe(false);
});
