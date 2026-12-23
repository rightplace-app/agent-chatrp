/**
 * What agents are called by. A name is enough while it is the only one in the
 * project; of two agents with one name, each is called with its Resource's
 * name after it: "@Kai (Client work)". Pure.
 */
import { agentMentions } from "./calls.js";

export interface Named { name: string; ownName?: string; resourceName?: string }

const same = (name: string) => name.trim().toLowerCase();

/** The rows with the name each is called by. */
export function calledBy<T extends Named>(rows: readonly T[]): T[] {
  const count = new Map<string, number>();
  for (const { name } of rows) count.set(same(name), (count.get(same(name)) ?? 0) + 1);
  const used = new Set<string>();
  return rows.map((row) => {
    if (count.get(same(row.name)) === 1) { used.add(same(row.name)); return row; }
    // Two Resources of one name, or two agents of one name in one: a number tells them apart.
    const base = `${row.name.trim()} (${(row.resourceName ?? "").trim() || "Agents"}`;
    let name = `${base})`;
    for (let n = 2; used.has(same(name)); n += 1) name = `${base} ${n})`;
    used.add(same(name));
    return { ...row, name, ownName: row.name };
  });
}

/** What to say when `text` calls a name that two agents have; null when every name is clear. */
export function unclearNames(text: string, rows: readonly Named[]): string | null {
  const shared = new Map<string, string[]>();
  for (const { name, ownName } of rows) {
    if (!ownName) continue;
    const key = [...shared.keys()].find((known) => same(known) === same(ownName)) ?? ownName.trim();
    shared.set(key, [...(shared.get(key) ?? []), name]);
  }
  if (!shared.size) return null;
  // Longer names win, so a name with its Resource is not taken for the short one.
  const all = [...rows.map(({ name }) => ({ name, choices: null as string[] | null })), ...[...shared].map(([name, choices]) => ({ name, choices }))];
  const unclear = agentMentions(text, all).find(({ agent }) => agent.choices);
  if (!unclear) return null;
  const { name, choices } = unclear.agent;
  return `${choices!.length === 2 ? "Two" : choices!.length} agents are named ${name}. Write which one: ${choices!.map((choice) => `@${choice}`).join(" or ")}.`;
}
