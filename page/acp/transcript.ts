/**
 * Folds ACP `session/update` notifications into chat items. Pure: the view
 * reads items, never agent names (design §1.3: the UI reads capabilities).
 */
export interface DiffItem { path: string; oldText: string | null; newText: string }

export type ChatItem =
  | { id: string; kind: "user"; text: string }
  | { id: string; kind: "agent"; text: string }
  | { id: string; kind: "thought"; text: string }
  | { id: string; kind: "tool"; toolCallId: string; title: string; toolKind: string; status: string; text: string; diffs: DiffItem[]; locations: string[] }
  | { id: string; kind: "plan"; entries: { content: string; status: string; priority?: string }[] }
  | { id: string; kind: "notice"; text: string; tone: "info" | "error" };

export interface Usage { used: number; size: number; cost?: { amount: number; currency: string } }

export interface Transcript {
  items: ChatItem[];
  usage: Usage | null;
  /** The provider's slash commands; `hint` describes the input a command takes, if any. */
  commands: { name: string; description: string; hint?: string | null }[];
  currentModeId: string | null;
  configOptions: unknown[] | null;
  title: string | null;
}

export const emptyTranscript = (): Transcript => ({ items: [], usage: null, commands: [], currentModeId: null, configOptions: null, title: null });

let counter = 0;
const nextId = (prefix: string) => `${prefix}-${++counter}`;

type Json = Record<string, unknown>;

function textOf(content: unknown): string {
  const block = content as Json | undefined;
  if (!block) return "";
  if (block.type === "text" && typeof block.text === "string") return block.text;
  if (block.type === "resource_link" && typeof block.uri === "string") return `[${String(block.name ?? block.uri)}]`;
  return block.type ? `[${String(block.type)}]` : "";
}

function appendText(items: ChatItem[], kind: "user" | "agent" | "thought", text: string): ChatItem[] {
  if (!text) return items;
  const last = items[items.length - 1];
  if (last && last.kind === kind) return [...items.slice(0, -1), { ...last, text: last.text + text }];
  return [...items, { id: nextId(kind), kind, text }];
}

function toolContent(content: unknown): { text: string; diffs: DiffItem[] } {
  let text = "";
  const diffs: DiffItem[] = [];
  for (const part of (Array.isArray(content) ? content : []) as Json[]) {
    if (part.type === "diff") {
      diffs.push({ path: String(part.path ?? ""), oldText: (part.oldText as string | null | undefined) ?? null, newText: String(part.newText ?? "") });
    } else if (part.type === "content") {
      text += textOf(part.content);
    } else if (part.type === "terminal") {
      text += "[terminal]";
    }
  }
  return { text, diffs };
}

function locationsOf(value: unknown): string[] {
  return (Array.isArray(value) ? value : []).map((loc: Json) => (loc.line ? `${loc.path}:${loc.line}` : String(loc.path ?? ""))).filter(Boolean);
}

function upsertTool(items: ChatItem[], update: Json, create: boolean): ChatItem[] {
  const toolCallId = String(update.toolCallId ?? "");
  const index = items.findIndex((item) => item.kind === "tool" && item.toolCallId === toolCallId);
  const content = update.content !== undefined ? toolContent(update.content) : null;
  if (index === -1) {
    if (!create && !update.title) return items;
    return [...items, {
      id: nextId("tool"), kind: "tool", toolCallId,
      title: String(update.title ?? update.name ?? "Tool"), toolKind: String(update.kind ?? "other"),
      status: String(update.status ?? "pending"), text: content?.text ?? "", diffs: content?.diffs ?? [],
      locations: locationsOf(update.locations),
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
    locations: update.locations !== undefined ? locationsOf(update.locations) : current.locations,
  };
  return [...items.slice(0, index), next, ...items.slice(index + 1)];
}

/** Applies one `session/update` `update` object. Unknown kinds are ignored (strict ACP, forward compatible). */
export function applyUpdate(state: Transcript, update: Json): Transcript {
  switch (update.sessionUpdate) {
    case "user_message_chunk":
      return { ...state, items: appendText(state.items, "user", textOf(update.content)) };
    case "agent_message_chunk":
      return { ...state, items: appendText(state.items, "agent", textOf(update.content)) };
    case "agent_thought_chunk":
      return { ...state, items: appendText(state.items, "thought", textOf(update.content)) };
    case "tool_call":
      return { ...state, items: upsertTool(state.items, update, true) };
    case "tool_call_update":
      return { ...state, items: upsertTool(state.items, update, false) };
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
    case "usage_update":
      return { ...state, usage: { used: Number(update.used ?? 0), size: Number(update.size ?? 0), cost: update.cost as Usage["cost"] } };
    case "session_info_update":
      return { ...state, title: typeof update.title === "string" ? update.title : state.title };
    default:
      return state;
  }
}

export function addUserText(state: Transcript, text: string): Transcript {
  return { ...state, items: [...state.items, { id: nextId("user"), kind: "user", text }] };
}

export function addNotice(state: Transcript, text: string, tone: "info" | "error" = "info"): Transcript {
  return { ...state, items: [...state.items, { id: nextId("notice"), kind: "notice", text, tone }] };
}
