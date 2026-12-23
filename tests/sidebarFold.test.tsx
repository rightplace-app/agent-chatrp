// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import AgentChatApp from "../page/AgentChatApp.js";

afterEach(() => cleanup());

const A = "@rightplace/agent-chat.";
const chat = (id: string, more = {}) => ({ id, agentId: "claude", agentSessionId: null, title: id, createdAt: 1, lastUsedAt: Date.now(), ...more });

test("the arrow of a chat that called agents closes and opens their rows", async () => {
  const kept = new Map<string, unknown>([["foldedChats", ["parent"]]]);
  let send: (action: unknown) => void = () => {};
  let rows: { id: string; toggle?: string }[] = [];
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
        setSidebar: async (model: any) => { if (model) rows = model.body.find((b: any) => b.id === "chats").content.items; return true; },
        onSidebarAction: (fn: (action: unknown) => void) => { send = fn; return () => {}; },
      },
    },
  };
  render(<AgentChatApp ctx={ctx as never} />);
  await waitFor(() => expect(rows.map((r) => [r.id, r.toggle])).toEqual([["parent", "closed"]]));
  await act(async () => send({ type: "toggle", blockId: "chats-list", id: "parent", open: true }));
  await waitFor(() => expect(rows.map((r) => [r.id, r.toggle])).toEqual([["parent", "open"], ["child", undefined]]));
  await new Promise((r) => setTimeout(r, 300));
  expect(rows).toHaveLength(2);
  expect(kept.get("foldedChats")).toEqual([]);
});
