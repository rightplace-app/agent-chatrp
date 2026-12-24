// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { modelCache, selectOptions, shownSelects, withPick, type ConfigSelect, type OptionPick } from "../page/acp/modelCache.js";
import { AgentSession, type SessionHost, type SessionState } from "../page/acp/session.js";
import { Composer } from "../page/Composer.js";

afterEach(() => cleanup());

const names: Record<string, string> = { a: "Alpha", b: "Beta", c: "Gamma" };
const model = (currentValue: string | undefined, values = ["a", "b"]): ConfigSelect => ({ id: "model", name: "Model", category: "model", currentValue, options: values.map((value) => ({ value, name: names[value] })) });
const effort = (currentValue: string): ConfigSelect => ({ id: "effort", name: "Reasoning", category: "thought_level", currentValue, options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] });
const pickOf = (option: ConfigSelect, value: string): OptionPick => ({ option, value, label: names[value] ?? value });

function memory(first: Record<string, string> = {}) {
  const rows = new Map(Object.entries(first));
  return { rows, writes: 0, async get({ scopeKey }: { scopeKey: string }) { return rows.get(scopeKey) ?? null; }, async set({ scopeKey, valueJson }: { scopeKey: string; valueJson: string }) { this.writes += 1; rows.set(scopeKey, valueJson); } };
}

test("a provider's list is kept for the next page and replaced only by another answer", async () => {
  const store = memory();
  const cache = modelCache(store);
  expect(await cache.load("p")).toBeUndefined();
  expect(cache.learn("p", [model("a"), effort("low"), { ...model("x"), id: "mode", category: "mode" }], true)).toBe(true);
  expect(cache.learn("p", [model("a"), effort("low")], true)).toBe(false);
  expect(store.writes).toBe(1);
  const later = modelCache(store);
  expect((await later.load("p"))!.map((o) => o.id)).toEqual(["model", "effort"]);
  // A chat with a model of its own changes the list, not what a new chat starts with.
  expect(later.learn("p", [model("b", ["a", "b", "c"]), effort("high")], false)).toBe(true);
  expect(later.get("p")![0]).toMatchObject({ currentValue: "a", options: [{ value: "a" }, { value: "b" }, { value: "c" }] });
  // An answer without models leaves the known ones.
  later.learn("p", [effort("high")], true);
  expect(later.get("p")!.map((o) => o.id)).toEqual(["model", "effort"]);
  expect(later.learn("p", [], true)).toBe(false);
});

test("a broken row or a failing store is no list", async () => {
  expect(await modelCache(memory({ "models:p": "{oops" })).load("p")).toBeUndefined();
  expect(await modelCache(memory({ "models:p": '[{"id":1}]' })).load("p")).toBeUndefined();
  expect(await modelCache({ get: async () => { throw new Error("no"); }, set: async () => {} }).load("p")).toBeUndefined();
  expect(await modelCache(undefined).load("p")).toBeUndefined();
});

test("cached lists stand in only until the provider answers, and only a new chat takes their values", () => {
  const cached = [model("a"), effort("low")];
  expect(shownSelects({ live: [], cached, answered: false, fresh: true })).toEqual(cached);
  expect(shownSelects({ live: [], cached, answered: false, fresh: false })[0].currentValue).toBeUndefined();
  expect(shownSelects({ live: [model("b")], cached, answered: false, fresh: false }).map((o) => o.currentValue)).toEqual(["b", undefined]);
  expect(shownSelects({ live: [], cached, answered: true, fresh: true })).toEqual([]);
  const picks = withPick(withPick([], pickOf(model("a"), "c")), pickOf(model("a"), "b"));
  expect(shownSelects({ live: [], cached, answered: false, fresh: true, picks })[0].currentValue).toBe("b");
  // A pick the provider's own list no longer has is not shown.
  expect(shownSelects({ live: [model("a", ["a"])], answered: true, fresh: true, picks })[0].currentValue).toBe("a");
});

/** A session whose provider opens the conversation, and sets options, when told to. */
async function begin(options: ConfigSelect[], picks: OptionPick[] = []) {
  const entries: { seq: number; at: number; dir: string; text: string }[] = [];
  const sent: { method: string; params: Record<string, unknown> }[] = [];
  let heard: (payload: unknown) => void = () => {};
  let now = options;
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => { open = resolve; });
  const add = (dir: string, text: string) => { entries.push({ seq: entries.length + 1, at: 0, dir, text }); };
  const host = {
    call: async (method: string, params: Record<string, unknown>) => {
      if (method === "startAgent") { add("start", "{}"); return { cwd: "/p", alreadyRunning: false }; }
      if (method === "readChat") return { entries: entries.filter((e) => e.seq > Number(params.after ?? 0)), more: false };
      if (method === "sendToAgent") {
        add("in", String(params.text).trimEnd());
        const m = JSON.parse(String(params.text)) as { id: number; method: string; params: Record<string, unknown> };
        sent.push(m);
        const reply = (result: object) => { add("out", JSON.stringify({ jsonrpc: "2.0", id: m.id, result })); heard({ key: "k", stream: "stdout", chunk: "x" }); };
        if (m.method === "initialize") queueMicrotask(() => reply({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] }));
        if (m.method === "session/new") void opened.then(() => reply({ sessionId: "s", configOptions: now }));
        if (m.method === "session/set_config_option") {
          now = now.map((o) => (o.id === m.params.configId ? { ...o, currentValue: String(m.params.value) } : o));
          setTimeout(() => reply({ configOptions: now }), 20);
        }
        if (m.method === "session/prompt") queueMicrotask(() => reply({ stopReason: "end_turn" }));
      }
      return {};
    },
    emit: async () => {},
    listen: async (event: string, handler: (payload: unknown) => void) => { if (event.endsWith(".output")) heard = handler; return () => {}; },
  } as unknown as SessionHost;
  const seen: SessionState[] = [];
  const session = new AgentSession(host, "k", { id: "p", name: "Provider", icon: "p" }, (s) => { seen.push(s); }, () => {}, undefined, null, picks);
  const started = session.start(null);
  return { session, seen, sent, open, started, last: () => seen[seen.length - 1] };
}
const methods = (sent: { method: string }[]) => sent.map((m) => m.method).filter((m) => m !== "initialize" && m !== "session/new");
const current = (s: SessionState) => selectOptions(s.transcript).map((o) => o.currentValue);

test("a model and a reasoning picked during the start are set before the first message goes out", async () => {
  const { session, sent, open, started, last } = await begin([model("a"), effort("low")]);
  void session.pick(pickOf(effort("low"), "high"));
  void session.pick(pickOf(model("a"), "b"));
  expect(last().picked).toHaveLength(2);
  open();
  await vi.waitFor(() => expect(last().phase).toBe("ready"));
  expect(await session.prompt("hi")).toBe(true);
  await started;
  expect(methods(sent)).toEqual(["session/set_config_option", "session/set_config_option", "session/prompt"]);
  expect(sent.filter((m) => m.method === "session/set_config_option").map((m) => m.params.configId)).toEqual(["model", "effort"]);
  expect(current(last())).toEqual(["b", "high"]);
  expect(last().picked).toEqual([]);
});

test("a picked model the provider no longer has: its own is used, and the chat says so once", async () => {
  const { session, sent, open, started, last } = await begin([model("a")], [pickOf(model("a", ["a", "c"]), "c")]);
  open();
  await started;
  await session.prompt("hi");
  expect(methods(sent)).toEqual(["session/prompt"]);
  const notices = last().transcript.items.filter((i) => i.kind === "notice");
  expect(notices).toHaveLength(1);
  expect((notices[0] as { text: string }).text).toBe("Provider does not offer the model Gamma now, so Alpha is used.");
});

const show = (props: Partial<Parameters<typeof Composer>[0]>) => {
  cleanup();
  render(<Composer agents={[{ id: "p", name: "Provider", icon: "p" }]} agentId="p" text="" onText={() => {}} onSend={() => {}} {...props} />);
  return screen.getByRole("button", { name: "Provider and model" });
};
const loading = () => screen.queryByRole("status", { name: "Loading the model" });

test("the box and the picker show the cached list at once, and a pick while the provider starts", async () => {
  const { last, session } = await begin([model("a")]);
  await vi.waitFor(() => expect(last()?.phase).toBe("starting"));
  const onPick = vi.fn();
  const fresh = { onPickProvider: () => {}, cachedOptions: [model("a")], onPick };
  expect(show(fresh).textContent).toContain("Alpha");
  expect(show({ ...fresh, state: last(), session }).textContent).toContain("Alpha");
  expect(loading()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Provider and model" }));
  fireEvent.click(screen.getByRole("option", { name: "Beta" }));
  expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ value: "b", label: "Beta" }));
  expect(show({ ...fresh, state: { ...last(), picked: [pickOf(model("a"), "b")] }, session }).textContent).toContain("Beta");
  // While it is being set the picked name stays; without any list it still loads.
  expect(show({ ...fresh, state: { ...last(), phase: "ready", transcript: { ...last().transcript, configOptions: [model("a")] }, changing: "model", picked: [pickOf(model("a"), "b")] }, session }).textContent).toContain("Beta");
  expect(loading()).toBeNull();
  show({ state: last(), session });
  expect(loading()).toBeTruthy();
});

test("a provider that needs a sign-in says so, also over the cached list", async () => {
  const { last } = await begin([model("a")]);
  await vi.waitFor(() => expect(last()?.phase).toBe("starting"));
  const auth = { onPickProvider: () => {}, state: { ...last(), phase: "auth" as const } };
  fireEvent.click(show({ ...auth, cachedOptions: [model("a")] }));
  expect(screen.getByText(/Provider needs you to sign in/)).toBeTruthy();
  expect(screen.getByRole("option", { name: "Beta" })).toBeTruthy();
  fireEvent.click(show(auth));
  expect(screen.getByText("Sign in to Provider to see its models.")).toBeTruthy();
});

test("a failed start keeps the cached list; a saved chat does not take the cache's model", async () => {
  const { last } = await begin([model("a")]);
  await vi.waitFor(() => expect(last()?.phase).toBe("starting"));
  expect(show({ onPickProvider: () => {}, cachedOptions: [model("a")], state: { ...last(), phase: "failed", error: "no" } }).textContent).toContain("Alpha");
  expect(show({ cachedOptions: [model("a")], state: last() }).textContent).not.toContain("Alpha");
});
