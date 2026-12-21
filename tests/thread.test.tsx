// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { groupSections, initialHidden } from "../page/acp/sections";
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
