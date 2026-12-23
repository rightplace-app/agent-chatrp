import type { ChatItem } from "./acp/transcript.js";

export interface ContextReport { rows: { name: string; tokens: number }[]; compactsAt: number | null; at?: number }

const REPORT = "## Context Usage";
const count = (text: string): number | null => {
  const m = /^([\d.,]+)\s*([km]?)$/i.exec(text.trim());
  const n = m ? Number(m[1].replace(/,/g, "")) : NaN;
  return Number.isFinite(n) ? n * ({ k: 1e3, m: 1e6 }[m![2].toLowerCase()] ?? 1) : null;
};

/**
 * Claude Code's answer to /context, when it is one. "(deferred)" rows are not in the context, and the
 * free space is left out because it is measured against the auto-compact window, not the model's size.
 */
export function readContextReport(text: string): Omit<ContextReport, "at"> | null {
  if (!text.trimStart().startsWith(REPORT)) return null;
  const total = count(/\*\*Tokens:\*\*\s*[^/\n]+\/\s*([\d.,]+\s*[km]?)/i.exec(text)?.[1] ?? "");
  const table = text.slice(text.indexOf("| Category |")).split(/\n\s*\n/)[0];
  if (!text.includes("| Category |")) return null;
  let buffer: number | null = null;
  const rows: ContextReport["rows"] = [];
  for (const line of table.split("\n").slice(2)) {
    const [, name = "", amount = ""] = line.split("|").map((cell) => cell.trim());
    const n = count(amount);
    if (!name || n === null) continue;
    if (/^autocompact buffer$/i.test(name)) buffer = n;
    else if (!/^free space$|\(deferred\)$/i.test(name) && n > 0) rows.push({ name, tokens: n });
  }
  if (!rows.length) return null;
  return { rows: rows.sort((a, b) => b.tokens - a.tokens), compactsAt: total !== null && buffer !== null && total > buffer ? total - buffer : null };
}

/** The newest report in the chat. Only an answer to /context itself counts, not a text that looks like one. */
export function lastContextReport(items: ChatItem[]): ContextReport | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.kind !== "agent" || !item.text.trimStart().startsWith(REPORT)) continue;
    const asked = items.slice(0, i).reverse().find((x) => x.kind === "user");
    const report = asked?.kind === "user" && asked.text.trim() === "/context" ? readContextReport(item.text) : null;
    if (report) return { ...report, at: item.at };
  }
  return null;
}
