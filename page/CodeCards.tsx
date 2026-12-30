/**
 * The code in a chat.
 *
 * - HtmlCard: one card for HTML the agent wrote. An eye and a code switch
 *   replace each other in the same place; the eye (the preview) comes first.
 * - CodeCard: any other code block, one row until it is opened.
 *
 * The code view is the shared CodeEditor (Monaco), loaded the first time a
 * block is opened, so a chat without open code does not load it. What the
 * person opened or switched, and the heights, are kept per block (KeptContext)
 * while the section it is in is scrolled away.
 */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode, type RefObject } from "react";
import * as RightPlaceUI from "@rightplace/ui";
import { Button, CopyButton, SegmentedToggle, type FindSurface, type SurfaceMark } from "@rightplace/ui";
import type { CodeEditorProps } from "@rightplace/code-editor";
import { ChevronRight, Code, Eye, Globe, Play } from "lucide-react";
import { codeSummary, editorLanguage, PREVIEW_BLOCKED, PREVIEW_HEIGHT, previewDocument } from "./acp/codeBlocks.js";
import { AppearanceContext, useAppTextSize } from "./appearance.js";
import { Spinner } from "./Spinner.js";
import { CODE_MARKS } from "./ThreadFind.js";

/** Per-block view state that outlives the block's row while its section is not rendered. */
export const KeptContext = createContext<Map<string, unknown>>(new Map());

function useKept<T>(key: string, initial: T): [T, (next: T) => void] {
  const kept = useContext(KeptContext);
  const [value, setValue] = useState<T>(() => (kept.has(key) ? (kept.get(key) as T) : initial));
  const set = useCallback((next: T) => { kept.set(key, next); setValue(next); }, [kept, key]);
  return [value, set];
}

/**
 * A box above the view that changes its height moves the scroll position by the
 * same amount, so what the person is reading stays where it is.
 */
function useHeightKeepsPlace(ref: RefObject<HTMLElement | null>, height: number) {
  const before = useRef(height);
  useLayoutEffect(() => {
    const delta = height - before.current;
    before.current = height;
    const box = ref.current;
    const scroller = box?.closest<HTMLElement>(".comp-agent-chat-thread__scroll");
    if (!delta || !box || !scroller) return;
    if (box.getBoundingClientRect().top + height - delta <= scroller.getBoundingClientRect().top) scroller.scrollTop += delta;
  }, [ref, height]);
}

const PREVIEW_START = 160;
const PREVIEW_MIN = 48;
const PREVIEW_MAX = 480;
const CODE_MAX = 420;

export function HtmlCard({ id, label, html, complete = true }: { id: string; label: string; html: string; complete?: boolean }) {
  const [side, setSide] = useKept<"preview" | "code">(`${id}:side`, "preview");
  return (
    <div className="comp-agent-chat-html relative my-3 overflow-hidden rounded-lg border border-border" data-rp-id={id} data-rp-type="agent-chat.code" data-rp-label={label} data-rp-find-skip="">
      <div className="comp-agent-chat-html__head flex items-center gap-2 border-b border-border px-2" style={{ height: "var(--toolbar-height)" }}>
        <span className="comp-agent-chat-html__label min-w-0 flex-1 truncate opacity-70" title={label}>{label}</span>
        <CopyButton value={html} title="Copy code" />
        <SegmentedToggle<"preview" | "code"> aria-label="Show as" className="comp-agent-chat-html__switch" value={side} onChange={setSide}
          options={[
            { value: "preview", title: "Preview", label: <IconLabel icon={<Eye size={14} />}>Preview</IconLabel> },
            { value: "code", title: "Code", label: <IconLabel icon={<Code size={14} />}>Code</IconLabel> },
          ]} />
      </div>
      {side === "code" ? <CodeView id={id} code={html} language="html" />
        : complete ? <HtmlPreview id={id} label={label} html={html} />
          : <Waiting height={PREVIEW_MIN}>Writing the page</Waiting>}
    </div>
  );
}

function IconLabel({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return <>{icon}<span className="sr-only">{children}</span></>;
}

function Waiting({ height, children }: { height: number; children: ReactNode }) {
  return (
    <div className="comp-agent-chat-code__waiting flex items-center justify-center gap-2 opacity-70" style={{ height }} role="status">
      <Spinner size={14} />{children}
    </div>
  );
}

/**
 * HTML the agent produced, in Core's isolated preview page
 * (public/_rp-html-preview.html): a frame sandboxed without same-origin, so its
 * scripts cannot reach this page, with no requests, frames or forms. It is the
 * one frame an Applet page may open (rpFramePolicy frame-src). It opens by
 * itself, so the page's scripts and its files from the web wait for a click
 * (previewDocument).
 */
function HtmlPreview({ id, label, html }: { id: string; label: string; html: string }) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useKept(`${id}:height`, PREVIEW_START);
  const [scripts, setScripts] = useKept(`${id}:scripts`, false);
  const [remote, setRemote] = useKept(`${id}:remote`, false);
  const [held, setHeld] = useState({ scripts: false, remote: false });
  const near = useNear(box);
  useHeightKeepsPlace(box, height);
  useEffect(() => {
    if (!near) return;
    const onMessage = (event: MessageEvent) => {
      const target = frame.current?.contentWindow;
      if (!target || event.source !== target) return;
      const data = event.data as { type?: string; height?: unknown; what?: unknown } | null;
      if (data?.type === "rp-html-preview:ready") {
        target.postMessage({ type: "rp-html-preview:render", html: previewDocument(html, { scripts, remote }) }, "*");
      } else if (data?.type === PREVIEW_HEIGHT && typeof data.height === "number" && Number.isFinite(data.height)) {
        setHeight(Math.min(PREVIEW_MAX, Math.max(PREVIEW_MIN, Math.ceil(data.height))));
      } else if (data?.type === PREVIEW_BLOCKED && (data.what === "scripts" || data.what === "remote")) {
        const what = data.what;
        setHeld((prev) => ({ ...prev, [what]: true }));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [near, html, scripts, remote, setHeight]);
  return (
    <>
      <div ref={box} className="comp-agent-chat-html__preview bg-white" style={{ height }}>
        {near && (
          <iframe key={`${scripts}:${remote}`} ref={frame} title={`Preview of ${label}`} sandbox="allow-scripts"
            src={new URL("/_rp-html-preview.html", window.location.href).href}
            className="comp-agent-chat-html__frame block h-full w-full" />
        )}
      </div>
      {held.scripts && !scripts && <Held text="This page has scripts. They are not running." action="Run" icon={<Play size={14} />} onClick={() => setScripts(true)} />}
      {held.remote && !remote && <Held text="This page uses files from the web." action="Load them" icon={<Globe size={14} />} onClick={() => setRemote(true)} />}
    </>
  );
}

/** Something the preview holds back, and the button that allows it. */
function Held({ text, action, icon, onClick }: { text: string; action: string; icon: ReactNode; onClick: () => void }) {
  return (
    <div className="comp-agent-chat-html__held flex items-center gap-2 border-t border-border px-2 py-1">
      <span className="min-w-0 flex-1 opacity-70">{text}</span>
      <Button size="sm" variant="outline" className="comp-agent-chat-html__allow gap-1.5" onClick={onClick}>{icon}{action}</Button>
    </div>
  );
}

/** True once the element has come near the view; previews far away do not run. */
function useNear(ref: RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (near || !ref.current) return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) setNear(true); }, { rootMargin: "300px" });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [near, ref]);
  return near;
}

// An older Core UI has no find (ThreadFind.tsx).
const { provideFindSurface } = RightPlaceUI as Partial<Pick<typeof RightPlaceUI, "provideFindSurface">>;

/** What an opened code view does for the find. */
interface CodeFind {
  paint(marks: readonly SurfaceMark[]): void;
  /** Where the line stands in the window, brought into the view's own part first. */
  place(line: number): { top: number; bottom: number };
}
/** How long a place waits for the code view of a block that was just opened. */
const VIEW_WAIT_MS = 2_000;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The code of a block answers the find line by line, folded or not; going to a place in it opens the block. */
function useCodeFind(card: RefObject<HTMLElement | null>, code: string, open: () => void) {
  const latest = useRef({ code, open });
  latest.current = { code, open };
  const view = useRef<CodeFind | null>(null);
  const marks = useRef<readonly SurfaceMark[]>([]);
  useLayoutEffect(() => {
    if (!provideFindSurface || !card.current) return;
    const current = () => marks.current.find((mark) => mark.mark === "now");
    const surface: FindSurface = {
      blocks: () => latest.current.code.split("\n").map((text) => ({ text })),
      paint: (next) => {
        // The view's own drawing is a change of the page, after which the find reads and paints again.
        if (JSON.stringify(next) === JSON.stringify(marks.current)) return;
        marks.current = next;
        view.current?.paint(next);
        if (current()) latest.current.open();
      },
      place: async () => {
        for (let waited = 0; !view.current && waited < VIEW_WAIT_MS; waited += 50) await pause(50);
        // The view takes its height first.
        await pause(50);
        const now = current(), box = card.current?.getBoundingClientRect();
        // The person has gone on to another place.
        if (!now || !box) return null;
        return view.current?.place(now.block) ?? { top: box.top, bottom: box.bottom };
      },
    };
    return provideFindSurface(card.current, surface);
  }, [card]);
  return useCallback((next: CodeFind | null) => { view.current = next; next?.paint(marks.current); }, []);
}

export function CodeCard({ id, name, code, complete = true }: { id: string; name: string; code: string; complete?: boolean }) {
  const [open, setOpen] = useKept(`${id}:open`, false);
  const { first, lines } = codeSummary(code);
  const card = useRef<HTMLDivElement>(null);
  const onFind = useCodeFind(card, code, () => setOpen(true));
  return (
    <div ref={card} className={`comp-agent-chat-code relative my-3 overflow-hidden rounded-lg border border-border ${open ? "comp-agent-chat-code--open" : ""}`}
      data-rp-id={id} data-rp-type="agent-chat.code" data-rp-label={first || name || "Code"}>
      <div className={`comp-agent-chat-code__head flex items-center gap-1 pr-1 ${open ? "border-b border-border" : ""}`} style={{ height: "var(--toolbar-height)" }}>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
          className="comp-agent-chat-code__toggle flex h-full min-w-0 flex-1 items-center gap-2 pl-2 text-left hover:bg-foreground/5">
          <ChevronRight size={14} className={`comp-agent-chat-code__chevron shrink-0 opacity-70 ${open ? "rotate-90" : ""}`} />
          <Code size={14} className="shrink-0 opacity-70" />
          <span className="comp-agent-chat-code__language shrink-0 font-medium">{name || "Code"}</span>
          <span className="comp-agent-chat-code__first min-w-0 flex-1 truncate opacity-70">{open ? "" : first}</span>
          {!complete && <Spinner size={12} />}
          <span className="comp-agent-chat-code__lines shrink-0 opacity-70">{lines === 1 ? "1 line" : `${lines} lines`}</span>
        </button>
        <CopyButton value={code} title="Copy code" />
      </div>
      {open && <CodeView id={id} code={code} language={editorLanguage(name)} onFind={onFind} />}
    </div>
  );
}

type Editor = ComponentType<CodeEditorProps>;
let loadedEditor: Editor | null = null;

/** The shared code view, loaded once per page; a failed load is tried again at the next block opened. */
function useEditor(): { Editor: Editor | null; failed: boolean } {
  const [, setReady] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (loadedEditor) return;
    let live = true;
    import("@rightplace/code-editor").then(
      (kit) => { loadedEditor = kit.CodeEditor; if (live) setReady((n) => n + 1); },
      () => { if (live) setFailed(true); },
    );
    return () => { live = false; };
  }, []);
  return { Editor: loadedEditor, failed };
}

function useDark(): boolean {
  const read = () => document.documentElement.classList.contains("dark");
  const [dark, setDark] = useState(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setDark(read()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

/** What this page uses of the Monaco editor that CodeEditor hands to onMount. */
interface MountedEditor {
  getContentHeight(): number;
  onDidContentSizeChange(listener: () => void): unknown;
  updateOptions(options: object): void;
  createDecorationsCollection(): { set(decorations: { range: object; options: object }[]): unknown };
  revealLineInCenterIfOutsideViewport(line: number): void;
  getTopForLineNumber(line: number): number;
  getBottomForLineNumber(line: number): number;
  getScrollTop(): number;
}

function CodeView({ id, code, language, onFind }: { id: string; code: string; language: string; onFind?: (view: CodeFind | null) => void }) {
  const { Editor, failed } = useEditor();
  const dark = useDark();
  const { textSize, codeFont } = useContext(AppearanceContext);
  const fontSize = Math.round(useAppTextSize() * textSize / 100);
  const mounted = useRef<MountedEditor | null>(null);
  const fontFamily = codeFont ? `"${codeFont}", monospace` : undefined;
  useEffect(() => { mounted.current?.updateOptions({ fontFamily }); }, [fontFamily]);
  const box = useRef<HTMLDivElement>(null);
  const text = code.replace(/\n$/, "");
  const [height, setHeight] = useKept(`${id}:code-height`, Math.min(CODE_MAX, codeSummary(code).lines * 20 + 24));
  useHeightKeepsPlace(box, height);
  const onMount = (instance: unknown) => {
    const editor = instance as MountedEditor;
    mounted.current = editor;
    // The thread scrolls on when the code has nothing more to scroll.
    editor.updateOptions({ scrollbar: { alwaysConsumeMouseWheel: false }, renderLineHighlight: "none", domReadOnly: true, fontFamily });
    const fit = () => setHeight(Math.min(CODE_MAX, Math.max(PREVIEW_MIN, Math.ceil(editor.getContentHeight()))));
    editor.onDidContentSizeChange(fit);
    fit();
    if (!onFind) return;
    const drawn = editor.createDecorationsCollection();
    onFind({
      paint: (marks) => {
        drawn.set(marks.flatMap(({ block, parts, mark }) => parts.map(([from, to]) => ({
          range: { startLineNumber: block + 1, startColumn: from + 1, endLineNumber: block + 1, endColumn: to + 1 }, options: { inlineClassName: CODE_MARKS[mark] },
        }))));
      },
      place: (line) => {
        editor.revealLineInCenterIfOutsideViewport(line + 1);
        const top = (box.current?.getBoundingClientRect().top ?? 0) - editor.getScrollTop();
        return { top: top + editor.getTopForLineNumber(line + 1), bottom: top + editor.getBottomForLineNumber(line + 1) };
      },
    });
  };
  useEffect(() => () => onFind?.(null), [onFind]);
  if (failed) {
    return <pre className="comp-agent-chat-code__plain max-h-[420px] overflow-auto whitespace-pre-wrap p-3 [font-family:inherit]">{text}</pre>;
  }
  return (
    <div ref={box} className="comp-agent-chat-code__view" style={{ height }}>
      {Editor
        ? <Editor className="min-h-0" value={text} language={language} theme={dark ? "vs-dark" : "vs"} readOnly minimap={false} hideStatusBar fontSize={fontSize} wordWrap="on" onMount={onMount} />
        : <Waiting height={height}>Loading code</Waiting>}
    </div>
  );
}
