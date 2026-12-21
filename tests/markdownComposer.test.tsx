// @vitest-environment jsdom
// CodeMirror comes from the Markdown package (served by Core UI in the app), not from this page.
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { EditorSelection } from "../node_modules/@rightplace/markdown-editor/node_modules/@codemirror/state/dist/index.js";
import { EditorView } from "../node_modules/@rightplace/markdown-editor/node_modules/@codemirror/view/dist/index.js";
import { Composer, MarkdownInputBox } from "../page/Composer.js";

afterEach(() => cleanup());

const agents = [{ id: "a", name: "Agent", icon: "" }];

function Harness({ onSend }: { onSend: (...args: unknown[]) => void }) {
  const [text, setText] = useState("");
  return (
    <Composer agents={agents} agentId="a" text={text} onText={setText} onSend={onSend as never}
      listEntries={async () => ({ folders: [], files: [{ name: "notes.md", size: 10 }] })} />
  );
}

const press = (view: EditorView, key: string, init: KeyboardEventInit = {}) =>
  act(() => { view.dom.querySelector(".cm-content")!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })); });

const type = (view: EditorView, insert: string) => act(() => {
  const at = view.state.selection.main.head;
  view.dispatch({ changes: { from: at, insert }, selection: EditorSelection.cursor(at + insert.length), userEvent: "input.type" });
});

test("the composer uses the Markdown box when Core UI serves it", () => {
  expect(MarkdownInputBox).not.toBeNull();
  const { container } = render(<Harness onSend={vi.fn()} />);
  expect(container.querySelector(".comp-agent-chat-composer__input--markdown .cm-editor")).toBeTruthy();
  expect(container.querySelector("textarea.comp-agent-chat-composer__input")).toBeNull();
});

test("@ picks a file with Enter, the next Enter sends the exact text with the mention", async () => {
  const onSend = vi.fn();
  const { container, findByText } = render(<Harness onSend={onSend} />);
  const view = EditorView.findFromDOM(container.querySelector(".cm-editor") as HTMLElement)!;
  type(view, "**look** @no");
  await findByText("notes.md");
  press(view, "Enter");
  expect(view.state.doc.toString()).toBe("**look** @notes.md ");
  expect(onSend).not.toHaveBeenCalled();
  press(view, "Enter", { keyCode: 229 });
  expect(onSend).not.toHaveBeenCalled();
  press(view, "Enter");
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(onSend.mock.calls[0][0]).toBe("**look** @notes.md");
  expect(onSend.mock.calls[0][1]).toEqual([{ path: "notes.md", kind: "file" }]);
});

test("Enter inside a code block is a new line, Cmd+Enter sends", () => {
  const onSend = vi.fn();
  const { container } = render(<Harness onSend={onSend} />);
  const view = EditorView.findFromDOM(container.querySelector(".cm-editor") as HTMLElement)!;
  type(view, "```\nx");
  press(view, "Enter");
  expect(onSend).not.toHaveBeenCalled();
  expect(view.state.doc.toString()).toBe("```\nx\n");
  press(view, "Enter", { metaKey: true });
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(onSend.mock.calls[0][0]).toBe("```\nx");
});
