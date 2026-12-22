// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { HARNESS, providersOf, shownAgents } from "../page/harness.js";
import { ModelPicker } from "../page/ModelPicker.js";

Element.prototype.scrollIntoView = () => {};
afterEach(() => cleanup());

const agents = shownAgents([
  { id: "opencode", name: "OpenCode", icon: "opencode", version: "2.6.6", kind: "agent" },
  { id: "local:Qwen/q", name: "Qwen2.5-0.5B", icon: "local-model", kind: "localModel" },
  { id: "local:ibm/g", name: "granite-4.0-h-micro-GGUF", icon: "local-model", kind: "localModel" },
]);

test("the local models are one provider, whose row stands for the chosen model", () => {
  expect(providersOf(agents, "local:ibm/g").map((p) => [p.agent.id, p.agent.name, p.models.length])).toEqual([["opencode", "OpenCode", 0], ["local:ibm/g", HARNESS, 2]]);
  expect(providersOf(agents, null)[1].agent.id).toBe("local:Qwen/q");
  expect(providersOf(agents.slice(0, 1), null)).toHaveLength(1);
});

const open = (agentId: string, onPickProvider?: (id: string) => void) => render(<ModelPicker open onClose={() => {}} agents={agents} agentId={agentId} onPickProvider={onPickProvider} />);

test("no model stands under Providers; the models are the choice inside the provider", () => {
  const pick = vi.fn();
  open("local:Qwen/q", pick);
  const providers = screen.getByRole("navigation", { name: "Providers" });
  expect(providers.textContent).toContain(HARNESS);
  expect(providers.textContent).not.toMatch(/Qwen|granite|Local models/);
  expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Qwen2.5-0.5B", "granite-4.0-h-micro"]);
  fireEvent.click(screen.getByRole("option", { name: "granite-4.0-h-micro" }));
  expect(pick).toHaveBeenCalledWith("local:ibm/g");
});

test("a chat that has begun keeps its model", () => {
  open("local:Qwen/q");
  expect((screen.getByRole("option", { name: "granite-4.0-h-micro" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/keeps its provider and model/)).toBeTruthy();
});
