/** What the thread needs to know about a code block: its language, its first line, whether it is finished. */

/** The names agents write on a fence, mapped to the code view's language ids. */
const LANGUAGES: Record<string, string> = {
  sh: "shell", bash: "shell", zsh: "shell", console: "shell", js: "javascript", jsx: "javascript", mjs: "javascript",
  ts: "typescript", tsx: "typescript", py: "python", rb: "ruby", rs: "rust", golang: "go", kt: "kotlin", cs: "csharp",
  "c++": "cpp", "c#": "csharp", yml: "yaml", md: "markdown", htm: "html", toml: "ini", docker: "dockerfile",
  ps1: "powershell", text: "plaintext", txt: "plaintext", jsonc: "json",
};

export function editorLanguage(name: string): string {
  const key = name.toLowerCase();
  return LANGUAGES[key] ?? (key || "plaintext");
}

export function isHtml(name: string): boolean {
  return /^html?$/i.test(name);
}

/**
 * Whether a block's Markdown source is finished: an indented block always is; a
 * fenced one is when its last line closes the fence it opened.
 */
export function isClosedBlock(source: string): boolean {
  const lines = source.split("\n");
  const open = /^[ \t>]*(`{3,}|~{3,})/.exec(lines[0]);
  if (!open) return true;
  if (lines.length < 2) return false;
  const close = /^[ \t>]*(`{3,}|~{3,})[ \t]*$/.exec(lines[lines.length - 1]);
  return Boolean(close && close[1][0] === open[1][0] && close[1].length >= open[1].length);
}

export function codeSummary(code: string): { first: string; lines: number } {
  const lines = code.replace(/\n$/, "").split("\n");
  return { first: (lines.find((line) => line.trim()) ?? "").trim().slice(0, 200), lines: lines.length };
}

/** The preview's messages to the card. */
export const PREVIEW_HEIGHT = "agent-chat-preview:height";
/** `what`: "scripts" or "remote", held back until the person asks. */
export const PREVIEW_BLOCKED = "agent-chat-preview:blocked";

/** What the person asked a preview to do; neither happens by itself. */
export interface PreviewAllows {
  /** Run the page's own scripts. */
  scripts: boolean;
  /** Load the page's images, styles, fonts and media from the web. */
  remote: boolean;
}

/** Added to Core's own preview policy; a page must satisfy both, so this one can only take away. */
function previewPolicy({ scripts, remote }: PreviewAllows, nonce: string): string {
  const web = remote ? " https:" : "";
  return [
    "default-src 'none'",
    // With a nonce only the measuring script below runs: no script, event handler or javascript: address of the page.
    scripts ? "script-src 'unsafe-inline' blob:" : `script-src 'nonce-${nonce}'`,
    `style-src 'unsafe-inline' data:${web}`,
    `img-src data: blob:${web}`,
    `font-src data:${web}`,
    `media-src data: blob:${web}`,
  ].join("; ");
}

const MEASURE = `(function(){
var last=0,told={};
function send(){var r=document.documentElement,b=r.scrollHeight>window.innerHeight?r.scrollHeight:r.getBoundingClientRect().height;
b=Math.ceil(b);if(b&&b!==last){last=b;parent.postMessage({type:"${PREVIEW_HEIGHT}",height:b},"*")}}
addEventListener("securitypolicyviolation",function(e){var d=e.effectiveDirective,u=e.blockedURI||"",
w=/^script-src/.test(d)&&u==="inline"?"scripts":/^(img|style|font|media)-src/.test(d)&&/^https:?/i.test(u)?"remote":"";
if(w&&!told[w]){told[w]=1;parent.postMessage({type:"${PREVIEW_BLOCKED}",what:w},"*")}});
new ResizeObserver(send).observe(document.documentElement);addEventListener("load",send);
})()`;

/**
 * The page handed to Core's preview: the agent's HTML, with a policy that
 * holds back its scripts and its files from the web until the person asks for
 * them, and a script that reports the page's height and what was held back. A
 * preview opens by itself, so showing a reply must neither run code nor contact
 * an address the agent wrote. Both go right after the doctype, before anything
 * of the page's own.
 */
export function previewDocument(html: string, allows: PreviewAllows): string {
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? "";
  const nonce = crypto.getRandomValues(new Uint32Array(4)).join("");
  return `${doctype || "<!doctype html>"}<meta http-equiv="Content-Security-Policy" content="${previewPolicy(allows, nonce)}">`
    + `<script nonce="${nonce}">${MEASURE}</script>${html.slice(doctype.length)}`;
}
