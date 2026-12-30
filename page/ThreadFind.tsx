/**
 * Find in a conversation (Cmd/Ctrl+F): RightPlace's own find bar over what was
 * written (owner, 2026-12-28: one find everywhere). It looks in the messages,
 * their code (CodeCards.tsx answers for a folded block) and the rows that are
 * open; a folded row of thinking or tool output is not looked in.
 * A RightPlace whose Core UI does not have the bar yet shows none.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import * as RightPlaceUI from "@rightplace/ui";

// Taken from the whole module: a page that imports a name an older Core UI does not have would not load at all there.
const { FindBar, useTextFind } = RightPlaceUI as Partial<Pick<typeof RightPlaceUI, "FindBar" | "useTextFind">>;
export const canFind = FindBar !== undefined && useTextFind !== undefined;

const WORDS = [
  ".comp-agent-chat-markdown", ".comp-agent-chat-item__text", ".comp-agent-chat-item__file", ".comp-agent-chat-thread__context-title",
  ".comp-agent-chat-item--plan", ".comp-agent-chat-item--notice", ".comp-agent-chat-item__title", ".comp-agent-chat-item__body", ".comp-temp-agent__task",
  ".comp-agent-call__report", ".comp-agent-call__request", ".comp-team-block p", ".comp-team-block__judge > span.wrap-anywhere",
].join(",");
/** In a pane narrower or lower than this the bar with its list would lie over the place it goes to: it stands above the text. */
const DOCK_PX = { width: 560, height: 580 };
/** In a pane smaller than this the list of places would leave no room for the text; it opens with its button. */
const LIST_PX = { width: 260, height: 420 };
/** The page is read again this long after it changed (useTextFind), and a little more. */
const READ_AGAIN_MS = 160;

/** The places in a code block: the editor there takes only plain class names. The colors are the shared find's. */
export const CODE_MARKS = { hit: "comp-agent-chat-find-hit", similar: "comp-agent-chat-find-similar", now: "comp-agent-chat-find-now" } as const;
const CODE_MARKS_CSS = `
.${CODE_MARKS.hit} { background-color: #ffe27a; color: #111 !important; }
.${CODE_MARKS.similar} { background-color: rgb(217 142 4 / 0.18); text-decoration: underline 2px #d98e04; }
.${CODE_MARKS.now} { background-color: #ff9f33; color: #111 !important; }
.dark .${CODE_MARKS.hit}:not(.${CODE_MARKS.now}) { background-color: #6b5a12; color: #fff !important; }`;
/** What other agents said is cut after a few lines in the chat; while the bar is open it is whole, so that no place is out of sight. */
const WHOLE_CSS = `:is(.comp-agent-call, .comp-team-block) [class*="line-clamp-"] { -webkit-line-clamp: unset; }`;

export interface ThreadFindProps {
  /** What scrolls. The bar stands beside it, in the same positioned element. */
  scroller: RefObject<HTMLElement | null>;
  /** Who answers in this conversation. */
  who: string;
  /** False while something else lies over the conversation. */
  enabled?: boolean;
  /** The bar was opened or closed: all of the conversation has to be there to be found. */
  onFinding?: (on: boolean) => void;
}

/** Render it only when `canFind`. */
export function ThreadFind({ scroller, who, enabled = true, onFinding }: ThreadFindProps) {
  const docked = useDocked(scroller);
  const where = (element: Element) => {
    const prompt = element.closest(".comp-agent-chat-item--user");
    // Another agent's card in this chat bears its name.
    const called = element.closest<HTMLElement>(".comp-agent-call")?.dataset.rpLabel;
    if (called) return called;
    const name = prompt ? prompt.querySelector(".comp-agent-chat-item__asked")?.textContent ?? "You" : who;
    const time = (prompt ?? element.closest(".comp-agent-chat-section__answer"))?.querySelector(".comp-agent-chat-actions__time")?.textContent;
    return time ? `${name} · ${time}` : name;
  };
  const find = useTextFind!({ root: scroller, within: WORDS, where, onReveal: unfold, floating: !docked, enabled });
  const { open, bar } = find;
  useLayoutEffect(() => { onFinding?.(open); }, [open, onFinding]);
  // Words kept from the last time may stand only in what is drawn now that the bar is open: go there once it was read.
  const latest = useRef(bar);
  latest.current = bar;
  useEffect(() => {
    if (!open) return;
    const { query } = latest.current;
    const timer = setTimeout(() => { if (latest.current.query === query && latest.current.total > 0) latest.current.onPick?.(latest.current.now); }, READ_AGAIN_MS);
    return () => clearTimeout(timer);
  }, [open]);
  if (!open) return null;
  const Bar = FindBar!;
  const pane = scroller.current?.parentElement;
  const small = !!pane && docked && (pane.clientWidth < LIST_PX.width || pane.clientHeight < LIST_PX.height);
  return (
    <>
      <style>{CODE_MARKS_CSS + WHOLE_CSS}</style>
      <Bar {...bar} listClosed={small} countText={small && bar.total > 0 ? `${bar.now + 1}/${bar.total}` : undefined} placeholder="Find in this chat" placement={docked ? "docked" : "floating"} className={docked ? "z-20 w-full min-w-0" : "z-20"} />
    </>
  );
}

/** An agent's long report shows its start only. */
function unfold(element: Element) {
  const more = element.closest(".comp-agent-call__report")?.querySelector<HTMLElement>(".comp-agent-call__more[aria-expanded=false]");
  if (more) flushSync(() => more.click());
}

function useDocked(scroller: RefObject<HTMLElement | null>): boolean {
  const [docked, setDocked] = useState(false);
  // Not a layout effect: the scroller stands after the bar, so it is not there yet then.
  useEffect(() => {
    // The pane, not the scroller, which the docked bar makes lower.
    const pane = scroller.current?.parentElement;
    if (!pane) return;
    const read = () => { if (pane.clientWidth > 0) setDocked(pane.clientWidth < DOCK_PX.width || (pane.clientHeight > 0 && pane.clientHeight < DOCK_PX.height)); };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [scroller]);
  return docked;
}
