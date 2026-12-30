// @vitest-environment jsdom
// Cmd/Ctrl+F in a chat: the shared find bar over the messages, those not drawn yet, and code in folded blocks.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { openFind } from "@rightplace/ui";
import type { ChatItem } from "../page/acp/transcript";
import { Thread } from "../page/Thread";

const editor = vi.hoisted(() => ({ drawn: [] as { range: { startLineNumber: number; startColumn: number; endColumn: number }; options: { inlineClassName: string } }[], revealed: [] as number[] }));
vi.mock("@rightplace/code-editor", async () => {
  const { useEffect } = await import("react");
  return { CodeEditor: ({ value, onMount }: { value: string; onMount: (instance: unknown) => void }) => {
    useEffect(() => {
      onMount({
        getContentHeight: () => 100, onDidContentSizeChange: () => {}, updateOptions: () => {}, getScrollTop: () => 0,
        createDecorationsCollection: () => ({ set: (next: typeof editor.drawn) => { editor.drawn = next; } }),
        revealLineInCenterIfOutsideViewport: (line: number) => { editor.revealed.push(line); },
        getTopForLineNumber: (line: number) => (line - 1) * 20, getBottomForLineNumber: (line: number) => line * 20,
      });
    }, []);
    return <div data-testid="editor">{value}</div>;
  } };
});

const agent = { id: "opencode", name: "OpenCode", icon: "opencode" };
const user = (n: number, text: string): ChatItem => ({ id: `u${n}`, kind: "user", text, at: Date.now() });
const said = (n: number, text: string): ChatItem => ({ id: `a${n}`, kind: "agent", text, at: Date.now() } as ChatItem);
const thread = (items: ChatItem[], more: Partial<Parameters<typeof Thread>[0]> = {}) => <Thread items={items} agent={agent} live={false} followKey="" openLink={() => {}} {...more} />;

beforeEach(() => { editor.drawn = []; editor.revealed = []; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const settle = (ms: number) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
const press = (key: string, more: KeyboardEventInit = {}) => act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more })); });
const type = async (words: string) => {
  fireEvent.change(document.querySelector(".comp-find-bar__input")!, { target: { value: words } });
  await settle(150);
};
const count = () => document.querySelector(".comp-find-bar__count")?.textContent;
const listed = () => [...document.querySelectorAll(".comp-find-bar__where")].map((one) => one.textContent);

it("finds in what was written, says who wrote it, and leaves the buttons and names around it out", async () => {
  render(thread([user(1, "새 메시지 알림을 고쳐줘"), said(1, "The **메시지** list is fixed.")]));
  await press("f", { metaKey: true });
  await type("메세지");
  expect(count()).toBe("1 of 2");
  expect(listed()[0]).toMatch(/^You · /);
  expect(listed()[1]).toMatch(/^OpenCode · /);
  await type("OpenCode");
  expect(count()).toBe("No matches");
  await press("Escape");
  expect(document.querySelector(".comp-find-bar")).toBeNull();
});

it("opens with the app's own Find, and not while something lies over the chat", async () => {
  const items = [user(1, "hello")];
  const { rerender } = render(thread(items));
  await act(async () => { expect(openFind()).toBe(true); });
  expect(document.querySelector(".comp-find-bar--floating")).not.toBeNull();
  rerender(thread(items, { findable: false }));
  expect(document.querySelector(".comp-find-bar")).toBeNull();
  await act(async () => { expect(openFind()).toBe(false); });
});

it("stands in a row of its own in a narrow pane", async () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(320);
  render(thread([user(1, "hello")]));
  await press("f", { metaKey: true });
  expect(document.querySelector(".comp-find-bar--docked")).not.toBeNull();
});

it("finds in sections and steps that are not drawn yet, and keeps them while an answer arrives", async () => {
  const items: ChatItem[] = [user(0, "old needle")];
  // One section with more parts than it shows at first.
  for (let n = 0; n < 70; n += 1) items.push(said(n, n === 1 ? "early needle" : "hay"));
  for (let n = 1; n < 60; n += 1) items.push(user(n, "hay"), said(100 + n, "hay"));
  const { container, rerender } = render(thread(items));
  expect(container.textContent).not.toContain("needle");
  await press("f", { metaKey: true });
  await type("needle");
  expect(count()).toBe("1 of 2");
  rerender(thread([...items, user(99, "new needle")]));
  await settle(200);
  expect(count()).toBe("1 of 3");
  await press("g", { metaKey: true });
  expect(count()).toBe("2 of 3");
});

it("goes to words kept from the last time in a part that was not drawn", async () => {
  const items: ChatItem[] = [user(0, "old needle")];
  for (let n = 1; n < 60; n += 1) items.push(user(n, "hay"), said(n, "hay"));
  const { container } = render(thread(items));
  await press("f", { metaKey: true });
  await type("needle");
  await press("Escape");
  const area = container.querySelector<HTMLElement>(".comp-agent-chat-thread__scroll")!;
  const rect = (top: number) => ({ top, bottom: top + 20, left: 0, right: 100, height: 20, width: 100 }) as DOMRect;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return this === area ? { ...rect(0), bottom: 400, height: 400 } as DOMRect : rect(this.textContent?.includes("old needle") ? -900 : 100);
  });
  area.scrollTop = 1000;
  await press("f", { metaKey: true });
  await settle(250);
  expect(count()).toBe("1 of 1");
  expect(area.scrollTop).toBeLessThan(1000);
});

it("finds in a folded code block, opens it, and marks the words in the code view once", async () => {
  render(thread([user(1, "write it"), said(1, "Here:\n\n```ts\nconst a = 1;\nconst needle = 2;\n```")]));
  expect(document.querySelector("[data-testid=editor]")).toBeNull();
  await press("f", { metaKey: true });
  await type("needle");
  await settle(300);
  expect(count()).toBe("1 of 1");
  expect(document.querySelector("[data-testid=editor]")).not.toBeNull();
  expect(editor.drawn).toEqual([{ range: { startLineNumber: 2, startColumn: 7, endLineNumber: 2, endColumn: 13 }, options: { inlineClassName: "comp-agent-chat-find-now" } }]);
  expect(editor.revealed).toEqual([2]);
  // The names on the block's row are not the chat's text.
  await type("lines");
  expect(count()).toBe("No matches");
  expect(editor.drawn).toEqual([]);
  await press("Escape");
  expect(document.querySelector("[data-testid=editor]")).not.toBeNull();
});
