// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import AgentChatApp from "../page/AgentChatApp.js";

const REFUSAL = "This isn't available in the browser. Use RightPlace Core.";

afterEach(() => { cleanup(); vi.useRealTimers(); });

test("a refused provider list shows its reason and is not asked for every few seconds", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const listAgents = vi.fn(async () => { throw new Error(REFUSAL); });
  const ctx = {
    resourceId: "r1",
    methods: {
      "@rightplace/agent-chat.listAgents": listAgents,
      "@rightplace/agent-chat.listChats": async () => ({ chats: [] }),
    },
    sdk: { events: { listen: async () => () => {}, emit: async () => {} }, viewState: { get: async () => null, set: async () => {}, delete: async () => {} } },
  };
  render(<AgentChatApp ctx={ctx as never} />);
  expect(await screen.findByText(REFUSAL)).toBeTruthy();
  expect(screen.queryByText(/No provider is turned on/)).toBeNull();
  const asked = listAgents.mock.calls.length;
  await vi.advanceTimersByTimeAsync(30_000);
  expect(listAgents.mock.calls.length).toBe(asked);
});
