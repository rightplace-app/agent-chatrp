// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import AgentChatApp from "../page/AgentChatApp.js";

afterEach(() => cleanup());

const A = "@rightplace/agent-chat.";
const chat = (id: string, more = {}) => ({ id, agentId: "claude", agentSessionId: null, title: id, createdAt: 1, lastUsedAt: Date.now(), ...more });

const list = async () => {
  const kept = new Map<string, unknown>([["foldedChats", ["parent"]]]);
  let send: (action: unknown) => void = () => {};
  let marked: string[] = [];
  let rows: { id: string; toggle?: string; flyout?: { id: string; label: string }[] }[] = [];
  const ctx = {
    resourceId: "r1", projectId: "p1",
    methods: {
      [`${A}listAgents`]: async () => ({ agents: [{ id: "claude", name: "Claude", icon: "claude" }] }),
      [`${A}listChats`]: async () => ({ chats: [chat("parent"), chat("child", { parentChatId: "parent", profile: { id: "k", name: "Kai", color: "#0d9488" } })] }),
    },
    sdk: {
      events: { listen: async () => () => {}, emit: async () => {} },
      viewState: { get: async (key: string) => kept.get(key) ?? null, set: async (key: string, value: unknown) => { kept.set(key, value); }, delete: async () => {} },
      workspaces: {
        setSidebar: async (model: any) => { if (model) ({ items: rows, selected: marked } = model.body.find((b: any) => b.id === "chats").content); return true; },
        onSidebarAction: (fn: (action: unknown) => void) => { send = fn; return () => {}; },
      },
    },
  };
  render(<AgentChatApp ctx={ctx as never} />);
  const shows = (expected: (string | undefined)[][]) => waitFor(() => expect(rows.map((r) => [r.id, r.toggle, ...(r.flyout ?? []).map((f) => f.id)])).toEqual(expected));
  await shows(CLOSED);
  return { shows, kept, marked: () => marked, send: (action: object) => act(async () => send({ blockId: "chats-list", ...action })) };
};
/** A folded chat carries its agents' rows for the menu beside the list. */
const CLOSED = [["parent", "closed", "child"]];
const OPEN = [["parent", "open"], ["child", undefined]];

test("the arrow of a chat that called agents opens and closes their rows", async () => {
  const { shows, send, kept } = await list();
  await send({ type: "toggle", id: "parent", open: true });
  await shows(OPEN);
  expect(kept.get("foldedChats")).toEqual([]);
  await send({ type: "toggle", id: "parent", open: false });
  await shows(CLOSED);
});

test("a folded chat stays folded when it is opened, or one of its agents' chats is from the menu beside it", async () => {
  const { shows, send, kept, marked } = await list();
  for (const id of ["parent", "child"]) {
    await send({ type: "select", id, ids: [id] });
    await waitFor(() => expect(kept.get("lastChatId")).toBe(id));
    await shows(CLOSED);
    await waitFor(() => expect(marked()).toEqual(id === "parent" ? ["parent"] : ["child", "parent"]));
  }
  expect(kept.get("foldedChats")).toEqual(["parent"]);
});
