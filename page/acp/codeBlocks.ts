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
export const PREVIEW_BLOCKED = "agent-chat-preview:blocked";

/** Added to Core's own preview policy; a page must satisfy both, so this one can only take away. */
const OFFLINE_POLICY = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline' data:; "
  + "img-src data: blob:; font-src data:; media-src data: blob:";

const MEASURE = `<script>(function(){
var last=0,told=false;
function send(){var r=document.documentElement,b=r.scrollHeight>window.innerHeight?r.scrollHeight:r.getBoundingClientRect().height;
b=Math.ceil(b);if(b&&b!==last){last=b;parent.postMessage({type:"${PREVIEW_HEIGHT}",height:b},"*")}}
addEventListener("securitypolicyviolation",function(e){if(!told&&/^(https?|wss?):?/i.test(e.blockedURI||"")&&/^(img|style|font|media)-src/.test(e.effectiveDirective)){told=true;parent.postMessage({type:"${PREVIEW_BLOCKED}"},"*")}});
new ResizeObserver(send).observe(document.documentElement);addEventListener("load",send);
})()</script>`;

/**
 * The page handed to Core's preview: the agent's HTML, with a script that
 * reports its height and, unless the person asked for them, a policy that
 * refuses files from the web. A preview opens by itself, so showing a reply
 * must not contact an address the agent wrote. Both go right after the
 * doctype, before anything of the page's own can run.
 */
export function previewDocument(html: string, allowRemote: boolean): string {
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? "<!doctype html>";
  const rest = html.slice(/^\s*<!doctype[^>]*>/i.exec(html)?.[0].length ?? 0);
  const policy = allowRemote ? "" : `<meta http-equiv="Content-Security-Policy" content="${OFFLINE_POLICY}">`;
  return `${doctype}${policy}${MEASURE}${rest}`;
}
