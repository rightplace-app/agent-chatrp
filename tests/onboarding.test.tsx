// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import AgentChatApp from "../page/AgentChatApp.js";

afterEach(() => cleanup());

const page = (setActiveRoute?: (route: string) => Promise<unknown>) => {
  const A = "@rightplace/agent-chat.";
  const ctx = {
    resourceId: "r1",
    methods: { [`${A}listAgents`]: async () => ({ agents: [] }), [`${A}listChats`]: async () => ({ chats: [] }) },
    sdk: { events: { listen: async () => () => {}, emit: async () => {} }, viewState: { get: async () => null, set: async () => {}, delete: async () => {} }, workspaces: {}, ...(setActiveRoute ? { navigation: { setActiveRoute } } : {}) },
  };
  render(<AgentChatApp ctx={ctx as never} />);
};

test("with no provider on, the button opens Settings > Providers", async () => {
  const open = vi.fn(async () => ({ opened: true }));
  page(open);
  fireEvent.click(await screen.findByRole("button", { name: "Set up providers" }));
  await waitFor(() => expect(open).toHaveBeenCalledWith("/settings/providers"));
  expect(screen.queryByText(/then choose Providers/)).toBeNull();
  const list = screen.getByRole("list", { name: "Providers you can turn on" });
  expect(list.children).toHaveLength(8);
  expect(list.lastElementChild?.textContent?.trim()).toBe("RightPlace Agent");
  expect(list.lastElementChild?.querySelectorAll("svg rect")).toHaveLength(8); // its own mark, not the generic robot
});

test.each([["does nothing", async () => null], ["refuses", async () => { throw new Error("Scope 'navigation:write' not granted"); }], ["is missing", undefined]])(
  "a RightPlace whose Settings opening %s: the way there is said in words", async (_name, open) => {
    page(open);
    fireEvent.click(await screen.findByRole("button", { name: "Set up providers" }));
    expect(await screen.findByText("Open Settings, then choose Providers.")).toBeTruthy();
  });
