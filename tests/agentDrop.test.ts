import { expect, it, vi } from "vitest";
import type { AppletCtx, DataDropHandlers } from "@rightplace/applet-sdk/v2";
import { agentDrop, AGENT_TYPE } from "../page/agentDrop.js";

const el = {} as HTMLElement;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function box(find: (id: string) => Promise<{ name: string } | null>) {
  let target: DataDropHandlers | undefined;
  const removed = vi.fn(), onAgent = vi.fn(), onProblem = vi.fn();
  const ctx = { sdk: { dataTypes: { dropTarget: (_: HTMLElement, handlers: DataDropHandlers) => { target = handlers; return removed; } } } } as unknown as AppletCtx;
  const remove = agentDrop(ctx, find, onProblem)!(el, { onOver: () => {}, onAgent });
  const drop = async (value: unknown) => { target!.onDrop({ items: [{ type: AGENT_TYPE, value }], source: { applet: "@rightplace/agent" } }); await settle(); };
  return { drop, remove, removed, onAgent, onProblem, types: target!.types };
}

it("an agent handed over is called by the name this project knows, not the one that came with it", async () => {
  const b = box(async (id) => (id === "a/1" ? { name: "Kai" } : null));
  expect(b.types).toEqual(["@rightplace/agent:agent"]);
  await b.drop({ resourceId: "a", agentId: "1", name: "Old name" });
  expect(b.onAgent).toHaveBeenCalledWith("Kai");
  await b.drop({ resourceId: "a", agentId: "9", name: "Far" });
  await b.drop("nonsense");
  expect(b.onAgent).toHaveBeenCalledOnce();
  expect(b.onProblem.mock.calls).toEqual([["Far is not in this chat's project."], ["This agent is not in this chat's project."]]);
  b.remove();
  expect(b.removed).toHaveBeenCalledOnce();
});

it("a RightPlace without data types, or one that does not allow them, leaves the box as it is", () => {
  expect(agentDrop({ sdk: {} } as unknown as AppletCtx, async () => null, () => {})).toBeUndefined();
  const refusing = { sdk: { dataTypes: { dropTarget: () => { throw new Error("data_scope_not_granted"); } } } } as unknown as AppletCtx;
  expect(() => agentDrop(refusing, async () => null, () => {})!(el, { onOver: () => {}, onAgent: () => {} })()).not.toThrow();
});
