/**
 * The chat's Markdown. It looks like the shared MarkdownViewer (@rightplace/ui),
 * which takes no renderer for code blocks; here a block is a card (CodeCards).
 * No raw HTML; links go to the host (http and https only).
 */
import { createContext, memo, useContext, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import ReactMarkdown, { type Components, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import { isClosedBlock, isHtml } from "./acp/codeBlocks.js";
import { CodeCard, HtmlCard } from "./CodeCards.js";
import { ImageResolverContext, isRemoteImageAddress, resolveOnce, settledImage } from "./remoteImages.js";

type OpenLink = (href: string) => void;

/** The message the blocks belong to. */
const MessageContext = createContext<{ id: string; text: string; live: boolean; openLink: OpenLink }>({ id: "", text: "", live: false, openLink: () => {} });

type HastNode = { type: string; value?: string; tagName?: string; properties?: { className?: unknown }; children?: HastNode[] };

function textOf(node: HastNode | undefined): string {
  if (!node) return "";
  return node.type === "text" ? node.value ?? "" : (node.children ?? []).map(textOf).join("");
}

function CodeBlock({ node }: ExtraProps) {
  const { id, text, live } = useContext(MessageContext);
  const code = (node as HastNode | undefined)?.children?.find((child) => child.tagName === "code");
  const classes = code?.properties?.className;
  const language = (Array.isArray(classes) ? classes : []).map(String).find((name) => name.startsWith("language-"))?.slice(9) ?? "";
  const start = node?.position?.start.offset ?? 0;
  const end = node?.position?.end.offset ?? text.length;
  const complete = !live || isClosedBlock(text.slice(start, end));
  const value = textOf(code);
  const key = `${id}:${start}`;
  return isHtml(language)
    ? <HtmlCard id={key} label="HTML" html={value} complete={complete} />
    : <CodeCard id={key} name={language} code={value} complete={complete} />;
}

function Link({ href, children }: { href?: string; children?: React.ReactNode }) {
  const { openLink } = useContext(MessageContext);
  return (
    <a href={href} className="text-primary underline underline-offset-2" onClick={(event) => { event.preventDefault(); if (href) openLink(href); }}>{children}</a>
  );
}

const components: Components = {
  h1: ({ children }) => <h1 className="mb-3 mt-1 text-lg font-semibold tracking-tight">{children}</h1>,
  h2: ({ children }) => <h2 className="mb-2 mt-5 font-semibold tracking-tight first:mt-1">{children}</h2>,
  h3: ({ children }) => <h3 className="mb-1 mt-4 font-medium">{children}</h3>,
  p: ({ children }) => <p className="my-2 leading-relaxed">{children}</p>,
  ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-5">{children}</ul>,
  ol: ({ children, start }) => <ol start={start} className="my-2 list-decimal space-y-1 pl-5">{children}</ol>,
  li: ({ children }) => <li className="leading-relaxed">{children}</li>,
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto rounded-md border wrap-break-word border-border">
      <table className="w-full border-collapse text-left">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="border-b border-border bg-secondary px-3 py-2 font-medium">{children}</th>,
  td: ({ children }) => <td className="border-b border-border/60 px-3 py-2 align-top last:border-b-0">{children}</td>,
  blockquote: ({ children }) => <blockquote className="my-3 border-l-2 border-border pl-3 text-muted-foreground">{children}</blockquote>,
  code: ({ children }) => <code className="rounded bg-secondary px-1 py-0.5 [font-family:inherit]">{children}</code>,
  pre: CodeBlock,
  a: Link,
  hr: () => <hr className="my-4 border-border" />,
};
const plugins = [remarkGfm];

/**
 * Draws a reply's remote images from Core's copy (remoteImages.ts). The
 * Markdown renderer keeps only http(s) image addresses, so the rendered
 * <img> is pointed at Core's rpresource address once Core has it; until then,
 * and when Core refuses, it shows its alt text, and a refused image's address
 * is listed under the reply as a link.
 */
function useRemoteImages(root: RefObject<HTMLElement | null>): string[] {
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

/** One message's Markdown. `id` names the message; `live`: it is still being written. */
export const Markdown = memo(function Markdown({ id, text, live = false, openLink }: { id: string; text: string; live?: boolean; openLink: OpenLink }) {
  const root = useRef<HTMLDivElement>(null);
  const failed = useRemoteImages(root);
  const message = useMemo(() => ({ id, text, live, openLink }), [id, text, live, openLink]);
  return (
    <div ref={root} className="comp-agent-chat-markdown-box">
      <MessageContext.Provider value={message}>
        <div className="comp-agent-chat-markdown [&_img]:inline-block [&_img]:max-h-80 [&_img]:max-w-full [&_img]:rounded-lg">
          <ReactMarkdown remarkPlugins={plugins} components={components}>{text}</ReactMarkdown>
        </div>
      </MessageContext.Provider>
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
