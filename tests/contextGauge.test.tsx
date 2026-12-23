// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ContextGauge, compactCommand, fillOf, percentText, tokens } from "../page/ContextGauge.js";
import { lastContextReport, readContextReport } from "../page/contextReport.js";
import { ChatLog } from "../page/acp/chatLog.js";
import { compactionOf, emptyTranscript, type ChatItem, type Usage } from "../page/acp/transcript.js";
import type { AgentSession, SessionState } from "../page/acp/session.js";

// The menu itself is checked in the browser (pane-width); here its content is always open.
vi.mock("@rightplace/ui", () => ({
  DropdownMenu: ({ children, onOpenChange }: { children: ReactNode; onOpenChange?: (open: boolean) => void }) => <><button type="button" onClick={() => onOpenChange?.(true)}>open menu</button>{children}</>,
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
  // What came after the report is told apart, and asking again is left to the person: it costs context.
  expect(text).toContain("Since then11.4K");
  expect(screen.getAllByRole("menuitem").map((b) => b.textContent)).toEqual(["Compact session"]);
});

const optionsOf = (currentValue: string) => [{ id: "model", name: "Model", category: "model", currentValue, options: [{ value: "a", name: "A" }, { value: "b", name: "B" }] }];

/** A chat that reported its context, then was opened again by `method` with `model` in use. */
function reopened(method: "session/load" | "session/new", model: string, told?: object) {
  const log = new ChatLog("P");
  const lines: ["in" | "out" | "start" | "exit", object][] = [
    ["start", {}],
    ["in", { id: 1, method: "initialize", params: {} }], ["out", { id: 1, result: {} }],
    ["in", { id: 2, method: "session/new", params: {} }], ["out", { id: 2, result: { sessionId: "s", configOptions: optionsOf("a") } }],
    ["in", { id: 3, method: "session/prompt", params: { sessionId: "s", prompt: [{ type: "text", text: "hi" }] } }],
    ["out", { method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "usage_update", used: 55240, size: 1000000 } } }],
    ["out", { id: 3, result: { stopReason: "end_turn" } }],
    ["exit", {}], ["start", {}],
    ["in", { id: 4, method: "initialize", params: {} }], ["out", { id: 4, result: { agentCapabilities: { loadSession: true } } }],
    ["in", { id: 5, method, params: { sessionId: "s" } }],
    ["out", { method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "hi" } } } }],
    ...(told ? [["out", { method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "usage_update", ...told } } }] as ["out", object]] : []),
    ["out", { id: 5, result: { sessionId: "s", configOptions: optionsOf(model) } }],
  ];
  lines.forEach(([dir, line], i) => log.apply({ seq: i + 1, at: i, dir, text: JSON.stringify({ jsonrpc: "2.0", ...line }) }));
  return log.transcript.usage;
}

test("a chat that is opened again is as full as before; a new conversation is not", () => {
  expect(reopened("session/load", "a")).toMatchObject({ used: 55240, size: 1000000 });
  expect(reopened("session/load", "b")).toMatchObject({ used: 55240, size: 0 });
  expect(reopened("session/load", "a", { used: 0, size: 1000000 })).toMatchObject({ used: 55240 });
  expect(reopened("session/load", "a", { used: 70000, size: 1000000 })).toMatchObject({ used: 70000 });
  expect(reopened("session/new", "a")).toBeNull();
});

test("a compaction is told in the provider's numbers and takes the older parts away", () => {
  const compact = (rawOutput?: object) => ({ sessionUpdate: "tool_call_update", toolCallId: "c", ...(rawOutput ? { rawOutput } : {}), _meta: { claudeCode: { toolName: "compact" } } });
  expect(compactionOf(compact({ preTokens: 99_614, postTokens: 24_575 }), 7)).toEqual({ at: 7, before: 99_614, after: 24_575 });
  expect(compactionOf(compact(), 7)).toBeNull();
  expect(compactionOf({ ...compact({ preTokens: 5, postTokens: 1 }), _meta: {} }, 7)).toBeNull();
  const now = Date.now();
  const shown = (compactedAt?: number) => {
    cleanup();
    const s = state({ used: 24_575, size: 1_000_000 }, { items: [{ id: "u", kind: "user", text: "/context" }, { id: "a", kind: "agent", text: REPORT, at: now - 60_000 }] });
    if (compactedAt) s.transcript.compacted = { at: compactedAt, before: 99_614, after: 24_575 };
    return render(<ContextGauge state={s} agentId="claude-code" onCommand={() => {}} />).container.textContent!;
  };
  expect(shown()).toContain("Messages");
  expect(shown(now - 120_000)).toContain("Messages");
  const text = shown(now);
  expect(text).not.toContain("Messages");
  expect(text).toContain("Compacted just now: 99.6K to 24.6K");
  expect(text).toContain("342.4K until auto-compact");
});

test("after a compaction without a new report the old number is not shown", () => {
  const log = new ChatLog("P");
  let seq = 0;
  const put = (dir: "in" | "out", line: object) => log.apply({ seq: ++seq, at: 100 + seq, dir, text: JSON.stringify({ jsonrpc: "2.0", ...line }) });
  const told = (update: object) => put("out", { method: "session/update", params: { sessionId: "s", update } });
  const ask = (id: number, text: string) => put("in", { id, method: "session/prompt", params: { sessionId: "s", prompt: [{ type: "text", text }] } });
  put("in", { id: 1, method: "session/new", params: {} }); put("out", { id: 1, result: { sessionId: "s" } });
  ask(2, "hi"); told({ sessionUpdate: "usage_update", used: 20_697, size: 200_000 }); put("out", { id: 2, result: { stopReason: "end_turn" } });
  // OpenCode says that it is done, and no new number.
  ask(3, "/compact"); told({ sessionUpdate: "session_info_update", _meta: { "opencode/compaction": { status: "started" } } });
  expect(log.transcript.compacted).toBeUndefined();
  told({ sessionUpdate: "session_info_update", _meta: { "opencode/compaction": { status: "completed" } } }); put("out", { id: 3, result: { stopReason: "end_turn" } });
  expect(log.transcript.usage).toMatchObject({ used: 0, size: 200_000 });
  expect(log.transcript.compacted).toEqual({ at: 100 + seq - 1 });
  render(<ContextGauge state={{ ...state(null), transcript: log.transcript } as SessionState} onCommand={() => {}} />);
  expect(pill()!.title).toBe("Context: Shows after the next answer");
  ask(4, "go on"); told({ sessionUpdate: "usage_update", used: 9000, size: 200_000 }); put("out", { id: 4, result: { stopReason: "end_turn" } });
  expect(log.transcript.usage!.used).toBe(9000);
  // A provider that reports the smaller size in the turn itself keeps it; a refused compaction changes nothing.
  ask(5, "/compact"); told({ sessionUpdate: "usage_update", used: 3000, size: 200_000 }); put("out", { id: 5, result: { stopReason: "end_turn" } });
  expect(log.transcript.usage!.used).toBe(3000);
  ask(6, "/compress"); put("out", { id: 6, error: { code: -32603, message: "no" } });
  expect(log.transcript.usage!.used).toBe(3000);
});

test("opening the popup asks a hidden copy, once for the same numbers and never during a turn", async () => {
  let answer: (text: string) => void = () => {};
  const askCopy = vi.fn(() => new Promise<string>((resolve) => { answer = resolve; }));
  const session = { key: "quiet", canAskCopy: true, askCopy } as unknown as AgentSession;
  const gauge = (used: number, more: Parameters<typeof state>[1] = {}, s = session, agentId = "claude-code") =>
    <ContextGauge agentId={agentId} session={s} state={state({ used, size: 1_000_000 }, more)} onCommand={() => {}} />;
  const { rerender, container } = render(gauge(34_700, { phase: "turn" }));
  const open = () => fireEvent.click(screen.getByText("open menu"));
  open();
  expect(askCopy).not.toHaveBeenCalled();
  rerender(gauge(34_700));
  expect(askCopy).not.toHaveBeenCalled();
  open(); open();
  expect(askCopy.mock.calls).toEqual([["/context"]]);
  expect(container.textContent).toContain("Reading what fills it");
  await act(async () => answer(REPORT));
  expect(container.textContent).toContain("System tools11.2K");
  open();
  expect(askCopy).toHaveBeenCalledTimes(1);
  // Other numbers: the last parts stay while the copy is asked again, and after a refusal.
  rerender(gauge(50_000));
  open();
  expect(askCopy).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain("System tools11.2K");
  await act(async () => answer("Something else"));
  expect(container.textContent).toContain("System tools11.2K");
  // No copy, or another provider: nothing is asked.
  rerender(gauge(60_000, {}, { ...session, key: "x", canAskCopy: false } as AgentSession)); open();
  rerender(gauge(60_000, {}, { ...session, key: "y" } as AgentSession, "opencode")); open();
  expect(askCopy).toHaveBeenCalledTimes(2);
});
