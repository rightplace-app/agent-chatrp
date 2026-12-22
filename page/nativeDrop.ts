import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { MAX_IMAGE_BYTES } from "./acp/attachments.js";

/** Hears files dropped from the desktop on this page. The callback gets them read, and what could not be attached. */
export type NativeDrops = (onDrop: (drop: { files: File[]; problems: string[] }) => void) => () => void;

/** A dropped file as the backend's `readDrop` gives it. */
interface DroppedFile { name: string; size: number; parts: string[] | null }

export function filesOf(dropped: DroppedFile[]): { files: File[]; problems: string[] } {
  const files: File[] = [];
  const problems: string[] = [];
  for (const { name, parts } of dropped) {
    if (!parts) { problems.push(`${name} is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB, or too large together with the others`); continue; }
    files.push(new File(parts.map((part) => Uint8Array.from(atob(part), (c) => c.charCodeAt(0))), name));
  }
  return { files, problems };
}

/**
 * RightPlace's window takes a drop from the desktop before the page does, so
 * the page's own drop event never comes: the host tells the page under the
 * pointer (`ctx.sdk.drops`), and the backend reads the files for that one drop.
 * Undefined on a host without it, where the page's drop event works.
 */
export function nativeDrops(ctx: AppletCtx, method: string, resourceId: string | undefined): NativeDrops | undefined {
  const drops = ctx.sdk.drops;
  if (!drops) return undefined;
  // A drop is read once: Core gives its files to one call.
  let last = "";
  return (onDrop) => drops.on((drop) => {
    if (drop.receiptId === last) return;
    last = drop.receiptId;
    console.info(`[agent-chat] drop ${drop.receiptId.slice(0, 8)} files=${drop.names.length} folders=${drop.directoryNames.length}`);
    const problems = drop.directoryNames.map((name) => `${name} is a folder; mention it with @ instead`);
    if (!drop.names.length) { onDrop({ files: [], problems }); return; }
    void ctx.methods[method]({ resourceId, receiptId: drop.receiptId }, { fileSources: [{ kind: "native-drop", receiptId: drop.receiptId }] })
      .then((result) => {
        const read = filesOf((result as { files?: DroppedFile[] } | null)?.files ?? []);
        onDrop({ files: read.files, problems: [...problems, ...read.problems] });
      })
      .catch((cause: unknown) => onDrop({ files: [], problems: [...problems, `The dropped files could not be read: ${cause instanceof Error ? cause.message : String(cause)}`] }));
  });
}
