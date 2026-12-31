// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import ToolSettings from "../page/ToolSettings.js";
import { asDeclared } from "./declared.js";

afterEach(() => cleanup());

function resource(refuse = false) {
  const servers = [{ id: "rightplace", name: "RightPlace", builtIn: true, on: true }, { id: "mcp-1", name: "Mine", builtIn: false, on: false }];
  const A = "@rightplace/agent-chat.";
  return {
    resourceId: "r1",
    methods: {
      [`${A}listToolServers`]: async (params: unknown) => { asDeclared(`${A}listToolServers`, params); return { servers: servers.map((s) => ({ ...s })) }; },
      [`${A}setToolServer`]: async (params: unknown) => {
        const { id, on } = asDeclared(`${A}setToolServer`, params);
        if (refuse) throw new Error("no");
        servers.find((s) => s.id === id)!.on = on;
        return { servers: servers.map((s) => ({ ...s })) };
      },
    },
  } as never;
}
const on = (name: string) => screen.getByRole("switch", { name }).getAttribute("aria-checked");

test("each server is turned on and off for this Resource", async () => {
  render(<ToolSettings ctx={resource()} />);
  await screen.findByRole("switch", { name: "RightPlace" });
  expect([on("RightPlace"), on("Mine")]).toEqual(["true", "false"]);
  fireEvent.click(screen.getByRole("switch", { name: "RightPlace" }));
  await waitFor(() => expect(on("RightPlace")).toBe("false"));
  expect(on("Mine")).toBe("false");
});

test("a change that is refused is said and not shown as made", async () => {
  render(<ToolSettings ctx={resource(true)} />);
  fireEvent.click(await screen.findByRole("switch", { name: "Mine" }));
  await screen.findByRole("alert");
  expect(on("Mine")).toBe("false");
});
