/**
 * Splits a transcript into prompt sections: every prompt the person sends
 * starts a section that holds the prompt and everything the agent did for
 * it. Items before the first prompt (a notice, a reopened conversation's
 * preamble) form a section without a prompt. Pure; the thread renders
 * sections on demand.
 */
import type { ChatItem } from "./transcript.js";

export interface Section {
  /** Stable while the transcript grows: the id of its first item. */
  id: string;
  prompt: Extract<ChatItem, { kind: "user" }> | null;
  /** The items after the prompt. */
  items: ChatItem[];
}

export function groupSections(items: readonly ChatItem[]): Section[] {
  const sections: Section[] = [];
  let current: Section | null = null;
  for (const item of items) {
    if (item.kind === "user") {
      current = { id: item.id, prompt: item, items: [] };
      sections.push(current);
    } else {
      if (!current) {
        current = { id: item.id, prompt: null, items: [] };
        sections.push(current);
      }
      current.items.push(item);
    }
  }
  return sections;
}

/**
 * How many leading sections stay unrendered when a chat opens: the last
 * sections are shown until they hold at least `minItems` items.
 */
export function initialHidden(sections: readonly Section[], minItems: number): number {
  let count = 0;
  let index = sections.length;
  while (index > 0 && count < minItems) {
    index -= 1;
    count += sections[index].items.length + (sections[index].prompt ? 1 : 0);
  }
  return index;
}

/** Same items in the same order (by identity): a section whose items did not change need not render again. */
export function sameItems(a: readonly ChatItem[], b: readonly ChatItem[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

/** A step of a section: one item, or a run of thinking and tool rows that the thread folds into one row. */
export type Block =
  | { type: "item"; item: ChatItem }
  | { type: "run"; id: string; items: ChatItem[] };

/** Thinking and tool calls are steps; agent text, images, plans and notices stay apart. */
export function isStep(item: ChatItem): boolean {
  return item.kind === "tool" || item.kind === "thought";
}

/** Folds every run of two or more consecutive steps into one block; everything else stays an item. */
export function groupSteps(items: readonly ChatItem[]): Block[] {
  const blocks: Block[] = [];
  let run: ChatItem[] = [];
  const flush = () => {
    if (run.length >= 2) blocks.push({ type: "run", id: `run-${run[0].id}`, items: run });
    else if (run.length === 1) blocks.push({ type: "item", item: run[0] });
    run = [];
  };
  for (const item of items) {
    if (isStep(item)) run.push(item);
    else { flush(); blocks.push({ type: "item", item }); }
  }
  flush();
  return blocks;
}

const STEP_NOUNS: Record<string, [string, string]> = {
  thought: ["thought", "thoughts"], execute: ["command", "commands"], read: ["read", "reads"], edit: ["edit", "edits"],
  search: ["search", "searches"], fetch: ["fetch", "fetches"], delete: ["delete", "deletes"], move: ["move", "moves"],
  think: ["thought", "thoughts"], other: ["tool call", "tool calls"],
};

/** "5 thoughts, 4 commands, 2 reads": the kinds of a run, most frequent first. */
export function stepSummary(items: readonly ChatItem[]): string {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = item.kind === "thought" ? "thought" : item.kind === "tool" ? (STEP_NOUNS[item.toolKind] ? item.toolKind : "other") : null;
    if (!key) continue;
    const noun = key === "think" ? "thought" : key;
    counts.set(noun, (counts.get(noun) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([key, n]) => `${n} ${STEP_NOUNS[key][n === 1 ? 0 : 1]}`)
    .join(", ");
}

/** The complete ```html fenced blocks of a Markdown text, in order. */
export function htmlBlocks(text: string): string[] {
  const found: string[] = [];
  const pattern = /^```html[^\n]*\n([\s\S]*?)^```[ \t]*$/gim;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match[1].trim()) found.push(match[1]);
  }
  return found;
}
