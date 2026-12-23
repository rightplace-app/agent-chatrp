/**
 * The composer's "/" menu and "@" picker triggers. One list for every
 * provider: our own chat commands first, then the provider's own commands
 * from ACP `available_commands_update`, which are sent as a prompt that
 * starts with `/name`. Pure.
 */

export type OwnCommandId = "new" | "rename" | "model" | "folder";

export interface OwnCommand { id: OwnCommandId; name: string; description: string }

/** Our commands; `rename` needs a saved chat, `folder` a chat with no message yet. */
export const OWN_COMMANDS: OwnCommand[] = [
  { id: "new", name: "new", description: "New chat" },
  { id: "rename", name: "rename", description: "Rename this chat" },
  { id: "model", name: "model", description: "Choose the provider and model" },
  { id: "folder", name: "folder", description: "Choose the folder the provider runs in" },
];

export interface ProviderCommand { name: string; description: string; hint?: string | null }

export type CommandItem =
  | { source: "own"; key: string; name: string; description: string; id: OwnCommandId }
  | { source: "provider"; key: string; name: string; description: string; hint: string | null };

function rank(name: string, query: string): number {
  if (!query) return 0;
  const n = name.toLowerCase();
  if (n.startsWith(query)) return 0;
  if (n.includes(query)) return 1;
  return -1;
}

/** The menu for `query` (the text after "/"): own commands available here, then the provider's; prefix matches first in each. */
export function commandList(query: string, provider: ProviderCommand[], available: ReadonlySet<OwnCommandId>): CommandItem[] {
  const q = query.trim().toLowerCase();
  const pick = <T extends { name: string; description: string }>(items: T[]) =>
    items
      .map((item, index) => {
        const byName = rank(item.name, q);
        return { item, index, r: byName >= 0 ? byName : rank(item.description, q) >= 0 ? 2 : -1 };
      })
      .filter((entry) => entry.r >= 0)
      .sort((a, b) => a.r - b.r || a.index - b.index)
      .map((entry) => entry.item);
  const own = pick(OWN_COMMANDS.filter((c) => available.has(c.id))).map((c): CommandItem => ({ source: "own", key: `own:${c.id}`, name: c.name, description: c.description, id: c.id }));
  const seen = new Set<string>();
  const theirs = pick(provider.filter((c) => c.name && !seen.has(c.name) && seen.add(c.name))).map((c): CommandItem => ({
    source: "provider", key: `provider:${c.name}`, name: c.name, description: c.description, hint: c.hint ?? null,
  }));
  return [...own, ...theirs];
}

/** The text sent for a provider command: `/name`, then its input when given. */
export function commandPrompt(name: string, input = ""): string {
  const rest = input.trim();
  return rest ? `/${name} ${rest}` : `/${name}`;
}

export type Trigger =
  | { kind: "command"; query: string }
  | { kind: "mention"; start: number; dir: string; filter: string };

/**
 * What the caret is typing: a "/" command (only as the whole text so far, no
 * space yet) or an "@" mention (a token starting the text or after a space).
 * A mention query is a path: `dir` up to its last "/", `filter` after it.
 */
export function triggerAt(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret);
  if (before.startsWith("/") && !/\s/.test(before)) return { kind: "command", query: before.slice(1) };
  const match = /(^|\s)@([^\s@"]*)$/.exec(before);
  if (!match) return null;
  const query = match[2];
  const start = before.length - query.length - 1;
  const slash = query.lastIndexOf("/");
  return { kind: "mention", start, dir: slash >= 0 ? query.slice(0, slash + 1) : "", filter: slash >= 0 ? query.slice(slash + 1) : query };
}

export interface EntryList { folders: string[]; files: { name: string; size?: number | null }[] }

export interface EntryItem { key: string; path: string; name: string; kind: "file" | "folder"; self?: boolean }

/** The picker rows in `dir` for `filter`: this folder itself (inside a folder, with no filter), folders, then files; prefix matches first. */
export function entryList(dir: string, filter: string, entries: EntryList, limit = 50): EntryItem[] {
  const q = filter.toLowerCase();
  const order = (names: string[]) =>
    names
      .map((name, index) => ({ name, index, r: rank(name, q) }))
      .filter((e) => e.r >= 0)
      .sort((a, b) => a.r - b.r || a.index - b.index)
      .map((e) => e.name);
  const rows: EntryItem[] = [];
  if (dir && !q) rows.push({ key: `self:${dir}`, path: dir, name: dir, kind: "folder", self: true });
  for (const name of order(entries.folders)) rows.push({ key: `d:${dir}${name}`, path: `${dir}${name}/`, name: `${name}/`, kind: "folder" });
  for (const name of order(entries.files.map((f) => f.name))) rows.push({ key: `f:${dir}${name}`, path: `${dir}${name}`, name, kind: "file" });
  return rows.slice(0, limit);
}

/** An agent the person made, as a picker row; picking it writes its name. */
export interface AgentItem { key: string; resourceId: string; name: string; kind: "agent"; role: string; color: string }

/** The agents for `filter`, before the files, and only where a name can be meant (not inside a folder). */
export function agentList(dir: string, filter: string, agents: readonly { resourceId: string; name: string; role: string | null; color: string | null }[], limit = 8): AgentItem[] {
  if (dir) return [];
  const q = filter.toLowerCase();
  return agents
    .map((agent, index) => ({ agent, index, r: rank(agent.name, q) }))
    .filter((e) => e.r >= 0)
    .sort((a, b) => a.r - b.r || a.index - b.index)
    .slice(0, limit)
    .map(({ agent }) => ({ key: `a:${agent.resourceId}`, resourceId: agent.resourceId, name: agent.name, kind: "agent", role: agent.role ?? "", color: agent.color ?? "#64748b" }));
}
