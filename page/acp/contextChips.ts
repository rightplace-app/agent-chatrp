import type { DroppedContext } from "@rightplace/applet-sdk/v2";

/** A context dragged onto the composer (a sidebar Resource row, a Resource tab). */
export type ContextChip = DroppedContext;

/** Registers an element as a drop target; returns the function that removes it. */
export type ContextDropTarget = (
  el: HTMLElement,
  handlers: { onOver?(over: boolean): void; onDrop(item: DroppedContext): void },
) => () => void;

/** Adds a dropped context; the same rpid twice stays one chip. */
export function addChip(chips: ContextChip[], item: DroppedContext): ContextChip[] {
  if (!item.rpid || chips.some((c) => c.rpid === item.rpid)) return chips;
  return [...chips, { rpid: item.rpid, title: item.title || item.rpid, kind: item.kind || "", line: item.line || item.rpid }];
}

/** The message as sent: each chip's line first, one per line, then the text. */
export function withContext(text: string, chips: ContextChip[]): string {
  const lines = chips.map((c) => c.line.trim()).filter(Boolean);
  if (!lines.length) return text;
  return text ? `${lines.join("\n")}\n\n${text}` : lines.join("\n");
}
