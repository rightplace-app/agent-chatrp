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
