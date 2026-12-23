/**
 * Folds ACP `session/update` notifications into chat items. Pure: the view
 * reads items, never agent names (design §1.3: the UI reads capabilities).
 */
import { agentOf, announced, endedOne, handbackOf, newAgent, ownerOf, stateOf, type TempAgent } from "./tempAgents.js";

/**
 * A file or image the person sent with a prompt, as the thread draws it.
 * `dataUrl` (images only) is the thumbnail source, `data:<mime>;base64,...`.
 */
export interface Attachment { id: string; name: string; mimeType: string; size: number; kind: "image" | "file"; dataUrl?: string }

export interface DiffItem { path: string; oldText: string | null; newText: string }

/** An image the agent or a tool returned (an ACP image block): base64 `data` (no data: prefix) and/or a `uri`. */
export interface ImageRef { mimeType: string; data?: string; uri?: string }

export type ChatItem =
  /** `at`: when it was sent, or its last part came (ms); absent for a conversation the provider replayed. */
  | { id: string; kind: "user"; text: string; attachments?: Attachment[]; at?: number; messageId?: string }
  | { id: string; kind: "agent"; text: string; at?: number; messageId?: string }
  | { id: string; kind: "image"; images: ImageRef[] }
  | { id: string; kind: "thought"; text: string }
  | { id: string; kind: "tool"; toolCallId: string; title: string; toolKind: string; status: string; text: string; diffs: DiffItem[]; locations: string[]; images?: ImageRef[]; agent?: TempAgent }
  | { id: string; kind: "plan"; entries: { content: string; status: string; priority?: string }[] }
  | { id: string; kind: "notice"; text: string; tone: "info" | "error" };

/** The last time the provider made the conversation smaller, with its own numbers when it gives them. */
export interface Compaction { at: number; before?: number; after?: number }

export interface Usage { used: number; size: number; cost?: { amount: number; currency: string } }

/**
 * A place in the conversation the provider can go back to (ACP `cursor_update`):
 * `after` an answer or `before` a prompt, by the id of the shown item.
 */
export interface Cursor { id: string; fork: boolean; rewind: boolean; after?: string; before?: string }

export interface Transcript {
  items: ChatItem[];
  usage: Usage | null;
  compacted?: Compaction;
  /** The provider's slash commands; `hint` describes the input a command takes, if any. */
  commands: { name: string; description: string; hint?: string | null }[];
  currentModeId: string | null;
  configOptions: unknown[] | null;
  /** The provider's models through ACP's session model API (`models` of session/new), for providers that send no model config option. */
  models: SessionModels | null;
  title: string | null;
  cursors: Cursor[];
  /** What the provider's own sub-agents did, apart from the conversation, by the `toolCallId` of the agent's item. */
  steps: Record<string, ChatItem[]>;
}

export type ToolItem = Extract<ChatItem, { kind: "tool" }>;
/** A sub-agent of the provider's, as an item. */
export type AgentItem = ToolItem & { agent: TempAgent };

export interface SessionModels { availableModels: { modelId: string; name: string; description?: string | null }[]; currentModelId: string | null }

export const emptyTranscript = (): Transcript => ({ items: [], usage: null, commands: [], currentModeId: null, configOptions: null, models: null, title: null, cursors: [], steps: {} });

let counter = 0;
const nextId = (prefix: string) => `${prefix}-${++counter}`;

type Json = Record<string, unknown>;

/** The image of an ACP image block, or null. */
export function imageOf(content: unknown): ImageRef | null {
  const block = content as Json | undefined;
  if (!block || block.type !== "image") return null;
  const data = typeof block.data === "string" && block.data ? block.data : undefined;
  const uri = typeof block.uri === "string" && block.uri ? block.uri : undefined;
  if (!data && !uri) return null;
  return { mimeType: typeof block.mimeType === "string" ? block.mimeType : "image/png", ...(data ? { data } : {}), ...(uri ? { uri } : {}) };
}

function textOf(content: unknown): string {
  const block = content as Json | undefined;
  if (!block) return "";
  if (block.type === "text" && typeof block.text === "string") return block.text;
  if (block.type === "image") return "";
  if (block.type === "resource_link" && typeof block.uri === "string") return `[${String(block.name ?? block.uri)}]`;
  return block.type ? `[${String(block.type)}]` : "";
}

/** An attachment from a replayed prompt block (`image`, `resource`, `resource_link`), or null for text. */
function attachmentOf(content: unknown): Attachment | null {
  const block = content as Json | undefined;
  if (!block) return null;
  if (block.type === "image" && typeof block.data === "string") {
    const mimeType = String(block.mimeType ?? "image/png");
    const name = typeof block.uri === "string" ? nameOfUri(block.uri) : "image";
    return { id: nextId("att"), name, mimeType, size: Math.floor((block.data.length * 3) / 4), kind: "image", dataUrl: `data:${mimeType};base64,${block.data}` };
  }
  if (block.type === "resource_link" && typeof block.uri === "string") {
    return { id: nextId("att"), name: String(block.name ?? nameOfUri(block.uri)), mimeType: String(block.mimeType ?? ""), size: Number(block.size ?? 0), kind: "file" };
  }
  if (block.type === "resource") {
    const resource = (block.resource ?? {}) as Json;
    const uri = String(resource.uri ?? "");
    const size = typeof resource.text === "string" ? resource.text.length : typeof resource.blob === "string" ? Math.floor((resource.blob.length * 3) / 4) : 0;
    return { id: nextId("att"), name: nameOfUri(uri), mimeType: String(resource.mimeType ?? ""), size, kind: "file" };
  }
  return null;
}

function nameOfUri(uri: string): string {
  const last = uri.replace(/\/+$/, "").split("/").pop() ?? uri;
  try { return decodeURIComponent(last) || uri; } catch { return last || uri; }
}

/** A replayed user block: text joins the prompt; a file or image joins its attachments. */
/** `messageId` is the provider's: parts of one message carry the same one, so another one starts a new message. */
function appendUserChunk(items: ChatItem[], content: unknown, messageId: string | undefined): ChatItem[] {
  const last = items[items.length - 1];
  const other = messageId !== undefined && last?.kind === "user" && last.messageId !== undefined && last.messageId !== messageId;
  const next = other ? [...items, ...appendUser([], content)] : appendUser(items, content);
  const end = next[next.length - 1];
  return messageId !== undefined && end?.kind === "user" && end.messageId !== messageId ? [...next.slice(0, -1), { ...end, messageId }] : next;
}

function appendUser(items: ChatItem[], content: unknown): ChatItem[] {
  const attachment = attachmentOf(content);
  if (!attachment) return appendText(items, "user", textOf(content));
  const last = items[items.length - 1];
  if (last && last.kind === "user") return [...items.slice(0, -1), { ...last, attachments: [...(last.attachments ?? []), attachment] }];
  return [...items, { id: nextId("user"), kind: "user", text: "", attachments: [attachment] }];
}

/** An image the agent sends joins the image item just before it, else starts one. */
function appendImage(items: ChatItem[], image: ImageRef): ChatItem[] {
  const last = items[items.length - 1];
  if (last && last.kind === "image") return [...items.slice(0, -1), { ...last, images: [...last.images, image] }];
  return [...items, { id: nextId("image"), kind: "image", images: [image] }];
}

function appendText(items: ChatItem[], kind: "user" | "agent" | "thought", text: string): ChatItem[] {
  if (!text) return items;
  const last = items[items.length - 1];
  if (last && last.kind === kind) return [...items.slice(0, -1), { ...last, text: last.text + text }];
  return [...items, { id: nextId(kind), kind, text }];
}

function toolContent(content: unknown): { text: string; diffs: DiffItem[]; images: ImageRef[] } {
  let text = "";
  const diffs: DiffItem[] = [];
  const images: ImageRef[] = [];
  for (const part of (Array.isArray(content) ? content : []) as Json[]) {
    if (part.type === "diff") {
      diffs.push({ path: String(part.path ?? ""), oldText: (part.oldText as string | null | undefined) ?? null, newText: String(part.newText ?? "") });
    } else if (part.type === "content") {
      const image = imageOf(part.content);
      if (image) images.push(image);
      else text += textOf(part.content);
    } else if (part.type === "terminal") {
      text += "[terminal]";
    }
  }
  return { text, diffs, images };
}

function locationsOf(value: unknown): string[] {
  return (Array.isArray(value) ? value : []).map((loc: Json) => (loc.line ? `${loc.path}:${loc.line}` : String(loc.path ?? ""))).filter(Boolean);
}

function upsertTool(items: ChatItem[], update: Json, create: boolean): ChatItem[] {
  const next = upsertCall(items, update, create);
  if (next === items) return items;
  const at = next.findIndex((item) => item.kind === "tool" && item.toolCallId === String(update.toolCallId ?? ""));
  const item = next[at] as ToolItem | undefined;
  const agent = item && agentOf(update, item.agent);
  return agent ? [...next.slice(0, at), { ...item, agent }, ...next.slice(at + 1)] : next;
}

function upsertCall(items: ChatItem[], update: Json, create: boolean): ChatItem[] {
  const toolCallId = String(update.toolCallId ?? "");
  const index = items.findIndex((item) => item.kind === "tool" && item.toolCallId === toolCallId);
  const content = update.content !== undefined ? toolContent(update.content) : null;
  if (index === -1) {
    if (!create && !update.title) return items;
    return [...items, {
      id: nextId("tool"), kind: "tool", toolCallId,
      title: String(update.title ?? update.name ?? "Tool"), toolKind: String(update.kind ?? "other"),
      status: String(update.status ?? "pending"), text: content?.text ?? "", diffs: content?.diffs ?? [],
      locations: locationsOf(update.locations), ...(content?.images.length ? { images: content.images } : {}),
    }];
  }
  const current = items[index] as Extract<ChatItem, { kind: "tool" }>;
  const next: ChatItem = {
    ...current,
    title: update.title !== undefined ? String(update.title) : current.title,
    toolKind: update.kind !== undefined ? String(update.kind) : current.toolKind,
    status: update.status !== undefined ? String(update.status) : current.status,
    text: content ? content.text : current.text,
    diffs: content ? content.diffs : current.diffs,
    images: content ? (content.images.length ? content.images : undefined) : current.images,
    locations: update.locations !== undefined ? locationsOf(update.locations) : current.locations,
  };
  return [...items.slice(0, index), next, ...items.slice(index + 1)];
}

/** Whether a tool call has not ended. */
export const toolOpen = (item: ChatItem): boolean => item.kind === "tool" && (item.status === "pending" || item.status === "in_progress");

/**
 * Marks the tool calls that never ended as interrupted: the process or the
 * turn that ran them is gone. Not an ACP status; a later update of the call
 * still replaces it.
 */
export function interruptTools(state: Transcript): Transcript {
  const open = (item: ChatItem) => toolOpen(item) || (isAgent(item) && item.agent.state === "working");
  const stop = (items: ChatItem[]) => (items.some(open) ? items.map((item): ChatItem => {
    if (!open(item)) return item;
    const tool = item as ToolItem;
    return { ...tool, ...(toolOpen(tool) ? { status: "interrupted" } : {}), ...(tool.agent?.state === "working" ? { agent: { ...tool.agent, state: "stopped" as const } } : {}) };
  }) : items);
  const steps = Object.values(state.steps).some((items) => items.some(open)) ? Object.fromEntries(Object.entries(state.steps).map(([id, items]) => [id, stop(items)])) : state.steps;
  const items = stop(state.items);
  return items === state.items && steps === state.steps ? state : { ...state, items, steps };
}

export const isAgent = (item: ChatItem): item is AgentItem => item.kind === "tool" && item.agent !== undefined;

/** Every sub-agent of the conversation with those they started, in the order they came. */
export function agentsOf(state: Pick<Transcript, "items" | "steps">, items: readonly ChatItem[] = state.items): AgentItem[] {
  return items.filter(isAgent).flatMap((item) => [item, ...agentsOf(state, state.steps[item.toolCallId] ?? [])]);
}

const stepRuns = (state: Pick<Transcript, "steps">, item: AgentItem): boolean =>
  (state.steps[item.toolCallId] ?? []).some((step) => toolOpen(step) || (isAgent(step) && agentWorks(state, step)));

/** Whether the agent works, as far as its provider says: it says so, or one of its steps runs. */
export function agentWorks(state: Pick<Transcript, "steps">, item: AgentItem): boolean {
  return item.agent.state === "working" || stepRuns(state, item);
}

/**
 * One agent in the background has ended, and the provider does not say which:
 * those without a running step count as done. One that was only thinking works
 * again with its next step (applyStep). Agents that hand their reports back
 * say it themselves.
 */
function oneEnded(state: Transcript): Transcript {
  const all = agentsNow(state).filter((item) => item.agent.background);
  if (all.some((item) => item.agent.report)) return state;
  return all.filter((item) => item.agent.state === "working" && !stepRuns(state, item))
    .reduce((next, item) => change(next, item.toolCallId, (tool) => ({ ...tool, agent: { ...tool.agent!, state: "done" } })), state);
}

/** The agents to show now: those of the last message, and earlier ones that still work. */
export function agentsNow(state: Pick<Transcript, "items" | "steps">): AgentItem[] {
  const last = state.items.map((item) => item.kind).lastIndexOf("user");
  return [...agentsOf(state, state.items.slice(0, last + 1)).filter((item) => agentWorks(state, item)), ...agentsOf(state, state.items.slice(last + 1))];
}

/** Changes one item, wherever it stands. */
function change(state: Transcript, toolCallId: string, fn: (item: ToolItem) => ToolItem): Transcript {
  const has = (items: ChatItem[]) => items.some((item) => item.kind === "tool" && item.toolCallId === toolCallId);
  const map = (items: ChatItem[]) => items.map((item) => (item.kind === "tool" && item.toolCallId === toolCallId ? fn(item) : item));
  if (has(state.items)) return { ...state, items: map(state.items) };
  const owner = Object.keys(state.steps).find((id) => has(state.steps[id]!));
  return owner === undefined ? state : { ...state, steps: { ...state.steps, [owner]: map(state.steps[owner]!) } };
}

const agentItem = (toolCallId: string, agent: TempAgent): AgentItem =>
  ({ id: nextId("tool"), kind: "tool", toolCallId, title: agent.name, toolKind: "think", status: "completed", text: "", diffs: [], locations: [], agent });

/** The item of the agent that steps with this id belong to; made when the provider tells of the steps first. */
function owning(state: Transcript, id: string, name: string | null): { state: Transcript; owner: string } {
  const known = agentsOf(state).find((item) => item.toolCallId === id || item.agent.session === id);
  if (known) return { state, owner: known.toolCallId };
  const all = [state.items, ...Object.values(state.steps)];
  // A call that starts no agent by its name, and has steps of its own.
  const call = all.flat().find((item): item is ToolItem => item.kind === "tool" && item.toolCallId === id);
  if (call) return { state: change(state, id, (item) => ({ ...item, agent: newAgent(item.title, toolOpen(item) ? "working" : "started") })), owner: id };
  return { state: { ...state, items: [...state.items, agentItem(id, { ...newAgent(name ?? "Agent", "started"), session: id })] }, owner: id };
}

/** The call that started an agent named its session after the first steps came: they are one. */
function joined(state: Transcript): Transcript {
  const alone = state.items.find((item): item is AgentItem => isAgent(item) && item.agent.session === item.toolCallId);
  const call = alone && agentsOf(state).find((item) => item !== alone && item.agent.session === alone.toolCallId);
  if (!alone || !call) return state;
  const { [alone.toolCallId]: steps = [], ...rest } = state.steps;
  return { ...state, items: state.items.filter((item) => item !== alone), steps: { ...rest, [call.toolCallId]: [...steps, ...(rest[call.toolCallId] ?? [])] } };
}

/** An update of a sub-agent's own work. */
function applyStep(state: Transcript, id: string, name: string | null, update: Json, at?: number): Transcript {
  const { state: known, owner } = owning(state, id, name);
  const back = handbackOf(update);
  if (back) {
    return change(known, owner, (item) => ({ ...item, agent: { ...item.agent!, report: back.report ?? item.agent!.report, state: back.ended ? "done" : item.agent!.state } }));
  }
  if (update.sessionUpdate === "state_update") return change(known, owner, (item) => ({ ...item, agent: { ...item.agent!, state: stateOf(update) } }));
  const steps = applyItems(known.steps[owner] ?? [], update, at);
  if (!steps) return known;
  const next = { ...known, steps: { ...known.steps, [owner]: steps } };
  // Counted as done while it was thinking (oneEnded).
  if (update.sessionUpdate !== "tool_call") return next;
  return change(next, owner, (item) => (item.agent!.background && item.agent!.state === "done" && !item.agent!.report ? { ...item, agent: { ...item.agent!, state: "working" } } : item));
}

/**
 * `next`, a conversation the provider told again, with what `previous` knew of
 * its sub-agents: a provider tells their calls again, not what they did.
 */
export function keepAgents(next: Transcript, previous: Transcript): Transcript {
  const known = new Map(previous.items.filter(isAgent).map((item) => [item.toolCallId, item]));
  if (!known.size) return next;
  const steps = { ...next.steps };
  const items = next.items.map((item) => {
    const old = item.kind === "tool" ? known.get(item.toolCallId) : undefined;
    if (!old || steps[old.toolCallId]) return item;
    const copy = (id: string) => { const own = previous.steps[id]; if (own) { steps[id] = own; own.filter(isAgent).forEach((step) => copy(step.toolCallId)); } };
    copy(old.toolCallId);
    return { ...item, agent: old.agent } as ChatItem;
  });
  return { ...next, items, steps };
}

/** Gives the last item its time, when it is agent text. */
function timed(items: ChatItem[], at: number | undefined): ChatItem[] {
  const last = items[items.length - 1];
  return at && last?.kind === "agent" ? [...items.slice(0, -1), { ...last, at }] : items;
}

/** Gives the last item the provider's id of the answer it ends with. */
function named(items: ChatItem[], messageId: unknown): ChatItem[] {
  const last = items[items.length - 1];
  return typeof messageId === "string" && last?.kind === "agent" && last.messageId !== messageId ? [...items.slice(0, -1), { ...last, messageId }] : items;
}

/** The cursors after a `cursor_update`: null capabilities take one away; one whose place is not shown is left out. */
function withCursor(state: Transcript, update: Json): Cursor[] {
  const id = String(update.cursorId ?? "");
  const others = state.cursors.filter((cursor) => cursor.id !== id);
  const can = update.capabilities as { fork?: unknown; rewind?: unknown } | null | undefined;
  if (!id || !can) return others;
  const known = state.cursors.find((cursor) => cursor.id === id);
  const anchor = update.anchor as { type?: unknown; messageId?: unknown; position?: unknown } | null | undefined;
  let place: { after?: string; before?: string } | null = known ? { after: known.after, before: known.before } : null;
  if (anchor?.type === "agent_message" && anchor.position === "after") {
    const item = state.items.filter((i) => i.kind === "agent" && i.messageId === anchor.messageId).pop();
    place = item ? { after: item.id } : null;
  } else if (anchor?.type === "user_message" && anchor.position === "before") {
    // A prompt sent here is not said back with the provider's id: the cursor for it comes while it is the last one.
    const last = state.items.filter((i) => i.kind === "user").pop();
    const item = state.items.find((i) => i.kind === "user" && i.messageId === anchor.messageId) ?? (last?.kind === "user" && last.messageId === undefined ? last : undefined);
    place = item ? { before: item.id } : null;
  }
  return place ? [...others, { id, fork: !!can.fork, rewind: !!can.rewind, ...place }] : others;
}

/** The index of the first item that a cursor leaves behind it: the prompt after its place. -1 when it is not shown. */
export function cursorEnd(items: readonly ChatItem[], cursor: Cursor): number {
  if (cursor.before !== undefined) return items.findIndex((item) => item.id === cursor.before);
  const at = items.findIndex((item) => item.id === cursor.after);
  if (at < 0) return -1;
  const next = items.findIndex((item, i) => i > at && item.kind === "user");
  return next < 0 ? items.length : next;
}

/** The provider dropped what came after the cursor. */
function rewound(state: Transcript, cursorId: string): Transcript {
  const cursor = state.cursors.find((c) => c.id === cursorId);
  const end = cursor ? cursorEnd(state.items, cursor) : -1;
  if (end < 0) return state;
  const items = state.items.slice(0, end);
  const kept = new Set(items.map((item) => item.id));
  const agents = new Set(agentsOf({ items, steps: state.steps }).map((item) => item.toolCallId));
  return {
    ...state, items, cursors: state.cursors.filter((c) => kept.has((c.after ?? c.before)!)),
    steps: Object.fromEntries(Object.entries(state.steps).filter(([id]) => agents.has(id))),
  };
}

/** `next` with the times `previous` had for the same prompts and answers, in order (a replay does not say when they came). */
export function keepTimes(next: ChatItem[], previous: readonly ChatItem[]): ChatItem[] {
  type Timed = Extract<ChatItem, { kind: "agent" | "user" }>;
  const known = previous.filter((item): item is Timed => (item.kind === "agent" || item.kind === "user") && item.at !== undefined);
  let from = 0;
  return next.map((item) => {
    if ((item.kind !== "agent" && item.kind !== "user") || item.at !== undefined) return item;
    const found = known.findIndex((old, i) => i >= from && old.kind === item.kind && old.text.trim() === item.text.trim());
    if (found < 0) return item;
    from = found + 1;
    return { ...item, at: known[found].at };
  });
}

/** What an update does to a list of items: the chat's, or those of a sub-agent; null when it is of another kind. */
function applyItems(items: ChatItem[], update: Json, at?: number): ChatItem[] | null {
  switch (update.sessionUpdate) {
    case "user_message_chunk":
      return appendUserChunk(items, update.content, typeof update.messageId === "string" ? update.messageId : undefined);
    case "agent_message_chunk": {
      const image = imageOf(update.content);
      if (image) return appendImage(items, image);
      const text = textOf(update.content);
      if (!text) return items;
      // Parts of one message carry one id. Another one is another message, as when a model goes on after its sub-agents.
      const last = items[items.length - 1];
      const other = typeof update.messageId === "string" && last?.kind === "agent" && last.messageId !== undefined && last.messageId !== update.messageId;
      const next = other ? [...items, ...appendText([], "agent", text.trimStart() || text)] : appendText(items, "agent", text);
      return named(timed(next, at), update.messageId);
    }
    case "agent_thought_chunk":
      return appendText(items, "thought", textOf(update.content));
    case "tool_call":
      return upsertTool(items, update, true);
    case "tool_call_update":
      return upsertTool(items, update, false);
    default:
      return null;
  }
}

/** The providers' own commands that compact the chat: "compact" (Claude Code, OpenCode, Antigravity), "compress" (Hermes). */
export const COMPACT_COMMANDS = ["compact", "compress"];

/** A provider's report of a finished compaction: OpenCode's own, or Claude Code's (`rawOutput` of its "compact" tool call). */
export function compactionOf(update: Json, at: number): Compaction | null {
  const meta = update._meta as Record<string, { status?: unknown; toolName?: unknown } | undefined> | undefined;
  if (meta?.["opencode/compaction"]?.status === "completed") return { at };
  const tool = meta?.claudeCode?.toolName;
  const { preTokens, postTokens } = (update.rawOutput ?? {}) as { preTokens?: unknown; postTokens?: unknown };
  return tool === "compact" && typeof preTokens === "number" && typeof postTokens === "number" && postTokens > 0 ? { at, before: preTokens, after: postTokens } : null;
}

/**
 * Applies one `session/update` `update` object that came at `at` (ms). Unknown
 * kinds are ignored (strict ACP, forward compatible). `session` is the session
 * it names when that is not the chat's own.
 */
export function applyUpdate(state: Transcript, update: Json, at?: number, session?: string): Transcript {
  if (update.sessionUpdate === "subagent_update" && typeof update.sessionId === "string") {
    const known = agentsOf(state).find((item) => item.agent.session === update.sessionId);
    if (known) return change(state, known.toolCallId, (item) => ({ ...item, agent: announced(update, item.agent) }));
    const item = agentItem(update.sessionId, announced(update, undefined));
    // Of a sub-agent of a sub-agent, its own parent is named.
    const parent = session === undefined ? undefined : agentsOf(state).find((other) => other.agent.session === session);
    return parent ? { ...state, steps: { ...state.steps, [parent.toolCallId]: [...(state.steps[parent.toolCallId] ?? []), item] } } : { ...state, items: [...state.items, item] };
  }
  const child = session === undefined ? undefined : agentsOf(state).find((item) => item.agent.session === session);
  const owner = child ? { id: child.toolCallId, name: null } : ownerOf(update);
  if (owner) return applyStep(state, owner.id, owner.name, update, at);
  const items = applyItems(state.items, update, at);
  if (items) return items === state.items ? state : joined({ ...state, items });
  switch (update.sessionUpdate) {
    case "plan": {
      const entries = ((update.entries as Json[]) ?? []).map((entry) => ({ content: String(entry.content ?? ""), status: String(entry.status ?? "pending"), priority: entry.priority as string | undefined }));
      const without = state.items.filter((item) => item.kind !== "plan");
      return { ...state, items: [...without, { id: nextId("plan"), kind: "plan", entries }] };
    }
    case "available_commands_update":
      return { ...state, commands: ((update.availableCommands as Json[]) ?? []).map((c) => {
        const hint = (c.input as Json | null | undefined)?.hint;
        return { name: String(c.name ?? ""), description: String(c.description ?? ""), hint: typeof hint === "string" ? hint : null };
      }) };
    case "current_mode_update":
      return { ...state, currentModeId: (update.currentModeId as string) ?? state.currentModeId };
    case "config_option_update":
      return { ...state, configOptions: (update.configOptions as unknown[]) ?? state.configOptions };
    case "current_model_update":
      return state.models ? { ...state, models: { ...state.models, currentModelId: (update.currentModelId as string) ?? state.models.currentModelId } } : state;
    case "usage_update":
      return { ...(endedOne(update) ? oneEnded(state) : state), usage: { used: Number(update.used ?? 0), size: Number(update.size ?? 0), cost: update.cost as Usage["cost"] } };
    case "cursor_update":
      return { ...state, cursors: withCursor(state, update) };
    case "session_rewound":
      return rewound(state, String(update.cursorId ?? ""));
    case "session_info_update":
      return { ...state, title: typeof update.title === "string" ? update.title : state.title };
    default:
      return state;
  }
}

export function addUserText(state: Transcript, text: string, attachments?: Attachment[], at?: number): Transcript {
  const item: ChatItem = { id: nextId("user"), kind: "user", text, ...(attachments?.length ? { attachments } : {}), ...(at ? { at } : {}) };
  return { ...state, items: [...state.items, item] };
}

/** A prompt another page sent (or an earlier one), from its content blocks. */
export function addUserPrompt(state: Transcript, blocks: unknown, at?: number): Transcript {
  const start: ChatItem[] = [...state.items, { id: nextId("user"), kind: "user", text: "", ...(at ? { at } : {}) }];
  return { ...state, items: (Array.isArray(blocks) ? blocks : []).reduce<ChatItem[]>(appendUser, start) };
}

export function addNotice(state: Transcript, text: string, tone: "info" | "error" = "info"): Transcript {
  return { ...state, items: [...state.items, { id: nextId("notice"), kind: "notice", text, tone }] };
}
