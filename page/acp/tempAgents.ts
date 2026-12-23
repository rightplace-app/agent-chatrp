/**
 * Temporary agents: the sub-agents a provider starts by itself, inside its own
 * process (docs/agent-teams-phase3-plan.md). Every provider marks them in its
 * own way; here each mark is read into one shape. What a provider does not
 * report stays null. Marks are recognised by what they are, not by which
 * provider sent them. Pure.
 */
type Json = Record<string, unknown>;

/** `started`: the provider said that it started the agent, and does not say when it ends. */
export type TempState = "working" | "started" | "done" | "failed" | "stopped";

export interface TempAgent {
  name: string;
  /** What it was asked to do. */
  task: string | null;
  /** The provider's kind of agent ("Explore", "research"). */
  type: string | null;
  model: string | null;
  state: TempState;
  report: string | null;
  tokens: number | null;
  /** The id its steps come with, when that is not the id of the call that started it. */
  session: string | null;
  /** It may go on after the chat's own turn has ended, and the chat's model then goes on by itself. */
  outlives: boolean;
  /** It works in the background: its provider says when it ends, or only that one of them has (`endedOne`). */
  background: boolean;
  /** The tool that started it; a provider may name it only in the first update of the call. */
  tool: string | null;
}

export const newAgent = (name: string, state: TempState = "working"): TempAgent =>
  ({ name, task: null, type: null, model: null, state, report: null, tokens: null, session: null, outlives: false, background: false, tool: null });

const object = (value: unknown): Json => (value && typeof value === "object" ? value as Json : {});
const words = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/** The names providers give the tool that starts an agent, with the fields of its input. */
const TOOLS: Record<string, { name: string; task: string; type: string; end: "call" | "never"; outlives?: true }> = {
  // Claude Code.
  Agent: { name: "description", task: "prompt", type: "subagent_type", end: "call" },
  // OpenCode: always in the background, also when told to wait.
  subagent: { name: "description", task: "prompt", type: "agent", end: "call", outlives: true },
  // Antigravity: "completed" says only that it was started.
  invoke_subagent: { name: "Role", task: "Prompt", type: "TypeName", end: "never" },
};

/** Claude Code's step with which an agent hands its report back. */
const HANDBACK = "SubagentHandback";
/** What Claude Code answers its own model about an agent; not a report. */
const LAUNCHED = /^\s*Async agent launched/;
const DELIVERED = /^\s*This agent's report was delivered/;

const claude = (update: Json): Json => object(object(update._meta).claudeCode);

function textOf(content: unknown): string | null {
  return words((Array.isArray(content) ? content : []).map((part) => object(object(part).content).text ?? "").join(""));
}

/**
 * The agent a tool call starts, as it is after `update`; null when the call
 * starts none. `known` is what earlier updates of the call said.
 */
export function agentOf(update: Json, known: TempAgent | undefined): TempAgent | null {
  const named = String(claude(update).toolName ?? update.name ?? known?.tool ?? "");
  const tool = Object.hasOwn(TOOLS, named) ? TOOLS[named] : undefined;
  if (!tool && !known) return null;
  const input = object(update.rawInput), response = object(claude(update).toolResponse), metadata = object(object(update.rawOutput).metadata);
  const next: TempAgent = { ...(known ?? newAgent("Agent")) };
  if (tool) {
    next.name = words(input[tool.name]) ?? next.name;
    next.task = words(input[tool.task]) ?? next.task;
    next.type = words(input[tool.type]) ?? next.type;
    next.model = words(response.resolvedModel) ?? next.model;
    next.outlives = tool.outlives === true;
    next.tool = named;
  }
  next.session = words(metadata.sessionID) ?? next.session;
  if (typeof response.totalTokens === "number") next.tokens = response.totalTokens;
  next.report = words(object(response.handbackReport).text) ?? next.report;
  if (update.status === "failed") return { ...next, state: "failed", report: next.report ?? textOf(update.content) };
  if (response.isAsync === true) next.background = true;
  if (update.status !== "completed" || next.state === "done") return next;
  const said = textOf(update.content);
  if (tool?.end === "never" || metadata.status === "running") return { ...next, state: "started" };
  // Its hand-back says when it ended. A conversation that is opened again has only this line left.
  if (next.background || (said && LAUNCHED.test(said))) return next.background ? next : { ...next, state: "started" };
  return { ...next, state: "done", report: next.report ?? (said && !DELIVERED.test(said) ? said : null) };
}

/** The id of the agent that an update is a step of: that of the call that started it, or of its own session. */
export function ownerOf(update: Json): { id: string; name: string | null } | null {
  const parent = words(claude(update).parentToolUseId);
  if (parent) return { id: parent, name: null };
  const child = object(object(update._meta)["opencode/child-session"]);
  const id = words(child.id);
  return id ? { id, name: words(child.title) } : null;
}

/** What a hand-back step says of the agent it belongs to; null for any other step. */
export function handbackOf(update: Json): { report: string | null; ended: boolean } | null {
  if (claude(update).toolName !== HANDBACK) return null;
  return { report: words(object(update.rawInput).message), ended: update.status === "completed" };
}

/**
 * Whether Claude Code says that work in the background has ended. It does not
 * say whose. (Agents hand their reports back in its auto mode only.)
 */
export const endedOne = (update: Json): boolean => object(object(update._meta)["_claude/origin"]).kind === "task-notification";

/** An agent as ACP's own `subagent_update` announces it, and changes it later. */
export function announced(update: Json, known: TempAgent | undefined): TempAgent {
  const next: TempAgent = { ...(known ?? { ...newAgent("Agent", "started"), session: words(update.sessionId) }) };
  if (update.title !== undefined) next.name = words(update.title) ?? "Agent";
  if (update.description !== undefined) next.task = words(update.description);
  return update.state === undefined ? next : { ...next, state: stateOf(object(update.state)) };
}

/** ACP's state of a session. `unknown`, or none, says nothing of whether it works. */
export function stateOf(state: Json): TempState {
  if (state.state === "running" || state.state === "requires_action") return "working";
  if (state.state !== "idle") return "started";
  if (state.stopReason === "cancelled") return "stopped";
  return state.stopReason === "error" || state.stopReason === "refusal" ? "failed" : "done";
}
