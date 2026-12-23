// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ContextGauge, compactCommand, fillOf, lastContextReport, percentText, readContextReport, tokens } from "../page/ContextGauge.js";
import { emptyTranscript, type ChatItem, type Usage } from "../page/acp/transcript.js";
import type { SessionState } from "../page/acp/session.js";

// The menu itself is checked in the browser (pane-width); here its content is always open.
vi.mock("@rightplace/ui", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children, className }: { children: ReactNode; className: string }) => <div className={className}>{children}</div>,
  DropdownMenuItem: ({ children, disabled, onSelect }: { children: ReactNode; disabled?: boolean; onSelect: () => void }) => (
    <button type="button" role="menuitem" aria-disabled={disabled || undefined} onClick={onSelect}>{children}</button>
  ),
}));

afterEach(() => cleanup());

// Claude Code's own answer to /context, shortened.
const REPORT = "## Context Usage\n\n**Model:** claude-opus-5-6  \n**Tokens:** 34.7k / 400k (9%)\n\n### Estimated usage by category\n\n| Category | Tokens | Percentage |\n|----------|--------|------------|\n| System prompt | 3.1k | 0.8% |\n| System tools | 11.2k | 2.8% |\n| MCP tools (deferred) | 44.7k | 11.2% |\n| Memory files | 811 | 0.2% |\n| Messages | 8.2k | 2.0% |\n| Free space | 332.3k | 83.1% |\n| Autocompact buffer | 33k | 8.3% |\n\n### MCP Tools\n\n| Tool | Server | Tokens |\n|------|--------|--------|\n| mcp__a__b | a | 223 |\n";

const state = (usage: Usage | null, more: { phase?: string; commands?: string[]; items?: ChatItem[]; changing?: string | null } = {}) => ({
  phase: more.phase ?? "ready", changing: more.changing ?? null,
  transcript: { ...emptyTranscript(), usage, items: more.items ?? [], commands: (more.commands ?? []).map((name) => ({ name, description: "" })) },
}) as unknown as SessionState;
const pill = () => screen.queryByRole("button", { name: /^Context:/ });

test("numbers a provider did not give are never shown as zero", () => {
  expect(fillOf(null)).toBeNull();
  expect(fillOf({ used: 0, size: 0 })).toBeNull();
  expect(fillOf({ used: 0, size: 1_048_576 })).toEqual({ used: null, size: 1_048_576, percent: null });
  expect(fillOf({ used: 9000, size: 0 })).toEqual({ used: 9000, size: null, percent: null });
  expect(fillOf({ used: 16_384, size: 32_768 })!.percent).toBe(50);
  expect(percentText(0.2)).toBe("<1%");
  expect([497_900, 1_000_000, 999_960, 812, 35_000].map(tokens)).toEqual(["497.9K", "1M", "1M", "812", "35K"]);
});

test("each provider's own compact command is found, and no other one", () => {
  expect(compactCommand([{ name: "context" }, { name: "autocompact" }, { name: "compact" }])).toBe("compact");
  expect(compactCommand([{ name: "compress" }])).toBe("compress");
  expect(compactCommand([{ name: "autocompact" }])).toBeNull();
});

test("no report, no pill; a size without a use has a pill without a number", () => {
  const { rerender } = render(<ContextGauge state={state(null)} onCommand={() => {}} />);
  expect(pill()).toBeNull();
  rerender(<ContextGauge state={state({ used: 0, size: 1_048_576 })} onCommand={() => {}} />);
  expect(pill()!.getAttribute("aria-label")).toBe("Context: Shows after the next answer");
  expect(document.querySelector(".comp-agent-chat-context__fill")).toBeNull();
});

test("the popup shows the numbers and compacts with the provider's command", () => {
  const onCommand = vi.fn();
  render(<ContextGauge state={state({ used: 16_384, size: 32_768 }, { commands: ["compact"] })} agentId="opencode" onCommand={onCommand} />);
  expect(document.querySelector(".comp-agent-chat-context__popup")!.textContent).toContain("50% used16.4K / 32.8K");
  fireEvent.click(screen.getByText("Compact session"));
  expect(onCommand).toHaveBeenCalledWith("compact");
});

test("without a compact command there is no button; a running turn makes it wait; a full queue refuses it", () => {
  const usage = { used: 10, size: 100 };
  const { unmount } = render(<ContextGauge state={state(usage)} onCommand={() => {}} />);
  expect(screen.queryByRole("menuitem")).toBeNull();
  unmount();
  const { unmount: close } = render(<ContextGauge state={state(usage, { commands: ["compact"], phase: "turn" })} onCommand={() => {}} />);
  expect(screen.getByRole("menuitem").getAttribute("aria-disabled")).toBeNull();
  expect(screen.getByRole("menuitem").textContent).toBe("Compact after this turn");
  close();
  render(<ContextGauge state={state(usage, { commands: ["compact"], phase: "turn" })} waitProblem="full" onCommand={() => {}} />);
  expect(screen.getByRole("menuitem").getAttribute("aria-disabled")).toBe("true");
});

test("another model's size is not used until the provider reports again", () => {
  const usage = { used: 16_384, size: 32_768 };
  const { rerender } = render(<ContextGauge state={state(usage)} model="a" onCommand={() => {}} />);
  expect(pill()!.title).toBe("Context: 50% used");
  rerender(<ContextGauge state={state(usage)} model="b" onCommand={() => {}} />);
  expect(pill()!.title).toBe("Context: 16.4K tokens used");
  rerender(<ContextGauge state={state({ used: 16_384, size: 65_536 })} model="b" onCommand={() => {}} />);
  expect(pill()!.title).toBe("Context: 25% used");
});

test("Claude Code's report gives the parts in the context and the auto-compact point", () => {
  expect(readContextReport(REPORT)).toEqual({ compactsAt: 367_000, rows: [
    { name: "System tools", tokens: 11_200 }, { name: "Messages", tokens: 8200 }, { name: "System prompt", tokens: 3100 }, { name: "Memory files", tokens: 811 }] });
  expect(readContextReport("Something else")).toBeNull();
  const asked = (text: string): ChatItem[] => [{ id: "u", kind: "user", text }, { id: "a", kind: "agent", text: REPORT, at: 5 }];
  expect(lastContextReport(asked("/context"))!.at).toBe(5);
  expect(lastContextReport(asked("Write a report"))).toBeNull();
  render(<ContextGauge agentId="claude-code" state={state({ used: 34_700, size: 1_000_000 }, { items: asked("/context"), commands: ["compact", "context"] })} onCommand={() => {}} />);
  const text = document.querySelector(".comp-agent-chat-context__popup")!.textContent!;
  expect(text).toContain("3% used34.7K / 1M");
  expect(text).toContain("332.3K until auto-compact");
  expect(text).not.toContain("deferred");
});
