import { SHRINK_IMAGE_BYTES } from "./acp/attachments.js";

/** The long edge agents look at; a larger image is scaled down by them anyway. */
const LONG_EDGE = 1568;

/**
 * An image small enough for one message: scaled to at most 1568 px and saved
 * as JPEG (on white) at falling quality and size. A small image, or one this page cannot decode, is
 * returned as it is. An animated GIF becomes its first frame.
 */
export async function shrinkImage(file: File, mimeType: string): Promise<File> {
  if (file.size <= SHRINK_IMAGE_BYTES || !mimeType.startsWith("image/")) return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file;
  }
  try {
    let best: Blob | null = null;
    for (const [edge, quality] of [[LONG_EDGE, 0.85], [LONG_EDGE, 0.7], [1280, 0.7], [1024, 0.6]] as const) {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const paint = canvas.getContext("2d");
      if (!paint) return file;
      paint.fillStyle = "#fff";
      paint.fillRect(0, 0, canvas.width, canvas.height);
      paint.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob && (!best || blob.size < best.size)) best = blob;
      if (best && best.size <= SHRINK_IMAGE_BYTES) break;
    }
    if (!best || best.size >= file.size) return file;
    return new File([best], file.name.replace(/\.[^.]*$/, "") + ".jpg", { type: "image/jpeg" });
  } finally {
    bitmap.close();
  }
}
