// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import AgentChatApp from "../page/AgentChatApp.js";

afterEach(cleanup);

const A = "@rightplace/agent-chat.";
const line = (message: object) => JSON.stringify({ jsonrpc: "2.0", ...message });
const ENTRIES = [
  { dir: "start", text: JSON.stringify({ agentId: "rightplace-agent" }) },
  { dir: "in", text: line({ id: 1, method: "initialize", params: {} }) },
  { dir: "out", text: line({ id: 1, result: { protocolVersion: 1, agentCapabilities: {} } }) },
  { dir: "in", text: line({ id: 2, method: "session/new", params: { cwd: "/p", mcpServers: [] } }) },
  { dir: "out", text: line({ id: 2, result: { sessionId: "s1" } }) },
  { dir: "in", text: line({ id: 3, method: "session/prompt", params: { sessionId: "s1", prompt: [{ type: "text", text: "What is a heron?" }] } }) },
  { dir: "out", text: line({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "A wading bird." } } } }) },
  { dir: "out", text: line({ id: 3, result: { stopReason: "end_turn" } }) },
  { dir: "exit", text: JSON.stringify({ status: "stopped" }) },
].map((entry, i) => ({ seq: i + 1, at: 1_000 + i, ...entry }));

function show(readChat: (params: { after: number }) => Promise<unknown>) {
  const startAgent = vi.fn(), sendToAgent = vi.fn();
  const ctx = {
    resourceId: "r1",
    methods: {
      [`${A}listAgents`]: async () => ({ agents: [{ id: "local-models", name: "Local Models", icon: "local-models" }] }),
      [`${A}listChats`]: async () => ({ chats: [{ id: "c1", agentId: "rightplace-agent", agentSessionId: "s1", title: "Herons", createdAt: 1, lastUsedAt: 2 }] }),
      [`${A}listCalls`]: async () => ({ calls: [], used: [] }),
      [`${A}gitState`]: async () => ({ state: null }),
      [`${A}readChat`]: readChat, [`${A}startAgent`]: startAgent, [`${A}sendToAgent`]: sendToAgent,
    },
    sdk: { events: { listen: async () => () => {}, emit: async () => {} }, viewState: { get: async (key: string) => (/chat/i.test(key) ? "c1" : null), set: async () => {}, delete: async () => {} } },
  };
  render(<AgentChatApp ctx={ctx as never} />);
  return { startAgent, sendToAgent };
}

test("a chat whose provider is not offered can be read, and nothing is started or sent", async () => {
  // Two pages, as Core cuts a long journal.
  const { startAgent, sendToAgent } = show(async ({ after }) => ({ entries: ENTRIES.filter((e) => e.seq > after).slice(0, 6), more: after === 0 }));
  expect(await screen.findByText("A wading bird.")).toBeTruthy();
  expect(screen.getAllByText("What is a heron?").length).toBeGreaterThan(0);
  expect(screen.getByText(/This chat's provider, RightPlace Agent, is not turned on/)).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: /message/i })).toBeNull();
  expect([startAgent.mock.calls.length, sendToAgent.mock.calls.length]).toEqual([0, 0]);
});

test("without a journal the reason stands alone", async () => {
  const read = vi.fn(async () => { throw new Error("no journal"); });
  show(read);
  await waitFor(() => expect(read).toHaveBeenCalled());
  expect(await screen.findByText(/RightPlace Agent, is not turned on/)).toBeTruthy();
});
