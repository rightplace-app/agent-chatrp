// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

// An older Core UI: the package has no MARKDOWN_INPUT marker.
vi.mock("@rightplace/markdown-editor", () => ({ LIVE_MARKDOWN_EDITOR: 1, MARKDOWN_INPUT: undefined, MarkdownInput: undefined }));

afterEach(() => cleanup());

test("without the Markdown box the composer keeps the plain textarea", async () => {
  const { Composer, MarkdownInputBox } = await import("../page/Composer.js");
  expect(MarkdownInputBox).toBeNull();
  const { container } = render(<Composer agents={[]} agentId={null} text="" onText={() => {}} onSend={() => {}} />);
  const box = container.querySelector("textarea.comp-agent-chat-composer__input");
  expect(box).toBeTruthy();
  expect(box!.getAttribute("spellcheck")).toBe("false");
});
