// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ChatLog, type LogEntry } from "../page/acp/chatLog";
import { Thread } from "../page/Thread";
import type { ChatItem } from "../page/acp/transcript";

afterEach(cleanup);
const agent = { id: "a", name: "A", icon: "a" };
const draw = (items: ChatItem[], live = false) => render(<Thread items={items} agent={agent} live={live} followKey="" openLink={() => {}} />);

it("a finished answer can be copied and says when it came; a running one not yet", () => {
  const items: ChatItem[] = [
    { id: "u1", kind: "user", text: "one" }, { id: "a1", kind: "agent", text: "Looking.", at: 1 },
    { id: "t1", kind: "tool", toolCallId: "t1", title: "Read", toolKind: "read", status: "completed", text: "", diffs: [], locations: [] },
    { id: "a2", kind: "agent", text: "First answer", at: Date.now() - 5 * 60_000 },
    { id: "u2", kind: "user", text: "two", at: Date.now() - 3 * 3_600_000 }, { id: "a3", kind: "agent", text: "Second answer" },
  ];
  const { rerender } = draw(items, true);
  expect(screen.getAllByRole("button", { name: "Copy answer", hidden: true })).toHaveLength(1);
  expect(screen.getByText("5m ago")).toBeTruthy();
  rerender(<Thread items={items} agent={agent} live={false} followKey="" openLink={() => {}} />);
  expect(screen.getAllByRole("button", { name: "Copy answer", hidden: true })).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: "Copy message", hidden: true })).toHaveLength(2);
  expect(screen.getByText("3h ago")).toBeTruthy();
  // A message whose time is not known shows none.
  expect(document.querySelectorAll("time")).toHaveLength(2);
});

it("answers keep their own time when the provider replays the conversation after a restart", () => {
  const log = new ChatLog("A");
  let seq = 0;
  const say = (at: number, dir: LogEntry["dir"], body: object) => log.apply({ seq: ++seq, at, dir, text: JSON.stringify(body) });
  const chunk = (text: string) => ({ method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
  say(1, "start", {});
  say(2, "in", { id: 1, method: "session/prompt", params: { prompt: [{ type: "text", text: "hi" }] } });
  say(100, "out", chunk("Hel")); say(200, "out", chunk("lo"));
  expect(log.transcript.items.at(-1)).toMatchObject({ text: "Hello", at: 200 });
  say(300, "exit", {}); say(9000, "start", {});
  say(9001, "in", { id: 2, method: "session/load", params: { sessionId: "s" } });
  say(9002, "out", chunk("Older, never seen here"));
  say(9003, "out", { method: "session/update", params: { update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "hi" } } } });
  say(9004, "out", chunk("Hello"));
  say(9005, "out", { id: 2, result: {} });
  const answers = log.transcript.items.filter((item) => item.kind === "agent");
  expect(answers.map((item) => (item.kind === "agent" ? [item.text, item.at] : null))).toEqual([["Older, never seen here", undefined], ["Hello", 200]]);
  expect(log.transcript.items.filter((item) => item.kind === "user")).toMatchObject([{ text: "hi", at: 2 }]);
});
