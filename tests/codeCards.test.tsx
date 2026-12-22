// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { editorLanguage, isClosedBlock, PREVIEW_BLOCKED, PREVIEW_HEIGHT, previewDocument } from "../page/acp/codeBlocks";
import { applyUpdate, emptyTranscript, addUserText, type ChatItem } from "../page/acp/transcript";
import { Thread } from "../page/Thread";

afterEach(cleanup);
vi.mock("@rightplace/code-editor", () => {
  return { CodeEditor: ({ value, language, readOnly }: { value: string; language: string; readOnly: boolean }) => (
    <div data-testid="editor" data-language={language} data-readonly={String(readOnly)}>{value}</div>
  ) };
});

const agent = { id: "a", name: "Agent" } as never;
const reply = (text: string): ChatItem[] =>
  applyUpdate(emptyTranscript(), { sessionUpdate: "agent_message_chunk", content: { type: "text", text } }).items;
const thread = (items: ChatItem[], live = false) => <Thread items={items} agent={agent} live={live} followKey="" openLink={() => {}} />;
const say = (frame: HTMLIFrameElement, data: unknown) =>
  act(() => { window.dispatchEvent(new MessageEvent("message", { data, source: frame.contentWindow })); });

describe("code block source", () => {
  it("tells a finished block from one still being written", () => {
    expect(isClosedBlock("```js\na\n```")).toBe(true);
    expect(isClosedBlock("   ```js\n   a\n   ```")).toBe(true);
    expect(isClosedBlock("    indented")).toBe(true);
    expect(isClosedBlock("```js\na")).toBe(false);
    expect(isClosedBlock("```")).toBe(false);
    expect(isClosedBlock("````md\n```\nx\n```")).toBe(false);
  });
  it("maps fence names to code view languages", () => {
    expect([editorLanguage("bash"), editorLanguage("TSX"), editorLanguage(""), editorLanguage("css")]).toEqual(["shell", "typescript", "plaintext", "css"]);
  });
  it("holds back scripts and web files before anything of the page, until each is allowed", () => {
    const page = "<!-- <head> --><!DOCTYPE html><html><head><script>x()</script>";
    const policy = (doc: string) => /content="([^"]*)"/.exec(doc)![1];
    const held = previewDocument(page, { scripts: false, remote: false });
    expect(held.startsWith("<!doctype html><meta http-equiv=\"Content-Security-Policy\"")).toBe(true);
    const nonce = /script-src 'nonce-(\d+)'/.exec(policy(held))![1];
    expect(held).toContain(`<script nonce="${nonce}">`);
    expect(policy(held)).not.toMatch(/script-src[^;]*unsafe-inline|https:/);
    expect(previewDocument(page, { scripts: false, remote: false })).not.toContain(nonce);
    expect(policy(previewDocument(page, { scripts: true, remote: false }))).toMatch(/script-src 'unsafe-inline'/);
    expect(policy(previewDocument(page, { scripts: true, remote: false }))).not.toContain("https:");
    expect(policy(previewDocument(page, { scripts: false, remote: true }))).toMatch(/script-src 'nonce-.*img-src[^;]*https:/);
    expect(previewDocument("<!DOCTYPE html>\n<p>", { scripts: false, remote: false }).match(/doctype/gi)).toHaveLength(1);
  });
});

describe("HTML card", () => {
  const html = "```html\n<h1>Hi</h1>\n```";

  it("shows the preview or the code in one place, the preview first", async () => {
    const { container } = render(thread(reply(html)));
    const frame = container.querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("src")).toMatch(/\/_rp-html-preview\.html$/);
    expect(container.querySelector("pre")).toBeNull();
    expect(screen.queryByTestId("editor")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Code" }));
    expect(container.querySelector("iframe")).toBeNull();
    const editor = await screen.findByTestId("editor");
    expect([editor.textContent, editor.dataset.language, editor.dataset.readonly]).toEqual(["<h1>Hi</h1>", "html", "true"]);
  });

  it("waits for the whole block while the reply is being written", () => {
    const { container, rerender } = render(thread(reply("```html\n<h1>H"), true));
    expect(container.querySelector("iframe")).toBeNull();
    expect(screen.getByText("Writing the page")).toBeTruthy();
    rerender(thread(reply(html), true));
    expect(container.querySelector("iframe")).toBeTruthy();
  });

  it("fits the page up to a limit, and runs scripts and loads web files only when asked", () => {
    const { container } = render(thread(reply(html)));
    const box = () => container.querySelector<HTMLElement>(".comp-agent-chat-html__preview")!;
    /** The page sent to the frame now shown. */
    const sent = () => {
      const frame = container.querySelector("iframe")!;
      const post = vi.spyOn(frame.contentWindow!, "postMessage");
      say(frame, { type: "rp-html-preview:ready" });
      return { frame, page: (post.mock.calls[0][0] as { html: string }).html };
    };
    const first = sent();
    expect(first.page).toContain("script-src 'nonce-");
    say(first.frame, { type: PREVIEW_HEIGHT, height: 90 });
    expect(box().style.height).toBe("90px");
    say(first.frame, { type: PREVIEW_HEIGHT, height: 9000 });
    expect(box().style.height).toBe("480px");
    expect(screen.queryByText("Run")).toBeNull();
    expect(screen.queryByText("Load them")).toBeNull();
    say(first.frame, { type: PREVIEW_BLOCKED, what: "scripts" });
    say(first.frame, { type: PREVIEW_BLOCKED, what: "remote" });
    fireEvent.click(screen.getByText("Run"));
    const second = sent();
    expect(second.frame).not.toBe(first.frame);
    expect(second.page).toContain("script-src 'unsafe-inline'");
    expect(second.page).not.toContain("data: https:");
    expect(screen.queryByText("Run")).toBeNull();
    fireEvent.click(screen.getByText("Load them"));
    expect(sent().page).toContain("data: https:");
  });

  it("uses the same card for an HTML file a tool wrote", () => {
    const t = applyUpdate(emptyTranscript(), { sessionUpdate: "tool_call", toolCallId: "w", title: "Write a.html", kind: "edit", status: "completed",
      content: [{ type: "diff", path: "/x/a.html", oldText: "", newText: "<p>a</p>" }] });
    const { container } = render(thread(t.items));
    expect(container.querySelector(".comp-agent-chat-html__label")!.textContent).toBe("a.html");
  });
});

describe("code card", () => {
  it("starts closed, then loads the code view", async () => {
    const { container } = render(thread(reply("Use `npm`:\n\n1. Run\n   ```bash\n   npm i\n   npm t\n   ```\n2. Done")));
    const row = container.querySelector(".comp-agent-chat-code")!;
    expect(row.textContent).toContain("bash");
    expect(row.textContent).toContain("npm i");
    expect(row.textContent).toContain("2 lines");
    expect(container.querySelectorAll("ol")).toHaveLength(1);
    expect(screen.queryByTestId("editor")).toBeNull();
    fireEvent.click(row.querySelector(".comp-agent-chat-code__toggle")!);
    expect((await screen.findByTestId("editor")).textContent).toBe("npm i\nnpm t");
  });

  it("stays open when its section is let go and shown again", async () => {
    let t = emptyTranscript();
    for (let n = 0; n < 50; n += 1) {
      t = addUserText(t, `prompt ${n}`);
      t = applyUpdate(t, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `\`\`\`js\nreply${n}()\n\`\`\`` } });
    }
    const { container, rerender } = render(thread(t.items));
    const first = () => container.querySelector(".comp-agent-chat-code")!;
    fireEvent.click(screen.getByText("Show earlier messages"));
    const id = first().getAttribute("data-rp-id");
    const card = () => container.querySelector(`[data-rp-id="${id}"]`);
    fireEvent.click(first().querySelector(".comp-agent-chat-code__toggle")!);
    await screen.findByTestId("editor");
    // A new prompt while at the bottom lets the sections far above go.
    t = addUserText(t, "one more");
    rerender(thread(t.items));
    expect(card()).toBeNull();
    while (!card()) fireEvent.click(screen.getByText("Show earlier messages"));
    expect(card()!.className).toContain("comp-agent-chat-code--open");
  });
});
