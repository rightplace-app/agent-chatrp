// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { filesOf, nativeDrops } from "../page/nativeDrop.js";
import { MAX_MESSAGE_DATA, messageProblem } from "../page/acp/attachments.js";
import { Composer } from "../page/Composer.js";

afterEach(() => cleanup());

type Drop = { receiptId: string; names: string[]; directoryNames: string[] };
function host(result: unknown) {
  let send: (drop: Drop) => void = () => {};
  const readDrop = vi.fn(async (..._args: unknown[]) => { if (result instanceof Error) throw result; return result; });
  const ctx = { sdk: { drops: { on: (cb: (drop: Drop) => void) => { send = cb; return () => { send = () => {}; }; } } }, methods: { "@a/b.readDrop": readDrop } };
  return { drops: nativeDrops(ctx as never, "@a/b.readDrop", "r1")!, drop: (d: Drop) => send(d), readDrop };
}
const composer = (drops: ReturnType<typeof host>["drops"]) =>
  render(<Composer agents={[]} agentId={null} text="" onText={() => {}} onSend={() => {}} nativeDrops={drops} />).container;

test("a dropped image reaches the message box, and its receipt goes with the call", async () => {
  const h = host({ files: [{ name: "cat.png", size: 6, parts: [btoa("abc"), btoa("def")] }] });
  const box = composer(h.drops);
  act(() => h.drop({ receiptId: "x1", names: ["cat.png"], directoryNames: [] }));
  act(() => h.drop({ receiptId: "x1", names: ["cat.png"], directoryNames: [] }));
  await waitFor(() => expect(box.querySelectorAll(".comp-agent-chat-composer__attachment")).toHaveLength(1));
  expect(h.readDrop).toHaveBeenCalledTimes(1);
  expect(h.readDrop).toHaveBeenCalledWith({ resourceId: "r1", receiptId: "x1" }, { fileSources: [{ kind: "native-drop", receiptId: "x1" }] });
});

test("the parts of a file are joined in order; a file without content is named", async () => {
  const { files, problems } = filesOf([{ name: "a.txt", size: 6, parts: [btoa("abc"), btoa("def")] }, { name: "big.png", size: 9e6, parts: null }]);
  expect([files.length, files[0].name, files[0].size]).toEqual([1, "a.txt", 6]);
  expect(problems[0]).toContain("big.png is larger than 5 MB");
});

test("folders and a refused read are said, not dropped silently", async () => {
  const h = host(new Error("not authorized"));
  const box = composer(h.drops);
  act(() => h.drop({ receiptId: "x", names: [], directoryNames: ["src"] }));
  await waitFor(() => expect(box.textContent).toContain("src is a folder"));
  act(() => h.drop({ receiptId: "y", names: ["a.png"], directoryNames: [] }));
  await waitFor(() => expect(box.textContent).toContain("could not be read: not authorized"));
});

test("attachments that do not fit in one message are refused before sending", () => {
  expect(messageProblem([{ data: "x".repeat(MAX_MESSAGE_DATA) }])).toBeNull();
  expect(messageProblem([{ data: "x".repeat(MAX_MESSAGE_DATA) }, { data: "y" }])).toContain("too large for one message");
});
