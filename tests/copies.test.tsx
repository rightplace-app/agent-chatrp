// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { groupSections } from "../page/acp/sections";
import { AgentSession, type SessionHost } from "../page/acp/session";
import type { LogEntry } from "../page/acp/chatLog";
import { applyUpdate, emptyTranscript, type ChatItem, type Transcript } from "../page/acp/transcript";
import { chapterSections, toggleChapter, type Chapter } from "../page/chapters";
import { forkTitle } from "../page/AgentChatApp";
import { sideItems } from "../page/SideChat";
import { Thread } from "../page/Thread";

afterEach(cleanup);
type Message = { id: number; method: string; params: Record<string, unknown> };

/** A provider process with nothing but the requests of opening a copy. */
function provider(fork: object, sessionCapabilities: object = { fork: {}, delete: {} }) {
  const entries: LogEntry[] = [];
  const sent: Message[] = [];
  let hear: (payload: unknown) => void = () => {};
  const add = (dir: LogEntry["dir"], text: string) => entries.push({ seq: entries.length + 1, at: 5, dir, text });
  const host: SessionHost = {
    call: async (method, params) => {
      if (method === "startAgent") { add("start", "{}"); return { cwd: "/project", alreadyRunning: false }; }
      if (method === "readChat") return { entries: entries.filter((e) => e.seq > Number(params.after ?? 0)) };
      if (method === "sendToAgent") {
        const message = JSON.parse(String(params.text)) as Message;
        add("in", JSON.stringify(message));
        sent.push(message);
        if (message.method === "session/load") for (const [kind, text] of [["user", "old"], ["agent", "old answer"]])
          add("out", JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "copy", update: { sessionUpdate: `${kind}_message_chunk`, content: { type: "text", text } } } }));
        const answer = message.method === "initialize" ? { result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities } } }
          : message.method === "session/fork" ? fork : { result: message.method === "session/load" ? { modes: { currentModeId: "auto", availableModes: [{ id: "ask", name: "Ask" }, { id: "auto", name: "Auto" }] } } : {} };
        add("out", JSON.stringify({ jsonrpc: "2.0", id: message.id, ...answer }));
        queueMicrotask(() => hear({ key: "k", stream: "stdout", chunk: "x" }));
      }
      return {};
    },
    listen: async (_event, handler) => { hear = handler; return () => {}; },
    emit: async () => {},
  };
  const ids: string[] = [];
  return { sent, ids, session: new AgentSession(host, "k", { id: "a", name: "A", icon: "a" }, () => {}, (id) => ids.push(id)) };
}

it("a copy is made by its own process, opened with what was said, and keeps the chat's mode", async () => {
  const { session, sent, ids } = provider({ result: { sessionId: "copy" } });
  await session.startFork("first", "apps", "ask");
  expect(sent.map((m) => m.method)).toEqual(["initialize", "session/fork", "session/load", "session/set_mode"]);
  expect(sent[1]!.params).toMatchObject({ sessionId: "first", cwd: "/project" });
  expect(sent[2]!.params.sessionId).toBe("copy");
  expect(sent[3]!.params.modeId).toBe("ask");
  expect([ids, session.canFork, session.snapshot.phase]).toEqual([["copy"], true, "ready"]);
  expect(sideItems(session.snapshot.transcript.items, true)).toEqual([]);
  // Thrown away: the provider forgets the copy, never the first conversation.
  await session.discard();
  expect(sent.filter((m) => m.method === "session/delete").map((m) => m.params.sessionId)).toEqual(["copy"]);
});

it.each([["refuses", { error: { code: -32600, message: "busy" } }, "busy"], ["returns no conversation", { result: { sessionId: "" } }, "made no copy"]])(
  "a provider that %s: the copy fails and no other conversation is opened", async (_name, fork, why) => {
    const { session, sent } = provider(fork);
    await expect(session.startFork("first", null, null)).rejects.toThrow(why);
    expect(sent.map((m) => m.method)).toEqual(["initialize", "session/fork"]);
  });

it("a side chat shows what was said there only", () => {
  const items: ChatItem[] = [{ id: "1", kind: "user", text: "old" }, { id: "2", kind: "agent", text: "old" }, { id: "3", kind: "user", text: "new", at: 9 }, { id: "4", kind: "agent", text: "new", at: 10 }];
  expect(sideItems(items, true).map((i) => i.id)).toEqual(["3", "4"]);
  expect(sideItems(items, false)).toEqual([]);
});

it("names of forks", () => {
  expect(forkTitle("Fix login", [])).toBe("Fix login (fork)");
  expect(forkTitle("Fix login (fork)", ["Fix login (fork)"])).toBe("Fix login (fork 2)");
});

const talk = (prompts: string[], gen = ""): ChatItem[] => prompts.flatMap((text, i) => [{ id: `${gen}u${i}`, kind: "user" as const, text }, { id: `${gen}a${i}`, kind: "agent" as const, text: `answer ${i}` }]);

it("a chapter is found again when the chat is opened with new ids or fewer messages", () => {
  const sections = groupSections(talk(["go on", "Plan it", "go on"]));
  const pinned = toggleChapter(sections, [], "u2");
  expect(pinned).toEqual([{ n: 2, text: "go on" }]);
  expect([...chapterSections(groupSections(talk(["go on", "Plan it", "go on"], "x")), pinned).keys()]).toEqual(["xu2"]);
  expect([...chapterSections(groupSections(talk(["Plan it", "go on"], "y")), pinned).keys()]).toEqual(["yu1"]);
  expect(chapterSections(groupSections(talk(["Other"])), pinned).size).toBe(0);
  expect(toggleChapter(sections, pinned, "u2")).toEqual([]);
});

const draw = (actions: object, list: Chapter[] = [], change = vi.fn(), live = false) => {
  render(<Thread items={talk(["one", "two"])} agent={{ id: "a", name: "A", icon: "a" }} live={live} followKey="" openLink={() => {}} actions={actions} chapters={{ list, change }} />);
  return change;
};
const count = (name: string) => screen.queryAllByRole("button", { name, hidden: true }).length;

it("the last answer forks and asks aside; every answer pins; nothing is offered that the provider cannot do", () => {
  const onFork = vi.fn();
  const change = draw({ onFork, onSideChat: () => {} });
  expect([count("Fork into a new chat"), count("Ask in a side chat"), count("Pin as chapter")]).toEqual([1, 1, 2]);
  fireEvent.click(screen.getByRole("button", { name: "Fork into a new chat" }));
  expect(onFork).toHaveBeenCalledOnce();
  fireEvent.click(screen.getAllByRole("button", { name: "Pin as chapter", hidden: true })[0]!);
  expect(change).toHaveBeenCalledWith([{ n: 0, text: "one" }]);
  cleanup();
  draw({});
  expect([count("Fork into a new chat"), count("Ask in a side chat"), count("Pin as chapter")]).toEqual([0, 0, 2]);
});

const says = (kind: "user" | "agent", text: string, messageId: string) => ({ sessionUpdate: `${kind}_message_chunk`, content: { type: "text", text }, messageId });
const cursor = (cursorId: string, capabilities: object | null, type: string, messageId: string) => ({ sessionUpdate: "cursor_update", cursorId, capabilities, anchor: { type: `${type}_message`, messageId, position: type === "agent" ? "after" : "before" } });
const fold = (updates: object[], from = emptyTranscript()) => updates.reduce((t: Transcript, u) => applyUpdate(t, u as Record<string, unknown>), from);
const conversation = () => fold([says("user", "one", "u1"), says("agent", "first", "a1"), says("user", "two", "u2"), cursor("back", { fork: {}, rewind: {} }, "user", "u2"),
  says("agent", "second", "a2"), says("user", "three", "u3"), says("agent", "third", "a3"), cursor("end", { fork: {} }, "agent", "a3")]);

it("cursors offer a fork up to an earlier answer and going back to before a prompt, only where they are", () => {
  const onFork = vi.fn(), onRewind = vi.fn();
  const { items, cursors } = conversation();
  render(<Thread items={items} cursors={cursors} agent={{ id: "a", name: "A", icon: "a" }} live={false} followKey="" openLink={() => {}} actions={{ onFork, onRewind }} />);
  expect([count("Fork from here"), count("Fork into a new chat"), count("Rewind to here")]).toEqual([1, 1, 1]);
  fireEvent.click(screen.getByRole("button", { name: "Fork from here", hidden: true }));
  expect(onFork).toHaveBeenCalledWith("back");
  fireEvent.click(screen.getByRole("button", { name: "Rewind to here", hidden: true }));
  expect(onRewind).toHaveBeenCalledWith("back", "two");
});

it("a rewind drops the prompt and everything after it, and the cursors there", () => {
  const t = applyUpdate(conversation(), { sessionUpdate: "session_rewound", cursorId: "back" });
  expect(t.items.map((i) => "text" in i && i.text)).toEqual(["one", "first"]);
  expect(t.cursors).toEqual([]);
  // The same place named after the answer before it; an unknown cursor changes nothing.
  const named = fold([cursor("back", { rewind: {} }, "agent", "a1")], conversation());
  expect(applyUpdate(named, { sessionUpdate: "session_rewound", cursorId: "back" }).items).toHaveLength(2);
  expect(applyUpdate(named, { sessionUpdate: "session_rewound", cursorId: "gone" }).items).toHaveLength(6);
  expect(fold([cursor("back", null, "agent", "a1")], named).cursors.map((c) => c.id)).toEqual(["end"]);
  expect(fold([cursor("lost", { rewind: {} }, "agent", "zz")]).cursors).toEqual([]);
});

it("a pinned chapter shows its name over the prompt and can be taken off", () => {
  const change = draw({}, [{ n: 1, text: "two" }]);
  expect(screen.getByRole("heading", { name: "two" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Chapters, 1" })).toBeTruthy();
  fireEvent.click(screen.getAllByRole("button", { name: "Unpin chapter", hidden: true })[0]!);
  expect(change).toHaveBeenCalledWith([]);
});
