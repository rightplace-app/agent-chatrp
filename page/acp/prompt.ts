/**
 * The content blocks of one `session/prompt` (ACP "Content"): the typed text
 * as a `text` block, then one block per mentioned file or folder. Every agent
 * accepts `resource_link`; a file goes whole as an embedded `resource` only
 * when the agent reports `promptCapabilities.embeddedContext` and the file is
 * small text. Pure apart from the `read` callback.
 */

/** A file or folder picked with @, its path relative to the chat's folder ("src/app.ts", "src/" for a folder). */
export interface Mention { path: string; kind: "file" | "folder" }

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "resource_link"; uri: string; name: string; mimeType?: string; size?: number }
  | { type: "resource"; resource: { uri: string; text: string; mimeType?: string } | { uri: string; blob: string; mimeType?: string } }
  | { type: "image"; data: string; mimeType: string; uri?: string };

/** The largest file sent whole; larger ones go as a link the agent reads itself. */
export const MAX_EMBED_BYTES = 64 * 1024;

/** How a mention is written in the composer's text: `@path`, quoted when the path has spaces. */
export function mentionToken(path: string): string {
  return /\s|"/.test(path) ? `@"${path.replace(/"/g, "")}"` : `@${path}`;
}

/** The `@` tokens of `text` in order, unquoted. A token starts the text or follows whitespace. */
export function mentionTokens(text: string): string[] {
  const found: string[] = [];
  const pattern = /(^|\s)@(?:"([^"\n]+)"|([^\s"]+))/g;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const path = match[2] ?? match[3];
    if (path) found.push(path);
  }
  return found;
}

/** The picked mentions still written in `text`, once each, in the order they appear. */
export function mentionsInText(text: string, picked: Iterable<Mention>): Mention[] {
  const byPath = new Map<string, Mention>();
  for (const mention of picked) byPath.set(mention.path, mention);
  const result: Mention[] = [];
  const seen = new Set<string>();
  for (const path of mentionTokens(text)) {
    const mention = byPath.get(path);
    if (mention && !seen.has(path)) {
      seen.add(path);
      result.push(mention);
    }
  }
  return result;
}

/** A `file://` URI for `relative` inside the absolute folder `cwd` (POSIX or Windows). */
export function fileUri(cwd: string, relative: string): string {
  const base = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
  const rel = relative.replace(/\/+$/, "");
  const full = rel ? `${base}/${rel}` : base;
  const encoded = full.split("/").map((part, i) => (i === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part))).join("/");
  return encoded.startsWith("/") ? `file://${encoded}` : `file:///${encoded}`;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  md: "text/markdown", txt: "text/plain", json: "application/json", ts: "text/x-typescript", tsx: "text/x-typescript",
  js: "text/javascript", jsx: "text/javascript", mjs: "text/javascript", css: "text/css", html: "text/html", rs: "text/x-rust",
  py: "text/x-python", toml: "application/toml", yaml: "application/yaml", yml: "application/yaml", sh: "text/x-shellscript",
};

export function mimeTypeOf(path: string): string | undefined {
  const extension = path.split("/").pop()?.split(".").slice(1).pop()?.toLowerCase();
  return extension ? MIME_BY_EXTENSION[extension] : undefined;
}

export interface PromptOptions {
  /** The absolute folder the agent runs in (the chat's folder). */
  cwd: string;
  /** The agent's `promptCapabilities.embeddedContext`. */
  embeddedContext: boolean;
  /** Reads a mentioned file (path relative to the chat's folder); null when it cannot be sent whole. */
  read?: (path: string) => Promise<string | null>;
  maxEmbedBytes?: number;
}

/** The prompt for `text` and its mentions. A file that cannot be read whole falls back to a link. */
export async function buildPrompt(text: string, mentions: Mention[], options: PromptOptions): Promise<ContentBlock[]> {
  const blocks: ContentBlock[] = [{ type: "text", text }];
  const max = options.maxEmbedBytes ?? MAX_EMBED_BYTES;
  for (const mention of mentions) {
    const uri = fileUri(options.cwd, mention.path);
    const name = mention.path.replace(/\/+$/, "").split("/").pop() || mention.path;
    const mimeType = mention.kind === "file" ? mimeTypeOf(mention.path) : undefined;
    if (mention.kind === "file" && options.embeddedContext && options.read) {
      const content = await options.read(mention.path).catch(() => null);
      if (content !== null && new TextEncoder().encode(content).length <= max) {
        blocks.push({ type: "resource", resource: { uri, text: content, ...(mimeType ? { mimeType } : {}) } });
        continue;
      }
    }
    blocks.push({ type: "resource_link", uri, name, ...(mimeType ? { mimeType } : {}) });
  }
  return blocks;
}
