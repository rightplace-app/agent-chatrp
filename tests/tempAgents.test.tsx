// @vitest-environment jsdom
/** A provider's own sub-agents. The updates have the shapes measured on 2026-12-22 (docs/agent-teams-phase3-plan.md). */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { agentsNow, agentsOf, agentWorks, applyUpdate, addUserText, emptyTranscript, interruptTools, keepAgents, type Transcript } from "../page/acp/transcript.js";
import { AgentStrip, TempContext, tempFacts, tempStatus } from "../page/AgentCallCards.js";
import { TempAgentView } from "../page/TempAgentView.js";
import { Thread } from "../page/Thread.js";
import { callOutcome, requestText } from "../page/acp/calls.js";

afterEach(cleanup);
type Json = Record<string, unknown>;
const run = (updates: Json[], from: Transcript = addUserText(emptyTranscript(), "go")) => updates.reduce((t: Transcript, u) => applyUpdate(t, u), from);
const said = (text: string) => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const content = (text: string) => [{ type: "content", content: { type: "text", text } }];

const cc = (id: string, toolName: string, more: Json = {}, meta: Json = {}, kind = "tool_call_update") => ({ sessionUpdate: kind, toolCallId: id, _meta: { claudeCode: { toolName, ...meta } }, ...more });
const claudeStart = (id: string, name: string) => [
  cc(id, "Agent", { name: "Agent", rawInput: {}, status: "pending", title: "Task", kind: "think", content: [] }, {}, "tool_call"),
  cc(id, "Agent", { rawInput: { description: name }, title: name }),
  cc(id, "Agent", { rawInput: { description: name, prompt: `Read ${name}`, subagent_type: "Explore", model: "haiku" }, content: content(`Read ${name}`) }),
];
const claudeStep = (id: string, owner: string) => cc(id, "Read", { title: `Read ${id}`, kind: "read", status: "pending", content: [] }, { parentToolUseId: owner }, "tool_call");
const claudeStepDone = (id: string, owner: string) => cc(id, "Read", { status: "completed", content: content("x") }, { parentToolUseId: owner });
const handback = (id: string, owner: string, message: string) => [
  cc(id, "SubagentHandback", { title: "SubagentHandback", kind: "other", status: "pending", rawInput: { message }, content: [] }, { parentToolUseId: owner }, "tool_call"),
  cc(id, "SubagentHandback", { status: "completed", content: content('{"success":true}') }, { parentToolUseId: owner }),
];
const background = (id: string) => [
  cc(id, "Agent", {}, { toolResponse: { isAsync: true, status: "async_launched", resolvedModel: "claude-haiku-5-5" } }),
  cc(id, "Agent", { status: "completed", content: content("Async agent launched successfully. (internal)\nagentId: a1") }),
];
const ocStart = (id: string, name: string, session: string) => [
  { sessionUpdate: "tool_call", toolCallId: id, name: "subagent", title: "subagent", kind: "think", status: "pending", rawInput: {} },
  { sessionUpdate: "tool_call_update", toolCallId: id, status: "in_progress", title: "subagent", rawInput: { agent: "general", description: name, prompt: "Read it" } },
  { sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", content: content("The subagent is working in the background"), rawOutput: { metadata: { sessionID: session, status: "running" } } },
];
const ocStep = (id: string, session: string, name: string, status: string) => ({ sessionUpdate: status === "pending" ? "tool_call" : "tool_call_update", toolCallId: `${session}:${id}`, title: `${name}: read`, kind: "read", status, _meta: { "opencode/child-session": { id: session, parentID: "p", depth: 1, title: name } } });
const states = (t: Transcript) => agentsOf(t).map((a) => [a.agent.name, tempStatus(t, a).text]);

it("Claude Code: an agent in the foreground has its steps, model, tokens and report", () => {
  const t = run([
    ...claudeStart("A", "Reader A"), claudeStep("r1", "A"), claudeStepDone("r1", "A"), ...handback("h", "A", "alpha"),
    cc("A", "Agent", {}, { toolResponse: { status: "completed", handbackReport: { text: "alpha" }, resolvedModel: "claude-haiku-5-5", totalTokens: 42272 } }),
    cc("A", "Agent", { status: "completed", content: content("This agent's report was delivered to you as a message") }), said("It says alpha."),
  ]);
  expect(t.items.map((i) => i.kind)).toEqual(["user", "tool", "agent"]);
  const [a] = agentsOf(t);
  expect(a!.agent).toMatchObject({ name: "Reader A", task: "Read Reader A", type: "Explore", model: "claude-haiku-5-5", tokens: 42272, report: "alpha", state: "done" });
  expect(tempFacts(t, a!)).toBe("Explore · claude-haiku-5-5 · 1 step · 42k tokens");
});

/** What Claude Code says in its Manual mode when work in the background has ended, after its answer to it. */
const ended = { sessionUpdate: "usage_update", used: 1, size: 2, _meta: { "_claude/origin": { kind: "task-notification", producer: "session-task", runId: "r" } } };

it("Claude Code in Manual mode says that one in the background has ended, not which", () => {
  let t = run([...claudeStart("A", "Reader A"), ...claudeStart("B", "Reader B"), ...background("A"), ...background("B"), claudeStep("r1", "A"), claudeStepDone("r1", "A"), claudeStep("r2", "B")]);
  t = run([ended], t);
  expect(states(t)).toEqual([["Reader A", "Done"], ["Reader B", "Working"]]);
  // B was only thinking when A's end was told, and goes on.
  t = run([claudeStepDone("r2", "B"), ended, claudeStep("r3", "B"), claudeStepDone("r3", "B")], t);
  expect(states(t)).toEqual([["Reader A", "Done"], ["Reader B", "Working"]]);
  expect(states(run([ended], t))).toEqual([["Reader A", "Done"], ["Reader B", "Done"]]);
  // Where agents hand back, that alone says it.
  t = run([...claudeStart("A", "Reader A"), ...claudeStart("B", "Reader B"), ...background("A"), ...background("B"), ...handback("h", "A", "alpha"), ended]);
  expect(states(t)).toEqual([["Reader A", "Done"], ["Reader B", "Working"]]);
});

it("Claude Code: in the background it works on after its call is 'completed', until it hands back", () => {
  let t = run([...claudeStart("A", "Reader A"), ...claudeStart("B", "Reader B"), ...background("A"), ...background("B"), said("I started "), claudeStep("r1", "A"), said("two.")]);
  expect(states(t)).toEqual([["Reader A", "Working"], ["Reader B", "Working"]]);
  // A step of an agent does not cut the answer in two, and its internal answer is not a report.
  expect(t.items.filter((i) => i.kind === "agent")).toMatchObject([{ text: "I started two." }]);
  expect(agentsOf(t).every((a) => a.agent.report === null)).toBe(true);
  t = run([claudeStepDone("r1", "A"), ...handback("h", "A", "alpha")], t);
  expect(states(t)).toEqual([["Reader A", "Done"], ["Reader B", "Working"]]);
  // The chat is stopped, or its program ends.
  expect(states(interruptTools(t))).toEqual([["Reader A", "Done"], ["Reader B", "Stopped"]]);
});

it("a conversation told again keeps what its agents did; one the page never saw says only that they were started", () => {
  const before = run([...claudeStart("A", "Reader A"), ...background("A"), claudeStep("r1", "A"), claudeStepDone("r1", "A"), ...handback("h", "A", "alpha")]);
  const again = run([
    cc("A", "Agent", { name: "Agent", rawInput: { description: "Reader A", prompt: "Read" }, status: "pending", title: "Reader A", kind: "think" }, {}, "tool_call"),
    cc("A", "Agent", { status: "completed", content: content("Async agent launched successfully. (internal)") }),
  ]);
  expect(states(again)).toEqual([["Reader A", "Started"]]);
  expect(agentsOf(again)[0]!.agent.report).toBeNull();
  const kept = keepAgents(again, before);
  expect(states(kept)).toEqual([["Reader A", "Done"]]);
  expect(kept.steps.A).toHaveLength(1);
});

it("an agent of an agent stands under it, and any call with steps of its own counts as one", () => {
  const nested = { ...claudeStart("N", "Inner")[0]!, _meta: { claudeCode: { toolName: "Agent", parentToolUseId: "A" } } };
  const t = run([...claudeStart("A", "Outer"), nested, claudeStep("r1", "N"), cc("S", "Skill", { title: "Skill review", status: "in_progress" }, {}, "tool_call"), claudeStep("r2", "S")]);
  expect(t.items.map((i) => i.kind)).toEqual(["user", "tool", "tool"]);
  expect(agentsOf(t).map((a) => a.toolCallId)).toEqual(["A", "N", "S"]);
  expect(t.steps.N).toHaveLength(1);
  expect(agentsOf(t)[2]!.agent.name).toBe("Skill review");
});

it("OpenCode: 'completed' is only 'started'; a running step shows it works, and steps that come first are joined", () => {
  let t = run([...ocStart("c1", "Reader A", "ses1"), ocStep("s1", "ses1", "Reader A", "pending")]);
  expect(states(t)).toEqual([["Reader A", "Working"]]);
  t = run([ocStep("s1", "ses1", "Reader A", "completed"), said("alpha")], t);
  expect(states(t)).toEqual([["Reader A", "Started"]]);
  expect(agentsOf(t)[0]!.agent.report).toBeNull();
  const early = run([...ocStart("c1", "Reader A", "ses1").slice(0, 2), ocStep("s1", "ses1", "Reader A", "pending"), ocStart("c1", "Reader A", "ses1")[2]!]);
  expect(agentsOf(early)).toHaveLength(1);
  expect(early.steps).toMatchObject({ c1: [{ title: "Reader A: read" }] });
  expect(early.steps.ses1).toBeUndefined();
});

it("Antigravity: a name and a task, and no more", () => {
  const input = { Role: "Echo", Prompt: "Answer PONG", TypeName: "research" };
  const t = run([
    { sessionUpdate: "tool_call", toolCallId: "i", name: "invoke_subagent", title: "Run invoke_subagent", kind: "other", status: "in_progress", rawInput: input },
    { sessionUpdate: "tool_call_update", toolCallId: "i", name: "invoke_subagent", status: "completed", rawInput: input },
  ]);
  expect(agentsOf(t)[0]!.agent).toMatchObject({ name: "Echo", task: "Answer PONG", type: "research", state: "started", model: null, tokens: null, report: null });
});

it("ACP's own announcement: the child's updates are its steps, by its session", () => {
  let t = applyUpdate(addUserText(emptyTranscript(), "go"), { sessionUpdate: "subagent_update", sessionId: "child", title: "Investigator", description: "Finds out", state: { state: "running" } });
  t = applyUpdate(t, { sessionUpdate: "tool_call", toolCallId: "call_1", title: "Run tests", status: "pending", kind: "execute" }, 1, "child");
  t = applyUpdate(t, said("They fail."), 2, "child");
  expect(t.items.map((i) => i.kind)).toEqual(["user", "tool"]);
  expect(t.steps.child!.map((i) => i.kind)).toEqual(["tool", "agent"]);
  t = applyUpdate(t, { sessionUpdate: "subagent_update", sessionId: "child", state: { state: "idle", stopReason: "end_turn" } });
  t = applyUpdate(t, { sessionUpdate: "tool_call_update", toolCallId: "call_1", status: "completed" }, 3, "child");
  expect(states(t)).toEqual([["Investigator", "Done"]]);
  // A session nobody announced is not taken for a sub-agent.
  expect(applyUpdate(t, said("x"), 4, "other").items).toHaveLength(3);
});

it("a called agent whose own agents outlive its turn has not reported yet", () => {
  const items = run([said("I started one.")], addUserText(emptyTranscript(), requestText("c", "chat", "go"))).items;
  const facts = { items, phase: "ready" as const, known: true, lastTurn: "end_turn", queued: false, error: null, age: 0 };
  expect(callOutcome("c", { ...facts, goingOn: true })).toBeNull();
  expect(callOutcome("c", facts)).toEqual({ state: "reported", report: "I started one." });
});

it("shows as a card in the chat and in the list, and opens read only", () => {
  const t = run([...claudeStart("A", "Reader A"), ...background("A"), claudeStep("r1", "A"), claudeStepDone("r1", "A"), ...handback("h", "A", "alpha"), ...claudeStart("B", "Reader B"), said("Done.")]);
  const open = vi.fn(), none = () => {};
  const agent = { id: "claude-code", name: "Claude Code" } as never;
  const page = render(<TempContext.Provider value={{ transcript: t, open }}><Thread items={t.items} agent={agent} live={false} followKey="" openLink={none} /></TempContext.Provider>);
  expect(screen.getAllByText("Temporary")).toHaveLength(2);
  expect(document.body.textContent).not.toContain("SubagentHandback");
  fireEvent.click(screen.getByTitle("See what Reader A did"));
  expect(open).toHaveBeenCalledWith("A");
  page.unmount();
  const strip = render(<AgentStrip agents={[]} temporary={agentsNow(t)} transcript={t} use={null} turn onOpenTemporary={open} onAnswer={none} onStop={none} onMore={none} />);
  fireEvent.click(screen.getByText("2 agents, 1 working"));
  fireEvent.click(screen.getByText("Reader B"));
  expect(open).toHaveBeenLastCalledWith("B");
  strip.unmount();
  const back = vi.fn();
  render(<TempAgentView item={agentsOf(t)[0]!} transcript={t} openLink={none} onBack={back} />);
  expect(screen.getByText("Read r1")).toBeTruthy();
  expect(screen.getByText("alpha")).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.keyDown(screen.getByRole("region"), { key: "Escape" });
  expect(back).toHaveBeenCalled();
});

it("what a model says after its agents have ended is a message of its own", () => {
  const part = (text: string, messageId: string) => ({ ...said(text), messageId });
  const t = run([part("I started", "m1"), part(" one.", "m1"), part("\n\nalpha", "m2")]);
  expect(t.items.slice(1)).toMatchObject([{ text: "I started one." }, { text: "alpha" }]);
});

it("the list has the agents of the last message, and earlier ones that still work", () => {
  let t = run([...claudeStart("A", "Old"), cc("A", "Agent", { status: "completed", content: content("ok") }), ...claudeStart("B", "Slow"), ...background("B")]);
  t = run(claudeStart("C", "New"), addUserText(t, "next"));
  expect(agentsNow(t).map((a) => a.agent.name)).toEqual(["Slow", "New"]);
  expect(agentsOf(t)[0]!.agent.report).toBe("ok");
  expect(agentWorks(t, agentsOf(t)[1]!)).toBe(true);
});
