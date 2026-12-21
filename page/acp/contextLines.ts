/** A context line the composer put before the typed text (the standard rpid line). */
export type SentContext = { rpid: string; title: string; line: string };

const LINE = /^\u201C(.*)\u201D \((rpid:[A-Za-z0-9]{8}), read it with `rprp context rpid:[A-Za-z0-9]{8}`\)$/;

/**
 * Splits a sent message into its leading context lines and the rest. Display
 * only: the stored message and what the agent received stay as they are.
 */
export function splitContext(text: string): { contexts: SentContext[]; rest: string } {
  const lines = text.split("\n");
  const contexts: SentContext[] = [];
  let i = 0;
  for (; i < lines.length; i++) {
    const m = LINE.exec(lines[i].trim());
    if (!m) break;
    contexts.push({ rpid: m[2], title: m[1] || m[2], line: lines[i].trim() });
  }
  if (!contexts.length) return { contexts, rest: text };
  return { contexts, rest: lines.slice(i).join("\n").replace(/^\n+/, "") };
}
