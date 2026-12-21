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
 * - Agent replies are Markdown (MarkdownViewer: no raw HTML); links open
 *   through the host.
 */
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, MarkdownViewer } from "@rightplace/ui";
import {
  AppWindow, ArrowDown, ArrowRightLeft, Brain, ChevronRight, FilePen, FileText, Globe, Image as ImageIcon, Link2, ListChecks, Paperclip, Search,
  SquareTerminal, Trash2, Wrench, type LucideIcon,
} from "lucide-react";
import type { AgentInfo } from "./acp/session.js";
import type { ChatItem, ImageRef } from "./acp/transcript.js";
import { groupSections, groupSteps, htmlBlocks, initialHidden, isStep, sameItems, stepSummary, type Block, type Section } from "./acp/sections.js";
import { Spinner } from "./Spinner.js";
import { splitContext } from "./acp/contextLines.js";
import { ImageResolverContext, isRemoteImageAddress, resolveOnce, settledImage, type ResolveImage } from "./remoteImages.js";

/** A chat opens with its last sections, until they hold this many items. */
const INITIAL_ITEMS = 40;
/** Earlier sections load when the view is this close to the top. */
const LOAD_EDGE_PX = 400;
/** A section shows at most this many of its steps at first; the rest open with a click. */
const SECTION_STEPS = 60;
/** Tool output longer than this shows its start, with a button for the rest. */
const TOOL_TEXT_LIMIT = 20_000;

type OpenLink = (href: string) => void;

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
}

export function Thread({ items, agent, live, followKey, footer, openLink, resolveImage = null }: ThreadProps) {
  const sections = useMemo(() => groupSections(items), [items]);
  const [hidden, setHidden] = useState(() => initialHidden(sections, INITIAL_ITEMS));
  const [hasNew, setHasNew] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const anchor = useRef<{ height: number; top: number } | null>(null);
  const jumpTo = useRef<string | null>(null);
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;

  const toBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    // scrollHeight is past the end; the browser clamps it to the exact bottom.
    el.scrollTop = el.scrollHeight;
    atBottom.current = true;
  }, []);

  const loadEarlier = useCallback(() => {
    const el = scrollRef.current;
    if (!el || hiddenRef.current === 0 || anchor.current) return;
    anchor.current = { height: el.scrollHeight, top: el.scrollTop };
    setHidden((h) => Math.max(0, h - 1));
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
  }, [hidden, loadEarlier]);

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
    if (atBottom.current) {
      const target = initialHidden(sections, INITIAL_ITEMS);
      if (target > hiddenRef.current) setHidden(target);
      toBottom();
    } else if (grew) {
      setHasNew(true);
    }
  }, [sections, followKey, toBottom]);

  // Content that grows on its own (a row opened at the bottom, a table laid
  // out) keeps the bottom in view while the view is there.
  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => { if (atBottom.current) toBottom(); });
    observer.observe(content);
    return () => observer.disconnect();
  }, [toBottom]);

  const frame = useRef(0);
  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 2;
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
  }, [loadEarlier]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  // Scrolling up with the wheel stops following at once, before the next frame lands new content.
  const onWheel = useCallback((event: React.WheelEvent) => {
    if (event.deltaY < 0) atBottom.current = false;
  }, []);

  const jumpToBottom = useCallback(() => {
    setHasNew(false);
    atBottom.current = true;
    const target = initialHidden(sections, INITIAL_ITEMS);
    if (target > hiddenRef.current) setHidden(target);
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

  const shown = sections.slice(hidden);
  const lastIndex = sections.length - 1;
  const prompts = sections.map((section, index) => ({ section, index })).filter((entry) => entry.section.prompt);

  return (
    <ImageResolverContext.Provider value={resolveImage}>
    <div className="comp-agent-chat-thread relative min-h-0 flex-1">
      <div ref={scrollRef} onScroll={onScroll} onWheel={onWheel}
        className={`comp-agent-chat-thread__scroll absolute inset-0 overflow-y-auto pt-6 pr-4 pb-4 [overflow-anchor:none] ${prompts.length > 1 ? "pl-9" : "pl-4"}`}>
        <div ref={contentRef} className="comp-agent-chat-thread__column mx-auto w-full max-w-4xl">
          {hidden > 0 && (
            <div className="comp-agent-chat-thread__earlier flex justify-center pb-4">
              <Button variant="ghost" size="sm" className="comp-agent-chat-thread__earlier-button opacity-70" onClick={loadEarlier}>
                Show earlier messages
              </Button>
            </div>
          )}
          {shown.map((section, offset) => {
            const index = hidden + offset;
            return (
              <SectionView key={section.id} section={section} first={offset === 0} agent={agent}
                live={live && index === lastIndex} openLink={openLink} />
            );
          })}
          {footer && <div className="comp-agent-chat-thread__footer mt-4 space-y-4">{footer}</div>}
        </div>
      </div>
      {prompts.length > 1 && (
        <nav className="comp-agent-chat-thread__rail absolute top-1/2 left-2 flex max-h-[80%] -translate-y-1/2 flex-col items-start gap-1 overflow-hidden py-1" aria-label="Prompts">
          {prompts.map(({ section, index }) => {
            const active = section.id === (activeId ?? sections[lastIndex]?.id);
            const prompt = splitContext(section.prompt!.text);
            const label = (prompt.rest.trim() || prompt.contexts.map((c) => c.title).join(", ")).split("\n")[0].slice(0, 120);
            return (
              <button key={section.id} type="button" title={label} aria-label={label} aria-current={active ? "true" : undefined}
                className="comp-agent-chat-thread__tick flex h-2 w-5 shrink-0 items-center justify-start"
                data-rp-id={section.id} data-rp-type="agent-chat.prompt" data-rp-label={label}
                onClick={() => jumpToSection(index)}>
                <span className={`block h-0.5 rounded-full ${active ? "w-4 bg-foreground" : "w-2.5 bg-muted-foreground hover:w-4 hover:bg-foreground"}`} />
              </button>
            );
          })}
        </nav>
      )}
      {hasNew && (
        <Button size="sm" variant="secondary" onClick={jumpToBottom}
          className="comp-agent-chat-thread__new absolute bottom-3 left-1/2 -translate-x-1/2 gap-1.5 rounded-full shadow-md">
          <ArrowDown size={14} />New content below
        </Button>
      )}
    </div>
    </ImageResolverContext.Provider>
  );
}

const SectionView = memo(function SectionView({ section, first, agent, live, openLink }: {
  section: Section; first: boolean; agent: AgentInfo; live: boolean; openLink: OpenLink;
}) {
  // A section with many steps shows its last ones; the earlier ones open with a click.
  const [start, setStart] = useState(() => Math.max(0, section.items.length - SECTION_STEPS));
  const blocks = useMemo(() => groupSteps(section.items.slice(start)), [section.items, start]);
  return (
    <section className={`comp-agent-chat-section ${first ? "" : "mt-6"}`} data-section-id={section.id}>
      {section.prompt && <PromptBubble item={section.prompt} />}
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
        const gap = i === 0 && !section.prompt && start === 0 ? "" : tight ? "mt-1" : "mt-4";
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
    </section>
  );
}, (a, b) => a.section.prompt === b.section.prompt && sameItems(a.section.items, b.section.items)
  && a.first === b.first && a.live === b.live && a.agent === b.agent && a.openLink === b.openLink);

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
  const running = live || items.some((item) => item.kind === "tool" && (item.status === "pending" || item.status === "in_progress"));
  const failed = items.filter((item) => item.kind === "tool" && item.status === "failed").length;
  const tools = items.filter((item): item is Extract<ChatItem, { kind: "tool" }> => item.kind === "tool");
  return (
    <div className="comp-agent-chat-item comp-agent-chat-item--run" data-rp-id={items[0].id} data-rp-type="agent-chat.steps" data-rp-label={`${items.length} steps`}>
      <Toggle open={open} onClick={() => setOpen((o) => !o)}>
        <ListChecks size={14} className="shrink-0" />
        <span className="comp-agent-chat-item__label shrink-0">{running ? "Working" : "Worked"} · {items.length} steps</span>
        <span className="comp-agent-chat-item__kinds min-w-0 truncate">{stepSummary(items)}</span>
        {running && <Spinner size={12} />}
        {failed > 0 && <span className="comp-agent-chat-item__failed shrink-0 text-destructive">{failed} failed</span>}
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

function PromptBubble({ item }: { item: Extract<ChatItem, { kind: "user" }> }) {
  const images = item.attachments?.filter((a) => a.kind === "image" && a.dataUrl) ?? [];
  const files = item.attachments?.filter((a) => !(a.kind === "image" && a.dataUrl)) ?? [];
  const { contexts, rest } = useMemo(() => splitContext(item.text), [item.text]);
  return (
    <div className="comp-agent-chat-item comp-agent-chat-item--user flex flex-col items-end gap-1.5"
      data-rp-id={item.id} data-rp-type="agent-chat.message" data-rp-label={(rest || item.text).slice(0, 80)}>
      {contexts.length > 0 && (
        <div className="comp-agent-chat-thread__contexts flex max-w-[80%] flex-wrap justify-end gap-1.5">
          {contexts.map((c) => (
            <span key={c.rpid} className="comp-agent-chat-thread__context-chip flex h-10 max-w-64 items-center gap-1.5 rounded-lg border border-border px-2"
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
            <ImageView key={a.id} src={a.dataUrl!} alt={a.name} className="comp-agent-chat-item__thumb h-24 w-auto max-w-60 rounded-lg border border-border object-cover" />
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className="comp-agent-chat-item__files flex max-w-[80%] flex-wrap justify-end gap-1.5">
          {files.map((a) => (
            <span key={a.id} className="comp-agent-chat-item__file flex max-w-60 items-center gap-1 rounded-md border border-border px-2 py-0.5" title={a.name}>
              <Paperclip size={12} className="shrink-0" /><span className="truncate">{a.name}</span>
            </span>
          ))}
        </div>
      )}
      {rest && <div className="comp-agent-chat-item__text max-w-[80%] whitespace-pre-wrap break-words rounded-2xl bg-foreground/5 px-3.5 py-2">{rest}</div>}
    </div>
  );
}

/** An image of the chat; a click shows it at full width, another click shrinks it back. */
function ImageView({ src, alt, className }: { src: string; alt: string; className: string }) {
  const [big, setBig] = useState(false);
  return (
    <button type="button" className="comp-agent-chat-image block" aria-label={big ? `Shrink ${alt}` : `Enlarge ${alt}`} onClick={() => setBig((b) => !b)}>
      <img src={src} alt={alt} loading="lazy" decoding="async"
        className={big ? "comp-agent-chat-image__img block h-auto max-h-[70vh] w-auto max-w-full rounded-lg border border-border" : className} />
    </button>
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
      {[...pages].map(([path, html]) => <HtmlPreview key={path} label={path.split(/[\\/]/).pop() || path} html={html} />)}
    </div>
  );
}

/**
 * A preview of HTML the agent produced, in Core's isolated preview page
 * (public/_rp-html-preview.html): a frame sandboxed without same-origin, so
 * its scripts cannot reach this page, with no network, frames or forms. It
 * is the one frame an Applet page may open (rpFramePolicy frame-src).
 */
export function HtmlPreview({ label, html }: { label: string; html: string }) {
  const [open, setOpen] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    if (!open) return;
    const onMessage = (event: MessageEvent) => {
      const target = frame.current?.contentWindow;
      if (!target || event.source !== target) return;
      if ((event.data as { type?: string } | null)?.type === "rp-html-preview:ready") {
        target.postMessage({ type: "rp-html-preview:render", html }, "*");
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [open, html]);
  return (
    <div className="comp-agent-chat-preview">
      <Toggle open={open} onClick={() => setOpen((o) => !o)}>
        <AppWindow size={14} className="shrink-0" />
        <span className="comp-agent-chat-preview__label min-w-0 truncate">Preview {label}</span>
      </Toggle>
      {open && (
        <iframe ref={frame} title={`Preview of ${label}`} sandbox="allow-scripts"
          src={new URL("/_rp-html-preview.html", window.location.href).href}
          className="comp-agent-chat-preview__frame mt-1 block h-[28rem] w-full resize-y rounded-lg border border-border bg-white" />
      )}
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
      return <PromptBubble item={item} />;
    case "agent":
      return (
        <div className="comp-agent-chat-item comp-agent-chat-item--agent min-w-0 break-words"
          data-rp-id={item.id} data-rp-type="agent-chat.message" data-rp-label={item.text.slice(0, 80)}>
          <Markdown text={item.text} openLink={openLink} />
          <AgentHtml text={item.text} />
        </div>
      );
    case "image":
      return <div className="comp-agent-chat-item comp-agent-chat-item--image"><ImageGallery images={item.images} openLink={openLink} /></div>;
    case "thought":
      return <ThoughtRow item={item} live={live} openLink={openLink} />;
    case "tool":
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

/** One preview per complete html code block of a reply. */
function AgentHtml({ text }: { text: string }) {
  const blocks = useMemo(() => (text.includes("```") ? htmlBlocks(text) : []), [text]);
  if (!blocks.length) return null;
  return (
    <div className="comp-agent-chat-item__previews mt-2 space-y-1">
      {blocks.map((html, i) => <HtmlPreview key={i} label={blocks.length > 1 ? `HTML ${i + 1}` : "HTML"} html={html} />)}
    </div>
  );
}

/**
 * Draws a reply's remote images from Core's copy (remoteImages.ts). The
 * Markdown renderer keeps only http(s) image addresses, so the rendered
 * <img> is pointed at Core's rpresource address once Core has it; until then,
 * and when Core refuses, it shows its alt text, and a refused image's address
 * is listed under the reply as a link.
 */
function useRemoteImages(root: React.RefObject<HTMLElement | null>): string[] {
  const resolve = useContext(ImageResolverContext);
  const [, setTick] = useState(0);
  const [failed, setFailed] = useState<string[]>([]);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || !resolve) return;
    let live = true;
    for (const img of element.querySelectorAll<HTMLImageElement>("img")) {
      const src = img.dataset.rpRemote ?? img.getAttribute("src") ?? "";
      if (!isRemoteImageAddress(src)) continue;
      img.dataset.rpRemote = src;
      const settled = settledImage(src);
      if (settled) {
        if (img.getAttribute("src") !== settled) img.setAttribute("src", settled);
      } else if (settled === null) {
        setFailed((prev) => (prev.includes(src) ? prev : [...prev, src]));
      } else {
        void resolveOnce(src, resolve).then(() => { if (live) setTick((t) => t + 1); });
      }
    }
    return () => { live = false; };
  });
  return failed;
}

/** Markdown with the page's own font size; links go to the host (http and https only). */
export const Markdown = memo(function Markdown({ text, openLink }: { text: string; openLink: OpenLink }) {
  const root = useRef<HTMLDivElement>(null);
  const failed = useRemoteImages(root);
  return (
    <div ref={root} className="comp-agent-chat-markdown-box">
      <MarkdownViewer markdown={text} onOpenLink={openLink} className="comp-agent-chat-markdown text-[length:inherit] [&_code]:[font-family:inherit] [&_pre]:[font-family:inherit] [&_img]:inline-block [&_img]:max-h-80 [&_img]:max-w-full [&_img]:rounded-lg" />
      {failed.length > 0 && (
        <div className="comp-agent-chat-markdown__failed mt-1 space-y-0.5 opacity-70">
          {failed.map((url) => (
            <button key={url} type="button" className="comp-agent-chat-markdown__failed-link block max-w-full truncate text-left underline underline-offset-2"
              title={url} onClick={() => openLink(url)}>
              Image not shown: {url}
            </button>
          ))}
        </div>
      )}
    </div>
  );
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
          <Markdown text={item.text} openLink={openLink} />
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
  const running = item.status === "pending" || item.status === "in_progress";
  const failed = item.status === "failed";
  const hasBody = Boolean(item.text) || item.diffs.length > 0 || item.locations.length > 0;
  const head = (
    <>
      <Icon size={14} className="shrink-0" />
      <span className="comp-agent-chat-item__title min-w-0 truncate">{item.title}</span>
      {running && <Spinner size={12} />}
      {failed && <span className="comp-agent-chat-item__failed shrink-0 text-destructive">Failed</span>}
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
