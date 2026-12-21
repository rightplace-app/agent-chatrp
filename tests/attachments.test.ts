import { describe, expect, it } from "vitest";
import { attachmentBlocks, kindOf, mimeOf, recorded, refusal, sizeProblem, textOfBase64, MAX_IMAGE_BYTES, type PendingAttachment } from "../page/acp/attachments.js";
import { addUserText, applyUpdate, emptyTranscript } from "../page/acp/transcript.js";

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const png: PendingAttachment = { id: "a1", name: "shot.png", mimeType: "image/png", size: 4, kind: "image", data: "iVBO" };
const note: PendingAttachment = { id: "a2", name: "note.md", mimeType: "text/markdown", size: 5, kind: "file", data: b64("héllo") };
const bin: PendingAttachment = { id: "a3", name: "x.bin", mimeType: "application/octet-stream", size: 3, kind: "file", data: btoa("\u0000\u0001\u0002") };

describe("attachment blocks", () => {
  it("sends images as image blocks and files whole when the agent takes both", () => {
    const { blocks, refused } = attachmentBlocks([png, note, bin], { image: true, embeddedContext: true }, "OpenCode");
    expect(refused).toEqual([]);
    expect(blocks).toEqual([
      { type: "image", data: "iVBO", mimeType: "image/png", uri: "attachment://a1/shot.png" },
      { type: "resource", resource: { uri: "attachment://a2/note.md", text: "héllo", mimeType: "text/markdown" } },
      { type: "resource", resource: { uri: "attachment://a3/x.bin", blob: btoa("\u0000\u0001\u0002"), mimeType: "application/octet-stream" } },
    ]);
  });

  it("sends an image as an embedded blob when the agent takes files but not images", () => {
    const { blocks } = attachmentBlocks([png], { image: false, embeddedContext: true }, "A");
    expect(blocks[0]).toMatchObject({ type: "resource", resource: { blob: "iVBO", mimeType: "image/png" } });
  });

  it("refuses what the agent cannot take, with a reason", () => {
    const { blocks, refused } = attachmentBlocks([png, note], { image: false, embeddedContext: false }, "Gemini CLI");
    expect(blocks).toEqual([]);
    expect(refused).toEqual([{ name: "shot.png", reason: "Gemini CLI cannot take images" }, { name: "note.md", reason: "Gemini CLI cannot take attached files" }]);
    expect(refusal(png, { image: false, embeddedContext: false, known: false }, "X")).toBeNull();
  });

  it("types and limits files", () => {
    expect(mimeOf("a.JPG", "")).toBe("image/jpeg");
    expect(mimeOf("a.ts", "")).toBe("text/x-typescript");
    expect(mimeOf("a.zzz", "")).toBe("application/octet-stream");
    expect(kindOf("image/svg+xml")).toBe("file");
    expect(sizeProblem("big.png", MAX_IMAGE_BYTES + 1, "image/png")).toMatch(/larger than 5 MB/);
    expect(sizeProblem("a.txt", 10, "text/plain")).toBeNull();
    expect(textOfBase64(b64("ok"))).toBe("ok");
    expect(textOfBase64(btoa("\u00ff\u00fe"))).toBeNull();
  });

  it("records images with a data URL and files without data", () => {
    expect(recorded([png, note])).toEqual([
      { id: "a1", name: "shot.png", mimeType: "image/png", size: 4, kind: "image", dataUrl: "data:image/png;base64,iVBO" },
      { id: "a2", name: "note.md", mimeType: "text/markdown", size: 5, kind: "file" },
    ]);
  });
});

describe("transcript attachments", () => {
  it("keeps attachments on the person's prompt", () => {
    const t = addUserText(emptyTranscript(), "look", recorded([png]));
    expect(t.items[0]).toMatchObject({ kind: "user", text: "look", attachments: [{ name: "shot.png", kind: "image" }] });
    expect(addUserText(emptyTranscript(), "plain").items[0]).not.toHaveProperty("attachments");
  });

  it("folds replayed image and link blocks into the prompt's attachments", () => {
    let t = applyUpdate(emptyTranscript(), { sessionUpdate: "user_message_chunk", content: { type: "text", text: "see " } });
    t = applyUpdate(t, { sessionUpdate: "user_message_chunk", content: { type: "image", data: "iVBO", mimeType: "image/png", uri: "attachment://a1/shot.png" } });
    t = applyUpdate(t, { sessionUpdate: "user_message_chunk", content: { type: "resource_link", uri: "file:///p/src/a%20b.ts", name: "a b.ts" } });
    t = applyUpdate(t, { sessionUpdate: "user_message_chunk", content: { type: "resource", resource: { uri: "attachment://a2/note.md", text: "hi", mimeType: "text/markdown" } } });
    expect(t.items).toHaveLength(1);
    const item = t.items[0] as Extract<(typeof t.items)[number], { kind: "user" }>;
    expect(item.text).toBe("see ");
    expect(item.attachments?.map((a) => [a.kind, a.name, a.dataUrl ?? null])).toEqual([
      ["image", "shot.png", "data:image/png;base64,iVBO"], ["file", "a b.ts", null], ["file", "note.md", null],
    ]);
  });
});
