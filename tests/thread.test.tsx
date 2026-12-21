// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { groupSections, groupSteps, htmlBlocks, initialHidden, stepSummary } from "../page/acp/sections";
import { applyUpdate, emptyTranscript, addUserText, type ChatItem } from "../page/acp/transcript";
import { Thread } from "../page/Thread";

const agent = { id: "opencode", name: "OpenCode", icon: "opencode" };

function transcriptOf(updates: Record<string, unknown>[], prompt = "hello") {
  let t = addUserText(emptyTranscript(), prompt);
  for (const update of updates) t = applyUpdate(t, update);
  return t.items;
}

describe("groupSections", () => {
  it("starts a section at every prompt and keeps leading items in a section without one", () => {
    const items: ChatItem[] = [
      { id: "n1", kind: "notice", text: "x", tone: "info" },
      { id: "u1", kind: "user", text: "a" },
      { id: "a1", kind: "agent", text: "b" },
      { id: "u2", kind: "user", text: "c" },
    ];
    const sections = groupSections(items);
    expect(sections.map((s) => [s.id, s.prompt?.id ?? null, s.items.map((i) => i.id)])).toEqual([
      ["n1", null, ["n1"]],
      ["u1", "u1", ["a1"]],
      ["u2", "u2", []],
    ]);
  });

  it("opens with the last sections that hold enough items", () => {
    const items: ChatItem[] = [];
    for (let n = 0; n < 10; n += 1) {
      items.push({ id: `u${n}`, kind: "user", text: "p" });
      for (let m = 0; m < 9; m += 1) items.push({ id: `a${n}-${m}`, kind: "agent", text: "r" });
    }
    const sections = groupSections(items);
    expect(initialHidden(sections, 40)).toBe(6);
    expect(initialHidden(sections, 1000)).toBe(0);
  });
});

describe("Thread", () => {
  it("keeps thinking and tool output closed until clicked", () => {
    const items = transcriptOf([
      { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "secret plan" } },
      { sessionUpdate: "tool_call", toolCallId: "t1", title: "Run ls", kind: "execute", status: "completed",
        content: [{ type: "content", content: { type: "text", text: "LONG OUTPUT" } }] },
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "## Done\n\n- one\n- `two`" } },
    ]);
    render(<Thread items={items} agent={agent} live={false} followKey="" openLink={() => {}} />);
    expect(screen.queryByText("secret plan")).toBeNull();
    expect(screen.queryByText("LONG OUTPUT")).toBeNull();
    // Thinking and the tool call are one run: one row until opened.
    expect(screen.queryByText("Run ls")).toBeNull();
    fireEvent.click(screen.getByText("Worked · 2 steps"));
    expect(screen.getByText("1 thought, 1 command")).toBeTruthy();
    fireEvent.click(screen.getByText("Run ls"));
    expect(screen.getByText("LONG OUTPUT")).toBeTruthy();
    fireEvent.click(screen.getByText("Thought"));
    expect(screen.getByText("secret plan")).toBeTruthy();
    // Markdown: a heading, a list and inline code.
    expect(screen.getByRole("heading", { name: "Done" })).toBeTruthy();
    expect(screen.getByText("two").tagName).toBe("CODE");
  });

  it("renders no raw HTML and opens links through the host", () => {
    const openLink = vi.fn();
    const items = transcriptOf([
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "<b id=\"raw\">x</b> [site](https://example.com)" } },
    ]);
    const { container } = render(<Thread items={items} agent={agent} live={false} followKey="" openLink={openLink} />);
    expect(container.querySelector("#raw")).toBeNull();
    fireEvent.click(screen.getByText("site"));
    expect(openLink).toHaveBeenCalledWith("https://example.com");
  });

  it("renders only the last sections of a long chat", () => {
    let t = emptyTranscript();
    for (let n = 0; n < 50; n += 1) {
      t = addUserText(t, `prompt ${n}`);
      t = applyUpdate(t, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `reply ${n}` } });
    }
    render(<Thread items={t.items} agent={agent} live={false} followKey="" openLink={() => {}} />);
    expect(screen.queryByText("reply 0")).toBeNull();
    expect(screen.getByText("reply 49")).toBeTruthy();
    expect(screen.getByText("Show earlier messages")).toBeTruthy();
  });
});

describe("step runs", () => {
  const thought = (id: string): ChatItem => ({ id, kind: "thought", text: "t" });
  const tool = (id: string, toolKind: string): ChatItem => ({ id, kind: "tool", toolCallId: id, title: id, toolKind, status: "completed", text: "", diffs: [], locations: [] });
  it("folds runs of two or more steps and leaves text between them", () => {
    const items: ChatItem[] = [thought("a"), tool("b", "execute"), { id: "m", kind: "agent", text: "hi" }, tool("c", "read"), { id: "n", kind: "agent", text: "x" }];
    expect(groupSteps(items).map((b) => (b.type === "run" ? `run:${b.items.length}` : b.item.id))).toEqual(["run:2", "m", "c", "n"]);
  });
  it("names the kinds of a run, most frequent first", () => {
    expect(stepSummary([thought("a"), tool("b", "execute"), thought("c"), tool("d", "read"), tool("e", "read"), thought("f")]))
      .toBe("3 thoughts, 2 reads, 1 command");
  });
  it("finds complete html code blocks only", () => {
    expect(htmlBlocks("a\n```html\n<p>x</p>\n```\nb\n```html\n<p>open")).toEqual(["<p>x</p>\n"]);
  });
});

describe("images and HTML", () => {
  it("shows agent images, tool output images outside the fold, and attachments on the prompt", () => {
    let t = addUserText(emptyTranscript(), "look", [
      { id: "a1", name: "cat.png", mimeType: "image/png", size: 3, kind: "image", dataUrl: "data:image/png;base64,AAA" },
      { id: "a2", name: "notes.md", mimeType: "text/markdown", size: 3, kind: "file" },
    ]);
    t = applyUpdate(t, { sessionUpdate: "agent_message_chunk", content: { type: "image", mimeType: "image/png", data: "BBB" } });
    t = applyUpdate(t, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "t" } });
    t = applyUpdate(t, { sessionUpdate: "tool_call", toolCallId: "r", title: "read cat.jpg", kind: "read", status: "completed",
      content: [{ type: "content", content: { type: "image", mimeType: "image/jpeg", data: "CCC" } }] });
    const { container } = render(<Thread items={t.items} agent={agent} live={false} followKey="" openLink={() => {}} />);
    const sources = [...container.querySelectorAll("img")].map((img) => img.getAttribute("src"));
    expect(sources).toEqual(["data:image/png;base64,AAA", "data:image/png;base64,BBB", "data:image/jpeg;base64,CCC"]);
    expect(screen.getByText("notes.md")).toBeTruthy();
  });

  it("previews an html block in Core's sandboxed preview page", () => {
    const items = transcriptOf([{ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "```html\n<h1>Hi</h1>\n```" } }]);
    const { container } = render(<Thread items={items} agent={agent} live={false} followKey="" openLink={() => {}} />);
    expect(container.querySelector("iframe")).toBeNull();
    fireEvent.click(screen.getByText("Preview HTML"));
    const frame = container.querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("src")).toMatch(/\/_rp-html-preview\.html$/);
  });
});

describe("remote images", () => {
  it("draws a reply's remote image from Core's copy, and lists one Core refused", async () => {
    const { resetRemoteImages } = await import("../page/remoteImages");
    resetRemoteImages();
    const resolveImage = vi.fn(async (url: string) => (url.endsWith("ok.jpg") ? "rpresource://media/abc" : null));
    const items = transcriptOf([{ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "1. ![cat 1](https://x.test/ok.jpg)\n2. ![cat 2](https://x.test/bad.gif)" } }]);
    const { container, findByText } = render(<Thread items={items} agent={agent} live={false} followKey="" openLink={() => {}} resolveImage={resolveImage} />);
    await findByText("Image not shown: https://x.test/bad.gif");
    const sources = [...container.querySelectorAll("img")].map((img) => img.getAttribute("src"));
    expect(sources).toEqual(["rpresource://media/abc", "https://x.test/bad.gif"]);
    expect(resolveImage).toHaveBeenCalledTimes(2);
  });
});

describe("sent context lines", () => {
  const line = (title: string, id: string) => `\u201C${title}\u201D (rpid:${id}, read it with \`rprp context rpid:${id}\`)`;

  it("splits leading rpid lines from the text", async () => {
    const { splitContext } = await import("../page/acp/contextLines");
    const text = `${line("Roadmap", "ab12CD34")}\n${line("Notes", "zz99yy88")}\n\nWhat changed?`;
    const r = splitContext(text);
    expect(r.contexts.map((c) => [c.rpid, c.title])).toEqual([["rpid:ab12CD34", "Roadmap"], ["rpid:zz99yy88", "Notes"]]);
    expect(r.rest).toBe("What changed?");
    expect(splitContext("plain\n" + line("X", "ab12CD34")).contexts).toEqual([]);
  });

  it("draws the lines as chips above the message text", () => {
    const t = addUserText(emptyTranscript(), `${line("Roadmap", "ab12CD34")}\n\nWhat changed?`);
    const { container } = render(<Thread items={t.items} agent={agent} live={false} followKey="" openLink={() => {}} />);
    const chip = container.querySelector(".comp-agent-chat-thread__context-chip")!;
    expect(chip.getAttribute("data-rp-id")).toBe("rpid:ab12CD34");
    expect(chip.getAttribute("data-rp-type")).toBe("agent-chat.context");
    expect(chip.textContent).toBe("Roadmap");
    expect(container.querySelector(".comp-agent-chat-item__text")!.textContent).toBe("What changed?");
    expect(container.textContent).not.toContain("rprp context");
  });
});
