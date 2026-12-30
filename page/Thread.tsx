/**
 * The chat thread: prompt sections, rendered on demand from the bottom up.
 *
 * - Every prompt starts a section (acp/sections.ts). A chat opens with its
 *   last sections only; scrolling near the top adds the earlier ones, keeping
 *   the view where it was. The rail on the right lists every prompt and jumps
 *   to it.
 * - The thread follows the bottom only while it is at the bottom. When the
 *   person has scrolled up and something arrives, "New content below" jumps
 *   back down.
 * - Thinking, tool calls and their output are one-line rows that open on
 *   click; their bodies are not rendered while closed.
 * - Agent replies are Markdown (Markdown.tsx: no raw HTML, code blocks as
 *   cards); links open through the host.
 * - While the person looks for something (ThreadFind.tsx) every section is
 *   drawn whole, and what arrives does not move the view.
 */
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, CopyButton, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@rightplace/ui";
import {
  ArrowDown, ArrowRightLeft, Bot, Brain, ChevronRight, FilePen, FileText, Globe, Image as ImageIcon, Link2, ListChecks, MessagesSquare, Paperclip, Pin, PinOff, RotateCcw, Search, Split,
  SquareTerminal, Trash2, Wrench, type LucideIcon,
} from "lucide-react";
import type { AgentInfo } from "./acp/session.js";
import type { AgentItem, ChatItem, Cursor, ImageRef, Transcript } from "./acp/transcript.js";
import { cursorEnd, isAgent, toolOpen } from "./acp/transcript.js";
import { groupSections, groupSteps, initialHidden, isStep, sameItems, stepSummary, type Block, type Section } from "./acp/sections.js";
import { useAgo } from "./ago.js";
import { Spinner } from "./Spinner.js";
import { splitContext } from "./acp/contextLines.js";
import { ImageResolverContext, type ResolveImage } from "./remoteImages.js";
import { chapterSections, promptTitle, toggleChapter, type Chapters } from "./chapters.js";
import { ImageModal } from "./ImageModal.js";
import { HtmlCard, KeptContext } from "./CodeCards.js";
import { ReportCards, TempCard } from "./AgentCallCards.js";
import { plainPrompt, splitReports, splitRequest } from "./acp/calls.js";
import { MentionText } from "./AgentMentions.js";
import { splitIdentity } from "./acp/identity.js";
import { splitGuide } from "./acp/callGuide.js";
import { Markdown } from "./Markdown.js";
import { canFind, ThreadFind } from "./ThreadFind.js";

/** A chat opens with its last sections, until they hold this many items. */
const INITIAL_ITEMS = 40;
/** Earlier sections load when the view is this close to the top. */
const LOAD_EDGE_PX = 400;
/** A section shows at most this many of its steps at first; the rest open with a click. */
const SECTION_STEPS = 60;
/** Tool output longer than this shows its start, with a button for the rest. */
const TOOL_TEXT_LIMIT = 20_000;

type OpenLink = (href: string) => void;

/** What can be done from an answer besides copying it. An action the chat's provider cannot do is absent. */
export interface AnswerActions {
  /** A new chat that begins as a copy of this one, whole or up to `cursorId`. */
  onFork?: (cursorId?: string) => void;
  /** A copy of this chat beside it. */
  onSideChat?: (cursorId?: string) => void;
  /** Goes back to before a prompt. */
  onRewind?: (cursorId: string, prompt: string) => void;
  /** One of them is being made. */
  busy?: "fork" | "side" | null;
}

export interface ThreadProps {
  items: ChatItem[];
  agent: AgentInfo;
  /** The agent is in a turn: the last step may still be running. */
  live: boolean;
  /** Changes when the footer changes (a permission request, the phase), so the thread follows it. */
  followKey: string;
  /** Permission requests, sign-in and the working line, after the last section. */
  footer?: ReactNode;
  openLink: OpenLink;
  /** Fetches a remote image through Core; null in a host without it. */
  resolveImage?: ResolveImage | null;
  actions?: AnswerActions;
  /** The chat's chapters; absent for a chat that keeps none. */
  chapters?: Chapters | null;
  /** The places the provider can copy or go back to. */
  cursors?: readonly Cursor[];
  /** False while something lies over the thread, so that Find is not its. */
  findable?: boolean;
}

/** For the rows under the answers; a context, so that a change reaches them without drawing the sections again. */
const NO_CURSORS: readonly Cursor[] = [];
const ActionsContext = createContext<AnswerActions & { pinned: ReadonlySet<string>; onPin?: (sectionId: string) => void; forkAt: ReadonlyMap<string, string>; rewindAt: ReadonlyMap<string, string> }>({ pinned: new Set(), forkAt: new Map(), rewindAt: new Map() });

export function Thread({ items, agent, live, followKey, footer, openLink, resolveImage = null, actions, chapters = null, cursors = NO_CURSORS, findable = true }: ThreadProps) {
  const sections = useMemo(() => groupSections(items), [items]);
  const [hidden, setHidden] = useState(() => initialHidden(sections, INITIAL_ITEMS));
  const [hasNew, setHasNew] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [kept] = useState(() => new Map<string, unknown>());
  const contentRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  /** Where `toBottom` last put the view: only a view above it was moved by the person. */
  const followedTop = useRef(0);
  const anchor = useRef<{ height: number; top: number } | null>(null);
  const jumpTo = useRef<string | null>(null);
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;
  /** The find bar is open. */
  const [finding, setFinding] = useState(false);
  const findingRef = useRef(false);

  const toBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    // scrollHeight is past the end; the browser clamps it to the exact bottom.
    el.scrollTop = el.scrollHeight;
    followedTop.current = el.scrollTop;
    atBottom.current = true;
  }, []);

  const loadEarlier = useCallback(() => {
    const el = scrollRef.current;
    if (!el || hiddenRef.current === 0 || anchor.current) return;
    anchor.current = { height: el.scrollHeight, top: el.scrollTop };
    setHidden((h) => Math.max(0, h - 1));
  }, []);

  const follows = useCallback(() => atBottom.current && !findingRef.current, []);

  const onFinding = useCallback((on: boolean) => {
    const el = scrollRef.current;
    if (!el || findingRef.current === on) return;
    findingRef.current = on;
    if (on) {
      anchor.current ??= { height: el.scrollHeight, top: el.scrollTop };
      setHidden(0);
    } else {
      // Only a view that is still at the bottom follows it again.
      atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 2;
      if (atBottom.current) setHasNew(false);
    }
    setFinding(on);
  }, []);

  // A section added above keeps the view where it was; a rail jump scrolls to
  // its section once it is rendered; a thread too short to scroll loads more.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (anchor.current) {
      el.scrollTop = anchor.current.top + (el.scrollHeight - anchor.current.height);
      anchor.current = null;
    }
    if (jumpTo.current) {
      const target = el.querySelector<HTMLElement>(`[data-section-id="${CSS.escape(jumpTo.current)}"]`);
      jumpTo.current = null;
      if (target) {
        el.scrollTop = Math.max(0, target.offsetTop - 8);
        atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 2;
      }
    }
    if (hidden > 0 && el.clientHeight > 0 && el.scrollHeight <= el.clientHeight + LOAD_EDGE_PX) loadEarlier();
  }, [hidden, finding, loadEarlier]);

  // New content: follow it at the bottom, else offer the button. While the
  // view is at the bottom, sections far above it are let go again, so a long
  // chat (or one being reloaded) never renders everything.
  const first = useRef(true);
  const seen = useRef(sections);
  useLayoutEffect(() => {
    const grew = seen.current !== sections;
    seen.current = sections;
    if (first.current) {
      first.current = false;
      toBottom();
      return;
    }
    const target = initialHidden(sections, INITIAL_ITEMS);
    // A replay may bring fewer sections than were let go: never hide them all.
    if (hiddenRef.current > 0 && hiddenRef.current >= sections.length) setHidden(target);
    if (follows()) {
      if (target > hiddenRef.current) setHidden(target);
      toBottom();
    } else if (grew) {
      setHasNew(true);
    }
  }, [sections, followKey, toBottom, follows]);

  // Content that grows on its own (a row opened at the bottom, a table laid
  // out) keeps the bottom in view while the view is there.
  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => { if (follows()) toBottom(); });
    observer.observe(content);
    // The space for the thread changes too: a request above it, a taller message box.
    if (scrollRef.current) observer.observe(scrollRef.current);
    return () => observer.disconnect();
  }, [toBottom, follows]);

  const frame = useRef(0);
  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 2;
    // The event of our own move to the bottom may come after the content grew
    // again; the view did not go up, so it still follows.
    if (!bottom && follows() && el.scrollTop >= followedTop.current - 1) { toBottom(); return; }
    atBottom.current = bottom;
    if (bottom) setHasNew(false);
    if (el.clientHeight > 0 && el.scrollTop < LOAD_EDGE_PX) loadEarlier();
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      let current: string | null = null;
      for (const node of el.querySelectorAll<HTMLElement>("[data-section-id]")) {
        if (node.offsetTop <= el.scrollTop + 48) current = node.dataset.sectionId ?? null;
        else break;
      }
      setActiveId(current);
    });
  }, [loadEarlier, toBottom, follows]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  // Scrolling up with the wheel stops following at once, before the next frame lands new content.
  const onWheel = useCallback((event: React.WheelEvent) => {
    if (event.deltaY < 0) atBottom.current = false;
  }, []);

  const jumpToBottom = useCallback(() => {
    setHasNew(false);
    atBottom.current = true;
    const target = initialHidden(sections, INITIAL_ITEMS);
    if (target > hiddenRef.current && !findingRef.current) setHidden(target);
    toBottom();
    requestAnimationFrame(toBottom);
  }, [sections, toBottom]);

  const jumpToSection = useCallback((index: number) => {
    const section = sections[index];
    if (!section) return;
    atBottom.current = false;
    jumpTo.current = section.id;
    if (index < hiddenRef.current) setHidden(index);
    else {
      // Already rendered: scroll now.
      const el = scrollRef.current;
      const target = el?.querySelector<HTMLElement>(`[data-section-id="${CSS.escape(section.id)}"]`);
      jumpTo.current = null;
      if (el && target) el.scrollTop = Math.max(0, target.offsetTop - 8);
    }
  }, [sections]);

  const pinned = useMemo(() => new Set(chapters ? chapterSections(sections, chapters.list).keys() : []), [sections, chapters]);
  const places = useMemo(() => cursorPlaces(items, sections, cursors), [items, sections, cursors]);
  const rowActions = useMemo(() => ({
    ...actions, pinned, ...places,
    onPin: chapters ? (id: string) => chapters.change(toggleChapter(sections, chapters.list, id)) : undefined,
  }), [actions, pinned, places, chapters, sections]);
  const shown = sections.slice(hidden);
  const lastIndex = sections.length - 1;
  const prompts = sections.map((section, index) => ({ section, index })).filter((entry) => entry.section.prompt);

  return (
    <ImageResolverContext.Provider value={resolveImage}>
    <KeptContext.Provider value={kept}>
    <ActionsContext.Provider value={rowActions}>
    <div className="comp-agent-chat-thread relative flex min-h-0 flex-1 flex-col">
      {canFind && <ThreadFind scroller={scrollRef} who={agent.name} enabled={findable} onFinding={onFinding} />}
      <div ref={scrollRef} onScroll={onScroll} onWheel={onWheel}
        className={`comp-agent-chat-thread__scroll relative min-h-0 flex-1 overflow-y-auto pt-6 pr-4 pb-4 [overflow-anchor:none] ${prompts.length > 1 ? "pl-9" : "pl-4"}`}>
        <div ref={contentRef} className="comp-agent-chat-thread__column mx-auto w-full max-w-(--agent-chat-width) wrap-anywhere">
          {hidden > 0 && (
            <div className="comp-agent-chat-thread__earlier flex justify-center pb-4">
              <Button variant="ghost" size="sm" className="comp-agent-chat-thread__earlier-button opacity-70" onClick={loadEarlier}>
                Show earlier messages
              </Button>
            </div>
          )}
          {shown.map((section, offset) => {
            const index = hidden + offset;
            const view = (
              <SectionView key={section.id} section={section} first={offset === 0 || pinned.has(section.id)} agent={agent}
                live={live && index === lastIndex} last={index === lastIndex} whole={finding} openLink={openLink} />
            );
            return pinned.has(section.id) ? [<ChapterLine key={`chapter-${section.id}`} title={promptTitle(section.prompt!)} first={offset === 0} onRemove={() => rowActions.onPin?.(section.id)} />, view] : view;
          })}
          {footer && <div className="comp-agent-chat-thread__footer mt-4 space-y-4">{footer}</div>}
        </div>
      </div>
      {pinned.size > 0 && !finding && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="comp-agent-chat-thread__chapters absolute top-2 right-4 z-10 flex h-7 max-w-[calc(100%-2rem)] items-center gap-1.5 rounded-md border border-border bg-background px-2 hover:bg-muted" aria-label={`Chapters, ${pinned.size}`} title="Chapters">
              <Pin size={13} className="shrink-0" />{pinned.size}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="comp-agent-chat-thread__chapter-menu max-w-sm">
            {prompts.filter(({ section }) => pinned.has(section.id)).map(({ section, index }) => (
              <DropdownMenuItem key={section.id} onSelect={() => jumpToSection(index)}><span className="min-w-0 truncate">{promptTitle(section.prompt!)}</span></DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {prompts.length > 1 && (
        <nav className="comp-agent-chat-thread__rail absolute top-1/2 left-2 flex max-h-[80%] -translate-y-1/2 flex-col items-start gap-1 overflow-hidden py-1" aria-label="Prompts">
          {prompts.map(({ section, index }) => {
            const active = section.id === (activeId ?? sections[lastIndex]?.id);
            const prompt = splitContext(plainPrompt(section.prompt!.text));
            const label = (prompt.rest.trim() || prompt.contexts.map((c) => c.title).join(", ")).split("\n")[0].slice(0, 120);
            return (
              <button key={section.id} type="button" title={label} aria-label={label} aria-current={active ? "true" : undefined}
                className="comp-agent-chat-thread__tick flex h-2 w-5 shrink-0 items-center justify-start"
                data-rp-id={section.id} data-rp-type="agent-chat.prompt" data-rp-label={label}
                onClick={() => jumpToSection(index)}>
                <span className={`block rounded-full ${pinned.has(section.id) ? "h-1" : "h-0.5"} ${active ? "w-4 bg-foreground" : pinned.has(section.id) ? "w-4 bg-primary" : "w-2.5 bg-muted-foreground hover:w-4 hover:bg-foreground"}`} />
              </button>
            );
          })}
        </nav>
      )}
      {hasNew && (
        <Button size="sm" variant="secondary" onClick={jumpToBottom}
          className="comp-agent-chat-thread__new absolute bottom-3 left-1/2 max-w-[calc(100%-1rem)] -translate-x-1/2 gap-1.5 rounded-full shadow-md">
          <ArrowDown size={14} className="shrink-0" /><span className="min-w-0 truncate">New content below</span>
        </Button>
      )}
    </div>
    </ActionsContext.Provider>
    </KeptContext.Provider>
    </ImageResolverContext.Provider>
  );
}

const SectionView = memo(function SectionView({ section, first, agent, live, last, whole, openLink }: {
  section: Section; first: boolean; agent: AgentInfo; live: boolean; last: boolean; openLink: OpenLink;
  /** All its steps, however many. */
  whole: boolean;
}) {
  // A section with many steps shows its last ones; the earlier ones open with a click.
  const [start, setStart] = useState(() => Math.max(0, section.items.length - SECTION_STEPS));
  if (whole && start > 0) setStart(0);
  const blocks = useMemo(() => groupSteps(section.items.slice(start)), [section.items, start]);
  const answer = useMemo(() => section.items.filter((item): item is Answer => item.kind === "agent" && item.text.trim() !== "").pop(), [section.items]);
  return (
    <section className={`comp-agent-chat-section ${first ? "" : "mt-6"}`} data-section-id={section.id}>
      {section.prompt && <PromptBubble item={section.prompt} openLink={openLink} />}
      <div className="comp-agent-chat-section__answer group/message">
      {start > 0 && (
        <button type="button" className="comp-agent-chat-section__more mt-4 flex items-center gap-1.5 opacity-70 hover:opacity-100"
          onClick={() => setStart((s) => Math.max(0, s - SECTION_STEPS))}>
          <ChevronRight size={14} />Show {Math.min(start, SECTION_STEPS)} earlier steps
        </button>
      )}
      {blocks.map((block, i) => {
        const isLast = i === blocks.length - 1;
        const prev = i === 0 ? null : blocks[i - 1];
        const tight = prev && isStepBlock(prev) && isStepBlock(block);
        const gap = i === 0 && start === 0 ? (section.prompt ? "mt-1" : "") : tight ? "mt-1" : "mt-4";
        return block.type === "run" ? (
          <div key={block.id} className={`comp-agent-chat-section__step ${gap}`}>
            <RunView items={block.items} live={live && isLast} openLink={openLink} />
          </div>
        ) : (
          <div key={block.item.id} className={`comp-agent-chat-section__step ${gap}`}>
            <StepView item={block.item} agent={agent} live={live && isLast} openLink={openLink} />
          </div>
        );
      })}
      {answer && !live && <MessageActions text={answer.text} at={answer.at} name="answer" always={last} sectionId={section.prompt ? section.id : undefined} />}
      </div>
    </section>
  );
}, (a, b) => a.section.prompt === b.section.prompt && sameItems(a.section.items, b.section.items)
  && a.first === b.first && a.live === b.live && a.last === b.last && a.whole === b.whole && a.agent === b.agent && a.openLink === b.openLink);

type Answer = Extract<ChatItem, { kind: "agent" }>;

/** By section: the cursor a copy up to its answer ends at, and the one that goes back to before its prompt. */
function cursorPlaces(items: readonly ChatItem[], sections: readonly Section[], cursors: readonly Cursor[]) {
  const forkAt = new Map<string, string>(), rewindAt = new Map<string, string>();
  if (cursors.length) {
    const byStart = new Map(sections.map((section, i) => [section.id, i]));
    for (const cursor of cursors) {
      const end = cursorEnd(items, cursor);
      if (end < 0) continue;
      const next = end < items.length ? byStart.get(items[end]!.id) : sections.length;
      if (next === undefined) continue;
      if (cursor.fork && sections[next - 1]) forkAt.set(sections[next - 1]!.id, cursor.id);
      if (cursor.rewind && sections[next]) rewindAt.set(sections[next]!.id, cursor.id);
    }
  }
  return { forkAt, rewindAt };
}

/** Where a chapter begins: its name over the prompt. */
function ChapterLine({ title, first, onRemove }: { title: string; first: boolean; onRemove: () => void }) {
  return (
    <div className={`comp-agent-chat-chapter mb-4 flex items-center gap-2 border-b border-border pb-1.5 ${first ? "" : "mt-8"}`}>
      <Pin size={14} className="shrink-0" />
      <h3 className="comp-agent-chat-chapter__title min-w-0 flex-1 truncate font-semibold">{title}</h3>
      <ActionButton icon={PinOff} label="Unpin chapter" onClick={onRemove} />
    </div>
  );
}

function ActionButton({ icon: Icon, label, onClick, on, busy, disabled }: { icon: LucideIcon; label: string; onClick: () => void; on?: boolean; busy?: boolean; disabled?: boolean }) {
  return (
    <button type="button" className={`comp-agent-chat-actions__button flex size-6 shrink-0 items-center justify-center rounded hover:bg-foreground/10 disabled:opacity-70 ${on ? "" : "opacity-70 hover:opacity-100"}`}
      aria-label={label} title={label} aria-pressed={on} aria-busy={busy || undefined} disabled={disabled} onClick={onClick}>
      {busy ? <Spinner size={13} /> : <Icon size={14} />}
    </button>
  );
}

/**
 * Under a sent message or a finished answer: copy it, and when it was. Shown
 * while the pointer or the focus is on it; the last answer always shows it. An
 * answer can be pinned as a chapter. The last one can be forked or asked about
 * in a side chat when the provider copies conversations; an earlier one, and
 * going back to before a prompt, only where the provider gave a cursor.
 */
function MessageActions({ text, at, name, always = false, sectionId }: { text: string; at?: number; name: "message" | "answer"; always?: boolean; sectionId?: string }) {
  const { onFork, onSideChat, onRewind, busy, pinned, onPin, forkAt, rewindAt } = useContext(ActionsContext);
  const cut = always ? undefined : sectionId && forkAt.get(sectionId);
  const canCopy = name === "answer" && (always || !!cut);
  const back = name === "message" && sectionId ? rewindAt.get(sectionId) : undefined;
  const isPinned = !!sectionId && pinned.has(sectionId);
  return (
    <div className={`comp-agent-chat-actions comp-agent-chat-actions--${name} mt-1 flex min-h-6 flex-wrap items-center gap-1.5 ${always ? "" : "invisible group-focus-within/message:visible group-hover/message:visible"}`}>
      {text.trim() && <CopyButton value={text.trim()} title={`Copy ${name}`} className="comp-agent-chat-actions__copy" />}
      {back && onRewind && <ActionButton icon={RotateCcw} label="Rewind to here" onClick={() => onRewind(back, text)} />}
      {canCopy && onFork && <ActionButton icon={Split} label={cut ? "Fork from here" : "Fork into a new chat"} busy={always && busy === "fork"} disabled={!!busy} onClick={() => onFork(cut || undefined)} />}
      {name === "answer" && sectionId && onPin && <ActionButton icon={isPinned ? PinOff : Pin} label={isPinned ? "Unpin chapter" : "Pin as chapter"} on={isPinned} onClick={() => onPin(sectionId)} />}
      {canCopy && onSideChat && <ActionButton icon={MessagesSquare} label="Ask in a side chat" busy={always && busy === "side"} disabled={!!busy} onClick={() => onSideChat(cut || undefined)} />}
      {at !== undefined && <MessageTime at={at} />}
    </div>
  );
}

function MessageTime({ at }: { at: number }) {
  const text = useAgo(at);
  return <time className="comp-agent-chat-actions__time opacity-70" dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()}>{text}</time>;
}

function isStepBlock(block: Block): boolean {
  return block.type === "run" || isStep(block.item);
}

/**
 * A run of thinking and tool rows, folded into one row ("Worked · 12 steps").
 * Opening it lists every step as its own row, which opens as before. Images
 * and HTML files the steps produced stay visible below the row.
 */
const RunView = memo(function RunView({ items, live, openLink }: { items: ChatItem[]; live: boolean; openLink: OpenLink }) {
  const [open, setOpen] = useState(false);
  const running = live || items.some(toolOpen);
  const failed = items.filter((item) => item.kind === "tool" && item.status === "failed").length;
  const interrupted = !running && items.some((item) => item.kind === "tool" && item.status === "interrupted");
  const tools = items.filter((item): item is Extract<ChatItem, { kind: "tool" }> => item.kind === "tool");
  return (
    <div className="comp-agent-chat-item comp-agent-chat-item--run" data-rp-id={items[0].id} data-rp-type="agent-chat.steps" data-rp-label={`${items.length} steps`}>
      <Toggle open={open} onClick={() => setOpen((o) => !o)}>
        <ListChecks size={14} className="shrink-0" />
        <span className="comp-agent-chat-item__label min-w-0 truncate">{running ? "Working" : "Worked"} · {items.length} steps</span>
        <span className="comp-agent-chat-item__kinds min-w-0 shrink-[999] truncate">{stepSummary(items)}</span>
        {running && <Spinner size={12} />}
        {failed > 0 && <span className="comp-agent-chat-item__failed min-w-0 truncate text-destructive">{failed} failed</span>}
        {interrupted && <span className="comp-agent-chat-item__interrupted min-w-0 truncate">Interrupted</span>}
      </Toggle>
      {open && (
        <div className="comp-agent-chat-item__steps mt-1 space-y-1 border-l-2 border-border pl-3">
          {items.map((item, i) => (
            <StepView key={item.id} item={item} live={live && i === items.length - 1} openLink={openLink} bare />
          ))}
        </div>
      )}
      <ToolOutputs tools={tools} openLink={openLink} />
    </div>
  );
});

/** What a provider's own sub-agent did, step by step, as far as its provider told. */
export function AgentSteps({ item, transcript, openLink }: { item: AgentItem; transcript: Transcript; openLink: OpenLink }) {
  const blocks = groupSteps(transcript.steps[item.toolCallId] ?? []);
  if (!blocks.length) return null;
  return (
    <div className="comp-temp-agent__steps flex flex-col gap-2">
      {blocks.map((block) => (block.type === "run"
        ? <RunView key={block.id} items={block.items} live={false} openLink={openLink} />
        : <StepView key={block.item.id} item={block.item} live={false} openLink={openLink} />))}
    </div>
  );
}

/** What the person or a calling chat wrote, apart from what was put around it: who the agent is, which chat asked, what agents reported. */
function PromptBubble({ item, openLink }: { item: Extract<ChatItem, { kind: "user" }>; openLink: OpenLink }) {
  const { identity, guide, request, reported, text } = useMemo(() => {
    const { identity, rest: said } = splitIdentity(item.text);
    const { guide, rest } = splitGuide(said);
    const request = splitRequest(rest);
    const reported = request ? null : splitReports(rest);
    return { identity, guide, request, reported, text: request?.text ?? reported?.text ?? rest };
  }, [item.text]);
  const images = item.attachments?.filter((a) => a.kind === "image" && a.dataUrl) ?? [];
  const files = item.attachments?.filter((a) => !(a.kind === "image" && a.dataUrl)) ?? [];
  const { contexts, rest } = useMemo(() => splitContext(text), [text]);
  const bubble = (
    <div className="comp-agent-chat-item comp-agent-chat-item--user group/message flex flex-col items-end gap-1.5"
      data-rp-id={item.id} data-rp-type="agent-chat.message" data-rp-label={(rest || text).slice(0, 80)}>
      {request && <span className="comp-agent-chat-item__asked max-w-[80%] truncate opacity-70">Asked from {request.from || "another chat"}</span>}
      {contexts.length > 0 && (
        <div className="comp-agent-chat-thread__contexts flex max-w-[80%] flex-wrap justify-end gap-1.5">
          {contexts.map((c) => (
            <span key={c.rpid} className="comp-agent-chat-thread__context-chip flex h-10 max-w-[min(16rem,100%)] min-w-0 items-center gap-1.5 rounded-lg border border-border px-2"
              data-rp-id={c.rpid} data-rp-type="agent-chat.context" data-rp-label={c.title} title={c.line}>
              <Link2 size={14} className="comp-agent-chat-thread__context-kind shrink-0 opacity-70" aria-hidden />
              <span className="comp-agent-chat-thread__context-title truncate">{c.title}</span>
            </span>
          ))}
        </div>
      )}
      {images.length > 0 && (
        <div className="comp-agent-chat-item__attachments flex max-w-[80%] flex-wrap justify-end gap-1.5">
          {images.map((a) => (
            <ImageView key={a.id} src={a.dataUrl!} alt={a.name} className="comp-agent-chat-item__thumb h-24 w-auto max-w-[min(15rem,100%)] rounded-lg border border-border object-cover" />
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className="comp-agent-chat-item__files flex max-w-[80%] flex-wrap justify-end gap-1.5">
          {files.map((a) => (
            <span key={a.id} className="comp-agent-chat-item__file flex max-w-[min(15rem,100%)] min-w-0 items-center gap-1 rounded-md border border-border px-2 py-0.5" title={a.name}>
              <Paperclip size={12} className="shrink-0" /><span className="truncate">{a.name}</span>
            </span>
          ))}
        </div>
      )}
      {rest && <div className="comp-agent-chat-item__text max-w-[80%] whitespace-pre-wrap wrap-anywhere rounded-2xl bg-foreground/5 px-3.5 py-2"><MentionText text={rest} /></div>}
      <MessageActions text={rest || text} at={item.at} name="message" sectionId={item.id} />
    </div>
  );
  if (!identity && !guide && !reported) return bubble;
  return (
    <>
      {identity && <ToldRow label="Instructions given to this agent" text={identity} />}
      {guide && <ToldRow label="How to call agents, given to this chat" text={guide} />}
      {text || !reported ? bubble : null}
      {reported && <ReportCards reports={reported.reports} text={(id, value) => <Markdown id={`${item.id}:${id}`} text={value} openLink={openLink} />} />}
    </>
  );
}

/** What was put in front of a message for the provider. */
function ToldRow({ label, text }: { label: string; text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="comp-agent-chat-item comp-agent-chat-item--identity mb-3">
      <Toggle open={open} onClick={() => setOpen((o) => !o)}><Bot size={14} className="shrink-0" /><span className="comp-agent-chat-item__label">{label}</span></Toggle>
      {open && <div className="comp-agent-chat-item__body mt-1 max-h-80 overflow-y-auto whitespace-pre-wrap wrap-anywhere border-l-2 border-border pl-3 opacity-70">{text}</div>}
    </div>
  );
}

/** An image of the chat; a click shows it large in a dialog. */
function ImageView({ src, alt, className }: { src: string; alt: string; className: string }) {
  const [big, setBig] = useState(false);
  return (
    <>
      <button type="button" className="comp-agent-chat-image block" aria-label={`Enlarge ${alt}`} onClick={() => setBig(true)}>
        <img src={src} alt={alt} loading="lazy" decoding="async" className={className} />
      </button>
      <ImageModal image={big ? { src, name: alt } : null} onClose={() => setBig(false)} />
    </>
  );
}

/** A data: or own-file address for an image block; null for an address the page may not load. */
function imageSrc(image: ImageRef): string | null {
  if (!/^image\//i.test(image.mimeType)) return null;
  if (image.data) return `data:${image.mimeType};base64,${image.data}`;
  if (image.uri && /^data:image\//i.test(image.uri)) return image.uri;
  return null;
}

function ImageGallery({ images, openLink }: { images: ImageRef[]; openLink: OpenLink }) {
  return (
    <div className="comp-agent-chat-gallery flex flex-wrap gap-2">
      {images.map((image, i) => {
        const src = imageSrc(image);
        if (src) return <ImageView key={i} src={src} alt={`Image ${i + 1}`} className="comp-agent-chat-gallery__img block h-auto max-h-80 w-auto max-w-full rounded-lg border border-border" />;
        if (image.uri && /^https?:\/\//i.test(image.uri)) {
          return (
            <button key={i} type="button" className="comp-agent-chat-gallery__link flex items-center gap-1 underline underline-offset-2" onClick={() => openLink(image.uri!)}>
              <ImageIcon size={14} />{image.uri}
            </button>
          );
        }
        return null;
      })}
    </div>
  );
}

/** What tool calls produced that stays in view while their rows are folded: images, and HTML files to preview. */
function ToolOutputs({ tools, openLink }: { tools: Extract<ChatItem, { kind: "tool" }>[]; openLink: OpenLink }) {
  const images = tools.flatMap((tool) => tool.images ?? []);
  const pages = new Map<string, string>();
  for (const tool of tools) for (const diff of tool.diffs) if (/\.html?$/i.test(diff.path) && diff.newText.trim()) pages.set(diff.path, diff.newText);
  if (!images.length && !pages.size) return null;
  return (
    <div className="comp-agent-chat-item__outputs mt-2 space-y-2">
      {images.length > 0 && <ImageGallery images={images} openLink={openLink} />}
      {[...pages].map(([path, html]) => <HtmlCard key={path} id={`${tools[0].id}:${path}`} label={path.split(/[\\/]/).pop() || path} html={html} />)}
    </div>
  );
}

const StepView = memo(function StepView({ item, live, openLink, bare = false }: {
  item: ChatItem; agent?: AgentInfo; live: boolean; openLink: OpenLink;
  /** Inside an opened run: the run shows the step's images and HTML files already. */
  bare?: boolean;
}) {
  switch (item.kind) {
    case "user":
      return <PromptBubble item={item} openLink={openLink} />;
    case "agent":
      return (
        <div className="comp-agent-chat-item comp-agent-chat-item--agent min-w-0"
          data-rp-id={item.id} data-rp-type="agent-chat.message" data-rp-label={item.text.slice(0, 80)}>
          <Markdown id={item.id} text={item.text} live={live} openLink={openLink} />
        </div>
      );
    case "image":
      return <div className="comp-agent-chat-item comp-agent-chat-item--image"><ImageGallery images={item.images} openLink={openLink} /></div>;
    case "thought":
      return <ThoughtRow item={item} live={live} openLink={openLink} />;
    case "tool":
      if (isAgent(item)) return <TempCard item={item} />;
      return (
        <>
          <ToolRow item={item} />
          {!bare && <ToolOutputs tools={[item]} openLink={openLink} />}
        </>
      );
    case "plan":
      return (
        <ol className="comp-agent-chat-item comp-agent-chat-item--plan list-decimal pl-6">
          {item.entries.map((entry, i) => <li key={i} className={entry.status === "completed" ? "line-through opacity-70" : ""}>{entry.content}</li>)}
        </ol>
      );
    case "notice":
      return <div className={`comp-agent-chat-item comp-agent-chat-item--notice ${item.tone === "error" ? "text-destructive" : "opacity-70"}`} role={item.tone === "error" ? "alert" : "status"}>{item.text}</div>;
  }
});

function Toggle({ open, onClick, children, className = "" }: { open: boolean; onClick: () => void; children: ReactNode; className?: string }) {
  return (
    <button type="button" aria-expanded={open} onClick={onClick}
      className={`comp-agent-chat-item__toggle flex w-full min-w-0 items-center gap-1.5 text-left opacity-70 hover:opacity-100 ${className}`}>
      {children}
      <ChevronRight size={14} className={`comp-agent-chat-item__chevron shrink-0 ${open ? "rotate-90" : ""}`} />
    </button>
  );
}

function ThoughtRow({ item, live, openLink }: { item: Extract<ChatItem, { kind: "thought" }>; live: boolean; openLink: OpenLink }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="comp-agent-chat-item comp-agent-chat-item--thought">
      <Toggle open={open} onClick={() => setOpen((o) => !o)}>
        <Brain size={14} className="shrink-0" />
        <span className="comp-agent-chat-item__label">{live ? "Thinking" : "Thought"}</span>
        {live && <Spinner size={12} />}
      </Toggle>
      {open && (
        <div className="comp-agent-chat-item__body mt-1 border-l-2 border-border pl-3 opacity-70">
          <Markdown id={item.id} text={item.text} live={live} openLink={openLink} />
        </div>
      )}
    </div>
  );
}

const TOOL_ICONS: Record<string, LucideIcon> = {
  read: FileText, edit: FilePen, delete: Trash2, move: ArrowRightLeft, search: Search,
  execute: SquareTerminal, think: Brain, fetch: Globe,
};

function ToolRow({ item }: { item: Extract<ChatItem, { kind: "tool" }> }) {
  const [open, setOpen] = useState(false);
  const Icon = TOOL_ICONS[item.toolKind] ?? Wrench;
  const running = toolOpen(item);
  const failed = item.status === "failed";
  const hasBody = Boolean(item.text) || item.diffs.length > 0 || item.locations.length > 0;
  const head = (
    <>
      <Icon size={14} className="shrink-0" />
      <span className="comp-agent-chat-item__title min-w-0 truncate">{item.title}</span>
      {running && <Spinner size={12} />}
      {failed && <span className="comp-agent-chat-item__failed min-w-0 truncate text-destructive">Failed</span>}
      {item.status === "interrupted" && <span className="comp-agent-chat-item__interrupted min-w-0 truncate">Interrupted</span>}
    </>
  );
  return (
    <div className="comp-agent-chat-item comp-agent-chat-item--tool min-w-0"
      data-rp-id={item.toolCallId} data-rp-type="agent-chat.tool-call" data-rp-label={item.title}>
      {hasBody
        ? <Toggle open={open} onClick={() => setOpen((o) => !o)}>{head}</Toggle>
        : <div className="comp-agent-chat-item__toggle flex min-w-0 items-center gap-1.5 opacity-70">{head}</div>}
      {open && hasBody && <ToolBody item={item} />}
    </div>
  );
}

function ToolBody({ item }: { item: Extract<ChatItem, { kind: "tool" }> }) {
  const [all, setAll] = useState(false);
  const long = item.text.length > TOOL_TEXT_LIMIT;
  const text = long && !all ? item.text.slice(0, TOOL_TEXT_LIMIT) : item.text;
  return (
    <div className="comp-agent-chat-item__body mt-1 space-y-2 border-l-2 border-border pl-3">
      {item.locations.length > 0 && <div className="comp-agent-chat-item__locations break-all opacity-70">{item.locations.join(", ")}</div>}
      {item.text && (
        <div className="comp-agent-chat-item__output max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-foreground/5 p-2">
          {text}
          {long && !all && (
            <button type="button" className="comp-agent-chat-item__all mt-2 block underline underline-offset-2" onClick={() => setAll(true)}>
              Show all ({item.text.length.toLocaleString()} characters)
            </button>
          )}
        </div>
      )}
      {item.diffs.map((diff) => (
        <div key={diff.path} className="comp-agent-chat-item__diff">
          <div className="opacity-70">{diff.path}</div>
          {diff.oldText && <div className="comp-agent-chat-item__old max-h-60 overflow-auto whitespace-pre-wrap break-words bg-red-500/10 p-2">{diff.oldText}</div>}
          <div className="comp-agent-chat-item__new max-h-60 overflow-auto whitespace-pre-wrap break-words bg-green-500/10 p-2">{diff.newText}</div>
        </div>
      ))}
    </div>
  );
}
