// @vitest-environment jsdom
/** Calling agents, through the whole page and a stand-in for Core: providers, the device database and events. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { QueueList } from "../page/Queue.js";
import { reportMessage } from "../page/acp/calls.js";
import { asDeclared } from "./declared.js";

vi.mock("../page/Composer.js", () => ({
  Elapsed: () => null,
  Composer: ({ onSend, text }: { onSend: (t: string, m: [], a: []) => void; text: string }) => (
    <form aria-label="composer" onSubmit={(e) => { e.preventDefault(); onSend(new FormData(e.currentTarget).get("t") as string, [], []); }}><input name="t" aria-label="message" defaultValue={text} /><output>{text}</output></form>
  ),
}));
const { default: AgentChatApp } = await import("../page/AgentChatApp.js");

afterEach(cleanup);
type Json = Record<string, any>;
const A = "@rightplace/agent-chat.";

/** `answer` says what the provider does with a prompt: words, or nothing yet. */
function core(answer: (agentId: string, text: string, message: Json, emit: (line: object) => void) => string | null, capabilities: Json = {}) {
  const chats: Json[] = [], calls: Json[] = [], queue: Json[] = [], notes: Json[] = [], prompts: { agentId: string; text: string; key: string }[] = [], opened: Json[] = [], chosen: string[] = [];
  const agents: Json[] = [
    { id: "a/kai", name: "Kai", role: "Builds", color: "#0d9488", provider: "antigravity", model: null, mode: null, worktree: false, instructions: "Small changes.", notes: [], skills: [], deviceNotes: [] },
    { id: "a/noor", name: "Noor", role: null, color: "#db2777", provider: "opencode", model: null, mode: null, worktree: false, instructions: "", notes: [], skills: [], deviceNotes: [] },
    { id: "a/new", name: "Newbie", role: null, color: "#000000", provider: null, model: null, mode: null, worktree: false, instructions: "", notes: [], skills: [], deviceNotes: [] },
  ];
  const budget = { may: 2_000_000 }, savedTeams: Json[] = [], judged: Json[] = [];
  /** The chat's own model calls agents, as the backend writes it down. */
  const modelCalls = (key: string, wanted: [string, string][]) => {
    const groupId = `g-${calls.length}`;
    for (const [agent, request] of wanted) calls.push({ id: `m-${calls.length}`, groupId, parentChatId: key.replace(/^key-/, ""), chatId: "", text: "", state: "requested", report: null, createdAt: Date.now(), madeBy: "chat", agent, request });
    tell(`${A}calls`, {});
  };
  const runs = new Map<string, { agentId: string; running: boolean; entries: Json[] }>();
  const listeners = new Set<{ event: string; handler: (p: unknown) => void }>();
  const tell = (event: string, payload: object) => { for (const l of [...listeners]) if (l.event === event) l.handler(payload); };
  const log = (key: string, dir: string, text: string) => { const run = runs.get(key)!; run.entries.push({ seq: run.entries.length + 1, at: Date.now(), dir, text }); };
  const out = (key: string) => (line: object) => { log(key, "out", JSON.stringify(line)); tell(`${A}output`, { key, stream: "stdout", chunk: "x" }); };
  const group = (id: string) => calls.filter((c) => c.groupId === id);
  const db: Record<string, (p: Json) => unknown> = {
    listAgents: () => ({ agents: [{ id: "claude-code", name: "Claude Code", icon: "claude-code" }, { id: "antigravity", name: "Antigravity", icon: "x" }, { id: "opencode", name: "OpenCode", icon: "x" }] }),
    listChats: () => ({ chats: chats.map((c) => ({ ...c })) }),
    saveChat: ({ chat }) => {
      let row = chats.find((c) => c.id === chat.id);
      if (!row) { row = { title: "", createdAt: Date.now() + chats.length, lastUsedAt: Date.now(), agentSessionId: null }; chats.unshift(row); }
      for (const [k, v] of Object.entries(chat)) if (v !== undefined && v !== null && !["touch", "seen"].includes(k)) row[k] = v;
      return { chat: { ...row } };
    },
    setCalled: ({ id, parentChatId, profile }) => Object.assign(chats.find((c) => c.id === id)!, { parentChatId, profile }),
    setIdentity: ({ id, hash }) => Object.assign(chats.find((c) => c.id === id)!, { identity: hash }),
    listSavedAgents: () => ({ available: true, agents, teams: savedTeams.map((t) => ({ id: `a/${t.id}`, resourceId: "a", name: t.name, resourceName: "Agents", leader: t.leader, members: ["kai", "noor"] })) }),
    getSavedTeam: ({ team }) => savedTeams.find((t) => `a/${t.id}` === team),
    keepPlan: ({ team, plan }) => { savedTeams.find((t) => `a/${t.id}` === team)!.plans.push(plan); return { ok: true }; },
    judgePlan: (p) => { judged.push(p); return { ok: true }; },
    startTeam: (p) => { for (const c of p.calls) calls.push({ ...c, id: `t-${calls.length}`, groupId: p.groupId, parentChatId: p.parentChatId, chatId: "", text: p.text, team: p.team, state: "requested", report: null, createdAt: Date.now(), madeBy: "team", step: 0, stage: 1 }); return { ok: true }; },
    advanceTeam: ({ groupId, from, team, step, calls: more }) => {
      const g = group(groupId);
      if (g[0]!.team.token !== from || g.some((c) => ["requested", "starting", "running"].includes(c.state) || c.held || c.delivered)) return { advanced: false, over: false };
      for (const c of g) c.team = team;
      for (const c of more) calls.push({ ...c, id: `t-${calls.length}`, groupId, parentChatId: g[0]!.parentChatId, chatId: "", text: g[0]!.text, team, state: "requested", report: null, createdAt: Date.now() + calls.length, madeBy: "team", step, stage: 1, decider: g[0]!.decider });
      return { advanced: true, over: false };
    },
    noteTeam: ({ groupId, team }) => { for (const c of group(groupId)) c.team = team; return { changed: true }; },
    getSavedAgent: ({ agent }) => agents.find((a) => a.id === agent),
    noteForAgent: (p) => { notes.push(p); return {}; },
    listCalls: () => ({ calls: calls.filter((c) => !c.delivered || (c.team?.phase === "done" && !c.team.closed)).map((c) => ({ ...c })), used: calls.filter((c) => c.tokens).map((c) => ({ id: c.parentChatId, chatId: c.chatId, used: c.tokens, budget: budget.may })) }),
    callKey: ({ id }) => ({ key: `key-${id}` }),
    claimCall: ({ id }) => { const c = calls.find((x) => x.id === id)!; if (c.state !== "requested") return { claimed: false }; Object.assign(c, { state: "starting", claimedAt: Date.now() }); return { claimed: true }; },
    startCall: ({ id, chatId }) => { const c = calls.find((x) => x.id === id)!; if (c.state !== "starting") return { started: false }; Object.assign(c, { state: "running", chatId, claimedAt: Date.now() }); return { started: true }; },
    stopCalls: ({ id }) => { for (const c of calls) if (c.parentChatId === id && !c.delivered) { c.held = true; if (["requested", "starting", "running"].includes(c.state)) Object.assign(c, { state: "stopped", report: "You stopped it." }); } return { ok: true }; },
    allowMore: () => { budget.may += 2_000_000; return { ok: true }; },
    addCalls: (p) => { for (const c of p.calls) calls.push({ ...c, groupId: p.groupId, parentChatId: p.parentChatId, text: p.text, state: "running", report: null, createdAt: Date.now() }); return {}; },
    settleCall: ({ id, state, report, tokens }) => { const c = calls.find((x) => x.id === id)!; if (!["starting", "running"].includes(c.state)) return { settled: false }; Object.assign(c, { state, report, tokens }); return { settled: true }; },
    sendReports: ({ groupId, queuedId, message }) => {
      const g = group(groupId);
      if ((g[0]!.team && g[0]!.team.phase !== "done") || g.some((c) => ["requested", "starting", "running"].includes(c.state) || c.held || c.delivered) || !g.some((c) => c.state === "reported" || c.madeBy === "chat")) return { sent: false };
      for (const c of g) c.delivered = true;
      queue.push({ id: queuedId, chatId: g[0]!.parentChatId, state: "queued", message, createdAt: Date.now() });
      return { sent: true };
    },
    setRound: ({ groupId, readings, decider }) => { for (const c of group(groupId)) Object.assign(c, { ...(readings !== undefined ? { readings } : {}), ...(decider ? { decider } : {}) }); return { changed: true }; },
    nextStage: ({ groupId }) => {
      const g = group(groupId), stage = Math.max(...g.map((c) => c.stage ?? 1)), last = g.filter((c) => (c.stage ?? 1) === stage && c.state === "reported");
      if (g.some((c) => ["requested", "starting", "running"].includes(c.state) || c.held || c.delivered) || stage > (g[0]!.readings ?? 0) || last.length < 2) return { calls: [] };
      const made = last.map((c) => ({ ...c, id: `${c.id}-${stage + 1}`, stage: stage + 1, state: "running", report: null, createdAt: Date.now() + 1 }));
      calls.push(...made);
      return { calls: made };
    },
    dismissCalls: ({ groupId }) => { for (const c of group(groupId)) c.delivered = true; return { dismissed: true }; },
    listQueue: ({ id }) => ({ rows: queue.filter((q) => q.chatId === id).map((q) => ({ claimedAt: null, requestId: null, startSeq: null, ...q })), paused: null }),
    addQueued: ({ id, queuedId, message }) => { queue.push({ id: queuedId, chatId: id, state: "queued", message, createdAt: Date.now() }); return { ok: true }; },
    claimQueued: ({ queuedId, requestId, startSeq }) => { const q = queue.find((x) => x.id === queuedId); if (!q || q.state !== "queued") return { claimed: false }; Object.assign(q, { state: "sending", requestId, startSeq, claimedAt: Date.now() }); return { claimed: true, message: q.message, data: [] }; },
    removeQueued: ({ queuedId }) => { const at = queue.findIndex((x) => x.id === queuedId); if (at >= 0) queue.splice(at, 1); return {}; },
    startAgent: ({ key, agentId }) => {
      const run = runs.get(key) ?? { agentId, running: false, entries: [] };
      runs.set(key, run);
      const alreadyRunning = run.running;
      if (!alreadyRunning) { run.running = true; log(key, "start", "{}"); }
      return { cwd: "/project", alreadyRunning };
    },
    readChat: ({ id, after }) => ({ entries: (runs.get(id)?.entries ?? []).filter((e) => e.seq > (after ?? 0)) }),
    sendToAgent: ({ key, text }) => {
      log(key, "in", String(text).trimEnd());
      const m = JSON.parse(text), emit = out(key), { agentId } = runs.get(key)!;
      const reply = (result: object) => emit({ jsonrpc: "2.0", id: m.id, result });
      if (m.method === "initialize") reply({ protocolVersion: 1, agentCapabilities: { loadSession: false, ...(agentId === "antigravity" ? capabilities : {}) } });
      else if (m.method === "session/new") { opened.push({ agentId, params: m.params }); emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId: `s-${key}`, update: { sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact", description: "Shorter" }] } } }); reply({ sessionId: `s-${key}`, configOptions: [{ id: "model", name: "Model", category: "model", currentValue: "small", options: [{ value: "small", name: "S" }, { value: "big", name: "B" }] }] }); }
      else if (m.method === "session/set_config_option") { chosen.push(`${agentId}:${m.params.value}`); reply({ configOptions: [{ id: "model", name: "Model", category: "model", currentValue: m.params.value, options: [{ value: "small", name: "S" }, { value: "big", name: "B" }] }] }); }
      else if (m.method === "session/prompt") {
        const said = m.params.prompt.map((b: Json) => b.text).join("");
        prompts.push({ agentId, text: said, key });
        const words = answer(agentId, said, m, emit);
        if (words !== null) finish(key, m.id, words);
      } else if (m.method) reply({});
      return {};
    },
  };
  const finish = (key: string, id: number, words: string, stopReason = "end_turn", usage?: Json) => {
    const emit = out(key);
    if (words) emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId: `s-${key}`, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: words } } } });
    emit({ jsonrpc: "2.0", id, result: { stopReason, ...(usage ? { usage } : {}) } });
  };
  const seeds: Json[] = [];
  const ctx = (state: Json = {}) => ({
    resourceId: "ac", projectId: "p", signal: new AbortController().signal,
    methods: new Proxy({}, { get: (_, name: string) => async (p: Json) => structuredClone(db[name.replace(A, "")]?.(asDeclared(name, p)) ?? {}) }),
    sdk: {
      workspaces: { takeSeed: async () => seeds.shift() ?? null },
      events: { listen: async (event: string, handler: (p: unknown) => void) => { const l = { event, handler }; listeners.add(l); return () => listeners.delete(l); }, emit: async (event: string, p: object) => tell(event, p) },
      viewState: { get: async (k: string) => state[k] ?? null, set: async (k: string, v: unknown) => { state[k] = v; }, delete: async (k: string) => { delete state[k]; } },
    },
  }) as unknown as AppletCtx;
  return { ctx, budget, savedTeams, judged, modelCalls, chats, calls, queue, notes, prompts, opened, agents, finish, runs, chosen, seeds };
}

const write = async (text: string, page: HTMLElement = document.body) => {
  const box = within(page).getByLabelText("message") as HTMLInputElement;
  box.value = text;
  await act(async () => { fireEvent.submit(within(page).getByRole("form", { name: "composer" })); });
};
const ready = (page: HTMLElement = document.body) => waitFor(() => within(page).getByRole("form", { name: "composer" }));

it("two agents are called, work with their own providers, and their reports go on together", async () => {
  const c = core((agentId, text) => agentId === "antigravity" ? "Built it.\nRemember: tests need Node 22" : agentId === "opencode" ? "Two problems." : text.includes("<agent-reports>") ? "I will fix both." : "?");
  render(<AgentChatApp ctx={c.ctx()} />);
  await ready();
  await write("@Kai build it and @Noor review it");
  await waitFor(() => expect(c.prompts.some((p) => p.agentId === "claude-code")).toBe(true), { timeout: 5000 });
  const parent = c.chats.find((x) => !x.parentChatId)!;
  expect(c.chats.filter((x) => x.parentChatId === parent.id).map((x) => [x.profile.name, x.agentId]).sort()).toEqual([["Kai", "antigravity"], ["Noor", "opencode"]]);
  const kai = c.prompts.find((p) => p.agentId === "antigravity")!;
  expect(kai.text).toMatch(/^<agent-instructions>\nYou are Kai\. Builds\n\nSmall changes\./);
  expect(kai.text).toContain("@Kai build it and @Noor review it\n</agent-request>");
  const went = c.prompts.filter((p) => p.agentId === "claude-code");
  expect(went).toHaveLength(1);
  expect(went[0]!.text).toMatch(/^@Kai build it and @Noor review it\n\n<agent-reports>/);
  expect(went[0]!.text).toContain("Built it.");
  expect(went[0]!.text).not.toContain("Remember");
  expect(went[0]!.text).toContain("Two problems.");
  expect(c.notes).toEqual([expect.objectContaining({ agent: "a/kai", text: "tests need Node 22" })]);
  await waitFor(() => expect(screen.getByText("I will fix both.")).toBeTruthy());
  expect(screen.getByText("Two problems.")).toBeTruthy();
  expect(document.body.textContent).not.toContain("<agent-");
  // Called again, Kai goes on in the same chat, and is not told again who it is.
  await write("@Kai fix them");
  await waitFor(() => expect(c.prompts.filter((p) => p.agentId === "antigravity")).toHaveLength(2), { timeout: 5000 });
  expect(c.chats.filter((x) => x.profile?.name === "Kai")).toHaveLength(1);
  expect(c.prompts.filter((p) => p.agentId === "antigravity")[1]!.text).toMatch(/^<agent-request /);
  await waitFor(() => expect(c.prompts.filter((p) => p.agentId === "claude-code")).toHaveLength(2), { timeout: 5000 });
}, 20_000);

it("a provider that takes a system prompt gets the agent there, not in the message", async () => {
  const c = core((agentId) => (agentId === "antigravity" ? "Done." : "ok"), { sessionCapabilities: { systemPrompt: {} } });
  render(<AgentChatApp ctx={c.ctx()} />);
  await ready();
  await write("@Kai go");
  await waitFor(() => expect(c.prompts.some((p) => p.agentId === "antigravity")).toBe(true), { timeout: 5000 });
  expect(c.opened.find((o) => o.agentId === "antigravity")!.params.systemPrompt).toMatchObject({ mode: "append", content: [{ type: "text", text: expect.stringContaining("You are Kai.") }] });
  expect(c.prompts.find((p) => p.agentId === "antigravity")!.text).toMatch(/^<agent-request /);
}, 20_000);

it("with two windows open, each agent is asked once and the reports go on once", async () => {
  const c = core((agentId) => (agentId === "claude-code" ? "ok" : "Done."));
  const first = document.body.appendChild(document.createElement("div")), second = document.body.appendChild(document.createElement("div"));
  render(<AgentChatApp ctx={c.ctx()} />, { container: first });
  render(<AgentChatApp ctx={c.ctx()} />, { container: second });
  await ready(first);
  await ready(second);
  await write("@Noor go", first);
  await waitFor(() => expect(c.prompts.some((p) => p.agentId === "claude-code")).toBe(true), { timeout: 5000 });
  await act(() => new Promise((resolve) => setTimeout(resolve, 1500)));
  expect(c.prompts.map((p) => p.agentId).sort()).toEqual(["claude-code", "opencode"]);
}, 20_000);

it("nothing is sent when an agent cannot be called, and the words stay", async () => {
  const c = core(() => "ok");
  render(<AgentChatApp ctx={c.ctx()} />);
  await ready();
  await write("@Newbie go");
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Newbie has no provider yet"));
  expect([c.chats.length, c.prompts.length]).toEqual([0, 0]);
  expect(screen.getByText("@Newbie go")).toBeTruthy();
});

it("a request for permission is answered from the calling chat, and a stopped agent sends nothing on", async () => {
  let asked: Json | null = null;
  const c = core((agentId, _text, message, emit) => {
    if (agentId !== "opencode") return "ok";
    asked = message;
    emit({ jsonrpc: "2.0", id: 900, method: "session/request_permission", params: { toolCall: { title: "Run pnpm test" }, options: [{ optionId: "y", name: "Allow", kind: "allow_once" }] } });
    return null;
  });
  render(<AgentChatApp ctx={c.ctx()} />);
  await ready();
  await write("@Noor go");
  await waitFor(() => expect(screen.getByText("Noor: Run pnpm test")).toBeTruthy(), { timeout: 5000 });
  fireEvent.click(screen.getByRole("button", { name: "Allow" }));
  const key = c.chats.find((x) => x.profile)!.id;
  await waitFor(() => expect(c.runs.get(key)!.entries.some((e) => e.dir === "in" && e.text.includes('"optionId":"y"'))).toBe(true));
  await act(async () => { c.finish(key, asked!.id, "", "cancelled"); });
  await waitFor(() => expect(screen.getByText("No agent answered, so nothing was sent on.")).toBeTruthy(), { timeout: 5000 });
  expect(c.prompts.map((p) => p.agentId)).toEqual(["opencode"]);
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  await waitFor(() => expect(screen.queryByText("No agent answered, so nothing was sent on.")).toBeNull());
}, 20_000);

it("a page closed in the middle of a call goes on when it is opened again", async () => {
  let hold: Json | null = null;
  const c = core((agentId, _t, message) => { if (agentId === "opencode") { hold = message; return null; } return "ok"; });
  const state = {};
  const page = render(<AgentChatApp ctx={c.ctx(state)} />);
  await ready();
  await write("@Noor go");
  await waitFor(() => expect(hold).not.toBeNull(), { timeout: 5000 });
  page.unmount();
  c.finish(c.chats.find((x) => x.profile)!.id, hold!.id, "Finished while you were away.");
  render(<AgentChatApp ctx={c.ctx(state)} />);
  await waitFor(() => expect(c.prompts.some((p) => p.agentId === "claude-code" && p.text.includes("Finished while you were away."))).toBe(true), { timeout: 8000 });
  expect(c.prompts).toHaveLength(2);
}, 20_000);

it.each([1, 2])("an agent changed between two calls is called as it is now, in the same chat, with %i windows open", async (windows) => {
  const c = core((agentId) => (agentId === "opencode" ? "Hello." : "ok"));
  const first = document.body.appendChild(document.createElement("div"));
  render(<AgentChatApp ctx={c.ctx()} />, { container: first });
  await ready(first);
  if (windows === 2) render(<AgentChatApp ctx={c.ctx()} />, { container: document.body.appendChild(document.createElement("div")) });
  await write("@Noor hello", first);
  await waitFor(() => expect(c.prompts.map((p) => p.agentId)).toEqual(["opencode", "claude-code"]), { timeout: 5000 });
  expect(c.chosen).toEqual([]);
  Object.assign(c.agents[1]!, { model: "big", instructions: "Speak French." });
  await write("@Noor again", first);
  await waitFor(() => expect(c.prompts).toHaveLength(4), { timeout: 5000 });
  expect(c.chosen).toEqual(["opencode:big"]);
  expect(c.prompts[2]!.text).toMatch(/^<agent-instructions>\nYour instructions changed\./);
  expect(c.prompts[2]!.text).toContain("Speak French.");
  expect(c.chats.filter((x) => x.profile)).toHaveLength(1);
}, 20_000);

it("an agent's page opens one of its chats here, also when this page is already open", async () => {
  const c = core((agentId) => (agentId === "opencode" ? "Hello from Noor." : "ok"));
  render(<AgentChatApp ctx={c.ctx()} />);
  await ready();
  await write("@Noor hello");
  await waitFor(() => expect(c.prompts).toHaveLength(2), { timeout: 5000 });
  expect(screen.queryByText("Instructions given to this agent")).toBeNull();
  c.seeds.push({ chatId: c.chats.find((x) => x.profile)!.id });
  await waitFor(() => expect(screen.getByText("Instructions given to this agent")).toBeTruthy(), { timeout: 4000 });
}, 20_000);

it("an agent's or a team's page starts a new chat here with its name written, also when this page is already open", async () => {
  const c = core(() => "ok");
  c.seeds.push({ call: "a/kai" });
  render(<AgentChatApp ctx={c.ctx({ lastChatId: "gone" })} />);
  await ready();
  const typed = () => screen.getByRole("status").textContent;
  await waitFor(() => expect(typed()).toBe("@Kai "), { timeout: 4000 });
  await write("hello");
  await waitFor(() => expect(c.prompts).toHaveLength(1), { timeout: 5000 });
  // From an open chat, to a team made after the list was read. Its name has a space.
  c.savedTeams.push({ id: "t", name: "Feature team", leader: "kai", plans: [] });
  c.seeds.push({ call: "a/t" });
  await waitFor(() => expect(typed()).toBe('@"Feature team" '), { timeout: 4000 });
  expect(c.chats).toHaveLength(1);
  // Another one before anything was sent takes its place.
  c.seeds.push({ call: "a/noor" });
  await waitFor(() => expect(typed()).toBe("@Noor "), { timeout: 4000 });
}, 20_000);

it("says so when the agent a new chat was asked for is not here", async () => {
  const c = core(() => "ok");
  c.seeds.push({ call: "b/none" });
  render(<AgentChatApp ctx={c.ctx()} />);
  await ready();
  await waitFor(() => expect(screen.getByText(/That agent was not found here/)).toBeTruthy(), { timeout: 12_000 });
}, 20_000);

const GUIDE = /^<agent-guide>[\s\S]*"key":"(key-[^"]+)"[\s\S]*<\/agent-guide>\n\n/;

it("a chat's own model is told how to call agents where they are spoken of, calls them, and goes on from the reports", async () => {
  const c = core((agentId, text, message) => {
    const key = GUIDE.exec(text)?.[1];
    if (key) c.modelCalls(key, [["kai", "Build the form"], ["Nobody", "x"]]);
    if (agentId === "antigravity") { setTimeout(() => c.finish(c.prompts.find((p) => p.agentId === "antigravity")!.key, message.id, "Built it.\nRemember: forms live in web/", "end_turn", { totalTokens: 2_500_000, cachedReadTokens: 400_000 })); return null; }
    return text.startsWith("<agent-reports>") ? "Kai built it." : key ? "I asked Kai." : "Hello.";
  });
  render(<AgentChatApp ctx={c.ctx()} />);
  await ready();
  await write("hello");
  await waitFor(() => expect(screen.getByText("Hello.")).toBeTruthy());
  expect(c.prompts[0]!.text).toBe("hello");
  await write("have Kai build the form");
  await waitFor(() => expect(screen.getByText("Kai built it.")).toBeTruthy(), { timeout: 5000 });
  const own = c.prompts.filter((p) => p.agentId === "claude-code");
  expect(own[1]!.text).toMatch(GUIDE);
  expect(own[1]!.text).toMatch(/have Kai build the form$/);
  expect(own).toHaveLength(3);
  expect(own[2]!.text).toContain('<report agent="Kai"');
  expect(own[2]!.text).toContain("There is no agent named Nobody. The agents here: Kai, Noor, Newbie.");
  const kai = c.prompts.filter((p) => p.agentId === "antigravity");
  expect(kai).toHaveLength(1);
  expect(kai[0]!.text).toContain("Build the form\n</agent-request>");
  expect(kai[0]!.text).not.toContain("<agent-guide>");
  // A note is kept also when the chat's model made the call, and is no part of the report.
  expect(c.notes).toEqual([expect.objectContaining({ agent: "a/kai", text: "forms live in web/" })]);
  expect(own[2]!.text).not.toContain("Remember");
  expect(document.body.textContent).not.toContain("<agent-");
  // What it used, without what the provider read again from its cache, is over what the agents may use.
  await waitFor(() => expect(screen.getByText("2.1M of 2M tokens")).toBeTruthy());
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Go on" })); });
  await waitFor(() => expect(screen.getByText("2.1M of 4M tokens")).toBeTruthy());
  // Told once: the next message about agents goes out without the guide.
  await write("thank Kai");
  await waitFor(() => expect(c.prompts.filter((p) => p.agentId === "claude-code")).toHaveLength(4));
  expect(c.prompts.at(-1)!.text).toBe("thank Kai");
}, 20_000);

it("a provider's command goes out as it is, and the guide waits for the next message", async () => {
  const c = core(() => "ok");
  render(<AgentChatApp ctx={c.ctx()} />);
  await ready();
  await write("hello");
  await waitFor(() => expect(c.prompts).toHaveLength(1));
  await write("/compact keep what Kai said");
  await waitFor(() => expect(c.prompts).toHaveLength(2));
  expect(c.prompts[1]!.text).toBe("/compact keep what Kai said");
  await write("go on");
  await waitFor(() => expect(c.prompts).toHaveLength(3));
  expect(c.prompts[2]!.text).toMatch(GUIDE);
});

it("Stop all ends the agents and the chat's own turn, and nothing goes on", async () => {
  const c = core((agentId, text) => {
    const key = GUIDE.exec(text)?.[1];
    if (key) c.modelCalls(key, [["Kai", "Build"], ["Noor", "Review"]]);
    return null;
  });
  render(<AgentChatApp ctx={c.ctx()} />);
  await ready();
  await write("let the agents do it");
  await waitFor(() => expect(c.prompts).toHaveLength(3), { timeout: 5000 });
  await act(async () => { fireEvent.click(screen.getByText(/2 agents, 2 working/)); });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Stop all" })); });
  await waitFor(() => expect(screen.getByText("You stopped the agents, so nothing was sent on.")).toBeTruthy());
  const cancelled = [...c.runs.values()].filter((run) => run.entries.some((e) => e.dir === "in" && e.text.includes("session/cancel")));
  expect(cancelled).toHaveLength(3);
  for (const p of c.prompts) c.finish(p.key, JSON.parse(c.runs.get(p.key)!.entries.find((e) => e.text.includes("session/prompt"))!.text).id, "", "cancelled");
  await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
  expect(c.prompts).toHaveLength(3);
}, 20_000);

it("two windows start a call of the chat's model once", async () => {
  const c = core((agentId, text) => {
    const key = GUIDE.exec(text)?.[1];
    if (key) c.modelCalls(key, [["Kai", "Build"]]);
    return agentId === "antigravity" ? "Built." : "ok";
  });
  const one = render(<AgentChatApp ctx={c.ctx()} />).container, two = render(<AgentChatApp ctx={c.ctx()} />).container;
  await ready(one); await ready(two);
  await write("ask Kai", one);
  await waitFor(() => expect(c.prompts.filter((p) => p.agentId === "claude-code")).toHaveLength(2), { timeout: 8000 });
  await act(async () => { await new Promise((r) => setTimeout(r, 500)); });
  expect(c.prompts.filter((p) => p.agentId === "antigravity")).toHaveLength(1);
  expect(c.prompts.filter((p) => p.agentId === "claude-code")).toHaveLength(2);
}, 20_000);

it("agents read each other's answers once, then the chat decides", async () => {
  const c = core((agentId, text) => {
    if (agentId === "claude-code") return text.includes("Decide now") ? "Decided: files." : "?";
    const me = agentId === "antigravity" ? "Kai" : "Noor";
    return text.includes("--- end of") ? `${me} second` : null;
  });
  render(<AgentChatApp ctx={c.ctx()} />);
  await ready();
  await write("@Kai @Noor where do we store it?");
  await waitFor(() => expect(c.prompts).toHaveLength(2), { timeout: 5000 });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Once" })); });
  for (const p of [...c.prompts]) c.finish(p.key, JSON.parse(c.runs.get(p.key)!.entries.find((e) => e.text.includes("session/prompt"))!.text).id, p.agentId === "antigravity" ? "Files." : "A table.");
  await waitFor(() => expect(screen.getByText("Decided: files.")).toBeTruthy(), { timeout: 8000 });
  const kai = c.prompts.filter((p) => p.agentId === "antigravity"), own = c.prompts.filter((p) => p.agentId === "claude-code");
  expect(kai).toHaveLength(2);
  expect(kai[1]!.text).toContain("--- Noor ---\nA table.\n--- end of Noor ---");
  expect(kai[1]!.text).not.toContain("--- Kai ---");
  expect(kai[1]!.text).toContain("where do we store it?");
  expect(own).toHaveLength(1);
  expect(own[0]!.text).toMatch(/state="reported" stage="1">\nFiles\.[\s\S]*stage="2">\nKai second/);
  expect(c.chats.filter((x) => x.parentChatId)).toHaveLength(2);
  // The last answer of each is shown; the first one is folded.
  expect(screen.getByText("Kai second")).toBeTruthy();
  expect(screen.queryByText("Files.")).toBeNull();
}, 20_000);

it("the person decides: nothing goes on by itself, and the answers go with the person's words", async () => {
  const c = core((agentId) => (agentId === "claude-code" ? "Understood." : null));
  render(<AgentChatApp ctx={c.ctx()} />);
  await ready();
  await write("@Kai @Noor which one?");
  await waitFor(() => expect(c.prompts).toHaveLength(2), { timeout: 5000 });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "I decide" })); });
  const kai = c.prompts.find((p) => p.agentId === "antigravity")!;
  c.finish(kai.key, JSON.parse(c.runs.get(kai.key)!.entries.find((e) => e.text.includes("session/prompt"))!.text).id, "The first.");
  await waitFor(() => expect(screen.getByRole("button", { name: "Go on now" })).toBeTruthy(), { timeout: 5000 });
  // Noor is not waited for.
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Go on now" })); });
  await waitFor(() => expect(screen.getByText(/Your decision: write it/)).toBeTruthy());
  await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
  expect(c.prompts.filter((p) => p.agentId === "claude-code")).toHaveLength(0);
  await write("We take the first.");
  await waitFor(() => expect(screen.getByText("Understood.")).toBeTruthy(), { timeout: 5000 });
  const own = c.prompts.find((p) => p.agentId === "claude-code")!.text;
  expect(own).toMatch(/^We take the first\.\n\n<agent-reports>/);
  expect(own).toContain("The first.");
  expect(own).toContain("the person's decision");
  expect(screen.queryByText(/Your decision: write it/)).toBeNull();
}, 20_000);

it("reports that wait show by their words, and are not edited", () => {
  const row = (id: string, text: string) => ({ id, state: "queued" as const, message: { text, typed: text }, claimedAt: null, requestId: null, startSeq: null, createdAt: 1 });
  const report = [{ name: "Kai", chatId: "k", state: "reported" as const, text: "Done" }];
  const none = () => {};
  render(<QueueList view={{ rows: [row("1", reportMessage("", report)), row("2", reportMessage("@Kai build it", report)), row("3", "my own")], paused: "waiting" }} turn={false}
    onResume={none} onSendNow={none} onRemove={none} onMove={none} onEditing={none} onEdit={none} />);
  expect(screen.getAllByRole("listitem").map((el) => el.getAttribute("data-rp-label"))).toEqual(["Reports from Kai", "@Kai build it", "my own"]);
  expect(screen.getAllByRole("button", { name: "Edit" })).toHaveLength(1);
});

const plan = { id: "p1", name: "Build", when: "New work", steps: [{ name: "Make", agents: [{ agent: "kai", part: "Build it" }], readings: 0 }, { name: "Check", agents: [{ agent: "noor", part: "Find holes" }], readings: 0 }], runs: [] };
const block = (v: unknown) => `\n\`\`\`json\n${JSON.stringify(v)}\n\`\`\``;

it("a team: the leader picks a plan, its steps run in order, and the result goes to the chat and stays to be judged", async () => {
  const order: string[] = [];
  const c = core((agentId, text) => {
    if (agentId === "claude-code") return "Good, it is done.";
    if (text.includes("Choose how the team works")) { order.push("lead"); return `New work, so the usual plan.${block({ plan: "p1" })}`; }
    if (text.includes("judge every step")) { order.push("judge"); return `The export works.${block({ steps: ["useful", "too late"] })}`; }
    order.push(agentId === "antigravity" ? "kai" : "noor");
    return agentId === "antigravity" ? "Built the export." : "One hole.";
  });
  c.savedTeams.push({ id: "ft", name: "Feature team", leader: "noor", plans: [plan] });
  render(<AgentChatApp ctx={c.ctx()} />);
  await ready();
  await write("@Feature team add an export");
  await waitFor(() => expect(screen.getByText("Good, it is done.")).toBeTruthy(), { timeout: 15_000 });
  expect(order).toEqual(["lead", "kai", "noor", "judge"]);
  const step = c.prompts.filter((p) => p.agentId === "opencode")[1]!.text;
  expect(step).toContain("Your part: Find holes");
  expect(step).toContain("--- Kai ---\nBuilt the export.\n--- end of Kai ---");
  const own = c.prompts.filter((p) => p.agentId === "claude-code");
  expect(own).toHaveLength(1);
  expect(own[0]!.text).toMatch(/^@Feature team add an export\n\n<agent-reports>[\s\S]*The export works\.[\s\S]*One hole\./);
  expect(own[0]!.text).not.toContain("too late");
  expect(document.body.textContent).not.toContain("```");
  expect(c.judged.at(-1)).toMatchObject({ team: "a/ft", planId: "p1", steps: [{ leader: "useful", good: null }, { leader: "too late", good: null }] });
  await act(async () => { fireEvent.click(within(screen.getByRole("group", { name: "How was Check?" })).getByRole("button", { name: "Not good" })); });
  await waitFor(() => expect(c.judged.at(-1)!.steps[1]).toEqual({ leader: "too late", good: false }));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Put away" })); });
  await waitFor(() => expect(screen.queryByRole("group", { name: "How was Check?" })).toBeNull());
}, 30_000);

it("a plan the leader writes waits for Start and is kept only when the person keeps it, with two windows open", async () => {
  const made = { new: { name: "Move data", steps: [{ name: "Copy", agents: [{ agent: "kai", part: "Copy" }] }] } };
  const c = core((agentId, text) => (agentId === "claude-code" ? "ok" : text.includes("Choose how") ? `None fits.${block(made)}` : text.includes("judge every") ? `Moved.${block({ steps: ["good"] })}` : "Copied."));
  c.savedTeams.push({ id: "ft", name: "Feature team", leader: "noor", plans: [] });
  const one = render(<AgentChatApp ctx={c.ctx()} />).container, two = render(<AgentChatApp ctx={c.ctx()} />).container;
  await ready(one); await ready(two);
  await write("@Feature team move it", one);
  await waitFor(() => expect(within(one).getByRole("button", { name: "Start" })).toBeTruthy(), { timeout: 10_000 });
  await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
  expect(c.prompts.filter((p) => p.agentId === "antigravity")).toHaveLength(0);
  await act(async () => { fireEvent.click(within(one).getByRole("button", { name: "Start" })); });
  await waitFor(() => expect(within(one).getByRole("button", { name: "Keep this plan" })).toBeTruthy(), { timeout: 15_000 });
  await waitFor(() => expect(c.prompts.map((p) => p.agentId).sort()).toEqual(["antigravity", "claude-code", "opencode", "opencode"]), { timeout: 5000 });
  expect(c.savedTeams[0]!.plans).toHaveLength(0);
  expect(c.judged).toHaveLength(0);
  await act(async () => { fireEvent.click(within(one).getByRole("button", { name: "Keep this plan" })); });
  await waitFor(() => expect(c.savedTeams[0]!.plans).toMatchObject([{ name: "Move data" }]));
  expect(c.judged).toHaveLength(1);
}, 40_000);

it("a team without a leader, or called beside an agent, is not called, and says why", async () => {
  const c = core(() => "ok");
  c.savedTeams.push({ id: "ft", name: "Feature team", leader: null, plans: [] });
  render(<AgentChatApp ctx={c.ctx()} />);
  await ready();
  await write("@Feature team go");
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("has no leader yet"));
  await write("@Feature team and @Kai go");
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Call Feature team alone"));
  expect(c.prompts).toHaveLength(0);
});
