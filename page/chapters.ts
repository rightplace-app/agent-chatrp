/**
 * Chapters: places in a chat the person pinned. A chapter names a prompt by
 * its place among the prompts and the start of its text, because the ids of
 * shown messages are new each time a chat is opened, and a provider may bring
 * back fewer messages than were sent. Kept with the Resource's view state.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { splitContext } from "./acp/contextLines.js";
import { plainPrompt } from "./acp/calls.js";
import type { Section } from "./acp/sections.js";

export interface Chapter { n: number; text: string }

const TEXT_CHARS = 120;

/** What a prompt is called: the first line the person typed, else its contexts or files. */
export function promptTitle(prompt: NonNullable<Section["prompt"]>): string {
  const { rest, contexts } = splitContext(plainPrompt(prompt.text));
  return rest.trim().split("\n")[0]!.trim() || contexts.map((c) => c.title).join(", ") || prompt.attachments?.map((a) => a.name).join(", ") || "Message";
}

const keyOf = (section: Section) => section.prompt!.text.trim().slice(0, TEXT_CHARS);

/** The sections that are chapters: the prompt at the same place, else the nearest one with the same text. */
export function chapterSections(sections: readonly Section[], chapters: readonly Chapter[]): Map<string, Chapter> {
  const prompts = sections.filter((section) => section.prompt);
  const found = new Map<string, Chapter>();
  for (const chapter of chapters) {
    let best = -1;
    prompts.forEach((section, n) => {
      if (keyOf(section) === chapter.text && (best < 0 || Math.abs(n - chapter.n) < Math.abs(best - chapter.n))) best = n;
    });
    if (best >= 0) found.set(prompts[best]!.id, chapter);
  }
  return found;
}

/** `chapters` with `section` pinned, or taken off when it is one. */
export function toggleChapter(sections: readonly Section[], chapters: readonly Chapter[], sectionId: string): Chapter[] {
  const on = chapterSections(sections, chapters).get(sectionId);
  if (on) return chapters.filter((chapter) => chapter !== on);
  const n = sections.filter((section) => section.prompt).findIndex((section) => section.id === sectionId);
  const section = sections.find((s) => s.id === sectionId);
  if (n < 0 || !section?.prompt) return [...chapters];
  return [...chapters, { n, text: keyOf(section) }].sort((a, b) => a.n - b.n);
}

export interface ChapterStore { get<T>(key: string): Promise<T | null | undefined>; set(key: string, value: unknown): Promise<unknown>; delete(key: string): Promise<unknown> }
const storeKey = (chatId: string) => `chapters:${chatId}`;

export interface Chapters { list: readonly Chapter[]; change: (next: Chapter[]) => void }

/** A saved chat's chapters; null for a chat that keeps none. */
export function useChapters(store: ChapterStore | undefined, chatId: string | null): Chapters | null {
  const [state, setState] = useState<{ id: string | null; list: Chapter[] }>({ id: null, list: [] });
  const touched = useRef<string | null>(null);
  useEffect(() => {
    if (!store || !chatId) return;
    let live = true;
    touched.current = null;
    void store.get<Chapter[]>(storeKey(chatId)).then((saved) => {
      if (live && touched.current !== chatId) setState({ id: chatId, list: Array.isArray(saved) ? saved.filter((c) => typeof c?.n === "number" && typeof c?.text === "string") : [] });
    }).catch(() => {});
    return () => { live = false; };
  }, [store, chatId]);
  const change = useCallback((list: Chapter[]) => {
    if (!store || !chatId) return;
    touched.current = chatId;
    setState({ id: chatId, list });
    void (list.length ? store.set(storeKey(chatId), list) : store.delete(storeKey(chatId))).catch(() => {});
  }, [store, chatId]);
  const list = state.id === chatId ? state.list : NONE;
  return useMemo(() => (store && chatId ? { list, change } : null), [store, chatId, list, change]);
}
const NONE: Chapter[] = [];

export function forgetChapters(store: ChapterStore | undefined, chatId: string): void {
  void store?.delete(storeKey(chatId)).catch(() => {});
}
