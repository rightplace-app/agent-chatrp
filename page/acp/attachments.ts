/**
 * Files and images the person attaches in the composer (paperclip or drop),
 * read in the page, and the ACP content blocks they become: an image goes as
 * an `image` block when the agent reports `promptCapabilities.image`; any
 * file goes whole as an embedded `resource` (text, or base64 `blob`) when it
 * reports `embeddedContext`. Nothing else can carry a file that is not on
 * disk, so an attachment the agent cannot take is refused with a reason
 * instead of being sent as a link it could not open. Pure.
 */
import type { ContentBlock } from "./prompt.js";
import { mimeTypeOf } from "./prompt.js";
import type { Attachment } from "./transcript.js";

/** An attachment read and ready to send; `data` is base64. */
export interface PendingAttachment { id: string; name: string; mimeType: string; size: number; kind: "image" | "file"; data: string }

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_ATTACHMENTS = 10;
/** Core writes at most 1 MiB to a provider in one message; what is left is for the text and mentions. */
export const MAX_MESSAGE_DATA = 960 * 1024;
/** An image larger than this is made smaller when it is attached, so that a message can carry it. */
export const SHRINK_IMAGE_BYTES = 350 * 1024;

/** Why these attachments cannot go in one message, or null. */
export function messageProblem(attachments: Pick<PendingAttachment, "data">[]): string | null {
  const total = attachments.reduce((sum, a) => sum + a.data.length, 0);
  return total > MAX_MESSAGE_DATA ? "The attachments are too large for one message. Remove one, or send them in separate messages." : null;
}

/** Image types agents take (ACP leaves the list to the agent; these are the common ones). */
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export interface PromptCaps { image: boolean; embeddedContext: boolean; known?: boolean }

export function kindOf(mimeType: string): "image" | "file" {
  return IMAGE_TYPES.has(mimeType) ? "image" : "file";
}

/** Why a file cannot be attached at all (too large), or null. */
export function sizeProblem(name: string, size: number, mimeType: string): string | null {
  const max = kindOf(mimeType) === "image" ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
  return size > max ? `${name} is larger than ${Math.round(max / 1024 / 1024)} MB` : null;
}

/** The MIME type of a picked or dropped file: the browser's, else by extension. */
export function mimeOf(name: string, type: string): string {
  if (type) return type;
  const extension = name.split(".").pop()?.toLowerCase();
  if (extension === "png") return "image/png";
  if (extension === "jpg" || extension === "jpeg") return "image/jpeg";
  if (extension === "gif") return "image/gif";
  if (extension === "webp") return "image/webp";
  return mimeTypeOf(name) ?? "application/octet-stream";
}

/** Why the agent cannot take this attachment, or null when it can. Unknown capabilities (not started yet) allow it. */
export function refusal(attachment: Pick<PendingAttachment, "kind" | "name">, caps: PromptCaps, agentName: string): string | null {
  if (caps.known === false) return null;
  if (attachment.kind === "image" && caps.image) return null;
  if (caps.embeddedContext) return null;
  return attachment.kind === "image" ? `${agentName} cannot take images` : `${agentName} cannot take attached files`;
}

/** The URI an attachment is named by; it is not a file on disk. */
export function attachmentUri(attachment: Pick<PendingAttachment, "id" | "name">): string {
  return `attachment://${attachment.id}/${encodeURIComponent(attachment.name)}`;
}

/** Base64 to text when it is valid UTF-8 without NUL bytes, else null. */
export function textOfBase64(data: string): string | null {
  try {
    const binary = atob(data);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    if (bytes.includes(0)) return null;
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** The blocks for `attachments` and the ones refused, each with its reason. */
export function attachmentBlocks(attachments: PendingAttachment[], caps: PromptCaps, agentName: string): { blocks: ContentBlock[]; refused: { name: string; reason: string }[] } {
  const blocks: ContentBlock[] = [];
  const refused: { name: string; reason: string }[] = [];
  for (const attachment of attachments) {
    const uri = attachmentUri(attachment);
    if (attachment.kind === "image" && caps.image) {
      blocks.push({ type: "image", data: attachment.data, mimeType: attachment.mimeType, uri });
      continue;
    }
    if (caps.embeddedContext) {
      const text = attachment.kind === "file" ? textOfBase64(attachment.data) : null;
      blocks.push({ type: "resource", resource: text !== null ? { uri, text, mimeType: attachment.mimeType } : { uri, blob: attachment.data, mimeType: attachment.mimeType } });
      continue;
    }
    refused.push({ name: attachment.name, reason: refusal(attachment, { ...caps, known: true }, agentName) ?? "" });
  }
  return { blocks, refused };
}

/** What the thread records for sent attachments (images keep a data URL for the thumbnail). */
export function recorded(attachments: PendingAttachment[]): Attachment[] {
  return attachments.map(({ id, name, mimeType, size, kind, data }) => ({
    id, name, mimeType, size, kind, ...(kind === "image" ? { dataUrl: `data:${mimeType};base64,${data}` } : {}),
  }));
}
