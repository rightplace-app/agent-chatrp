import { useRef } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@rightplace/ui";
import type { SessionState } from "./acp/session.js";
import type { ChatItem, Compaction, Usage } from "./acp/transcript.js";
import { useAgo } from "./ago.js";

/** "497.9K", "1M", "812": at most one decimal. */
export function tokens(n: number): string {
  const short = (value: number, unit: string) => `${Number(value.toFixed(1))}${unit}`;
  return n >= 999_950 ? short(n / 1e6, "M") : n >= 1000 ? short(n / 1000, "K") : String(Math.round(n));
}

export interface Fill { used: number | null; size: number | null; percent: number | null }

/**
 * What a provider's `usage_update` says. A part it did not give is null, never 0:
 * providers send `used: 0` when they do not know yet (at the start, after some compactions).
 */
export function fillOf(usage: Usage | null | undefined, sizeKnown = true): Fill | null {
  if (!usage) return null;
  const used = usage.used > 0 ? usage.used : null;
  const size = sizeKnown && usage.size > 0 ? usage.size : null;
  if (used === null && size === null && sizeKnown) return null;
  return { used, size, percent: used !== null && size !== null ? (used / size) * 100 : null };
}

/** "<1%", "50%": a chat that holds something is never said to hold nothing. */
export const percentText = (percent: number) => (percent < 1 ? "<1%" : `${Math.round(percent)}%`);

/** The provider's own command that compacts the chat: "compact" (Claude Code, OpenCode, Antigravity), "compress" (Hermes). */
export function compactCommand(commands: { name: string }[]): string | null {
  return ["compact", "compress"].find((name) => commands.some((c) => c.name === name)) ?? null;
}

export interface ContextReport { rows: { name: string; tokens: number }[]; compactsAt: number | null; at?: number }

const REPORT = "## Context Usage";
const count = (text: string): number | null => {
  const m = /^([\d.,]+)\s*([km]?)$/i.exec(text.trim());
  const n = m ? Number(m[1].replace(/,/g, "")) : NaN;
  return Number.isFinite(n) ? n * ({ k: 1e3, m: 1e6 }[m![2].toLowerCase()] ?? 1) : null;
};

/**
 * Claude Code's answer to /context, when it is one. "(deferred)" rows are not in the context, and the
 * free space is left out because it is measured against the auto-compact window, not the model's size.
 */
export function readContextReport(text: string): Omit<ContextReport, "at"> | null {
  if (!text.trimStart().startsWith(REPORT)) return null;
  const total = count(/\*\*Tokens:\*\*\s*[^/\n]+\/\s*([\d.,]+\s*[km]?)/i.exec(text)?.[1] ?? "");
  const table = text.slice(text.indexOf("| Category |")).split(/\n\s*\n/)[0];
  if (!text.includes("| Category |")) return null;
  let buffer: number | null = null;
  const rows: ContextReport["rows"] = [];
  for (const line of table.split("\n").slice(2)) {
    const [, name = "", amount = ""] = line.split("|").map((cell) => cell.trim());
    const n = count(amount);
    if (!name || n === null) continue;
    if (/^autocompact buffer$/i.test(name)) buffer = n;
    else if (!/^free space$|\(deferred\)$/i.test(name) && n > 0) rows.push({ name, tokens: n });
  }
  if (!rows.length) return null;
  return { rows: rows.sort((a, b) => b.tokens - a.tokens), compactsAt: total !== null && buffer !== null && total > buffer ? total - buffer : null };
}

/** The newest report in the chat. Only an answer to /context itself counts, not a text that looks like one. */
export function lastContextReport(items: ChatItem[]): ContextReport | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.kind !== "agent" || !item.text.trimStart().startsWith(REPORT)) continue;
    const asked = items.slice(0, i).reverse().find((x) => x.kind === "user");
    const report = asked?.kind === "user" && asked.text.trim() === "/context" ? readContextReport(item.text) : null;
    if (report) return { ...report, at: item.at };
  }
  return null;
}

const COLORS = ["bg-blue-500", "bg-violet-500", "bg-teal-500", "bg-amber-500", "bg-rose-500", "bg-green-500", "bg-foreground/70"];

export interface ContextGaugeProps {
  state?: SessionState;
  agentId?: string;
  /** The model in use; the size of another model's context is not shown for it. */
  model?: string;
  /** Why a message cannot wait for the running turn, or null. */
  waitProblem?: string | null;
  /** Sends one of the provider's own commands as a message. */
  onCommand: (name: string) => void;
}

/** How full the chat's context is: a pill beside the model, and what is known about it when pressed. */
export function ContextGauge({ state, agentId, model, waitProblem, onCommand }: ContextGaugeProps) {
  const usage = state?.transcript.usage ?? null;
  // The model the numbers were reported for: after a change its size is unknown until the provider reports again.
  const seen = useRef<{ usage: Usage | null; model?: string }>({ usage: null });
  if (seen.current.usage !== usage || seen.current.model === undefined) seen.current = { usage, model };
  const fill = fillOf(usage, state?.changing == null && seen.current.model === model);
  if (!state || !fill) return null;

  const { used, size, percent } = fill;
  const commands = state.transcript.commands;
  const compact = compactCommand(commands);
  const running = state.phase === "turn";
  const canAsk = (running && !waitProblem) || state.phase === "ready" || state.phase === "ended";
  const claude = agentId === "claude-code";
  const width = `${Math.min(100, Math.max(percent ?? 0, 4))}%`;
  const said = percent !== null ? `${percentText(percent)} used` : used !== null ? `${tokens(used)} tokens used` : "Shows after the next answer";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="comp-agent-chat-context flex h-8 shrink-0 items-center rounded-lg px-1.5 hover:bg-foreground/5 data-[state=open]:bg-foreground/5"
          aria-label={`Context: ${said}`} title={`Context: ${said}`}>
          <span className={`comp-agent-chat-context__pill block h-2 w-7 overflow-hidden rounded-full border border-foreground/70 ${percent === null ? "border-dashed" : ""}`}>
            {percent !== null && <span className={`comp-agent-chat-context__fill block h-full ${percent >= 90 ? "bg-destructive" : "bg-foreground/70"}`} style={{ width: `max(4px, ${width})` }} />}
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" collisionPadding={4} className="comp-agent-chat-context__popup w-72 max-w-[calc(100vw-8px)] p-2">
        <Details used={used} size={size} percent={percent} said={said} width={width} report={claude ? lastContextReport(state.transcript.items) : null} compacted={state.transcript.compacted} />
        {compact && (
          <DropdownMenuItem className="comp-agent-chat-context__compact mt-2 justify-center border border-border" disabled={!canAsk} onSelect={() => onCommand(compact)}>
            <span className="min-w-0 wrap-anywhere">{running ? "Compact after this turn" : "Compact session"}</span>
          </DropdownMenuItem>
        )}
        {claude && commands.some((c) => c.name === "context") && (
          <DropdownMenuItem className="comp-agent-chat-context__ask mt-1 justify-center" disabled={!canAsk} onSelect={() => onCommand("context")}>
            <span className="min-w-0 wrap-anywhere">Ask what fills it</span>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Details({ used, size, percent, said, width, report, compacted }: Fill & { said: string; width: string; report: ContextReport | null; compacted?: Compaction }) {
  // The parts are drawn against the same size as the percent above them. From before a compaction they are no longer true.
  const old = !!compacted && !(report?.at && report.at > compacted.at);
  const parts = size !== null && !old ? report?.rows ?? [] : [];
  const left = report?.compactsAt != null && used !== null ? report.compactsAt - used : null;
  return (
    <div className="comp-agent-chat-context__details px-1 pt-0.5">
      <div className="comp-agent-chat-context__head flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="font-medium">Context</span>
        <span className="comp-agent-chat-context__said">{said}</span>
      </div>
      {used !== null && size !== null && <div className="comp-agent-chat-context__numbers opacity-70">{tokens(used)} / {tokens(size)}</div>}
      {percent !== null && (
        <div className="comp-agent-chat-context__bar mt-2 flex h-2 overflow-hidden rounded-full bg-foreground/10" role="img" aria-label={said}>
          {parts.length
            ? parts.map((p, i) => <span key={p.name} className={`h-full shrink-0 ${COLORS[i % COLORS.length]}`} style={{ width: `${(p.tokens / size!) * 100}%` }} />)
            : <span className={`h-full ${percent >= 90 ? "bg-destructive" : "bg-foreground/70"}`} style={{ width }} />}
        </div>
      )}
      {parts.length > 0 && (
        <div className="comp-agent-chat-context__parts mt-2">
          {parts.map((p, i) => (
            <div key={p.name} className="comp-agent-chat-context__part flex items-center gap-2">
              <span className={`size-2 shrink-0 rounded-full ${COLORS[i % COLORS.length]}`} />
              <span className="min-w-0 flex-1 truncate" title={p.name}>{p.name}</span>
              <span className="shrink-0 opacity-70">{tokens(p.tokens)}</span>
            </div>
          ))}
          {report?.at ? <Asked at={report.at} /> : null}
        </div>
      )}
      {left !== null && left > 0 && <div className="comp-agent-chat-context__auto mt-2 opacity-70">{tokens(left)} until auto-compact</div>}
      {compacted && <Compacted {...compacted} />}
    </div>
  );
}

function Compacted({ at, before, after }: Compaction) {
  return <div className="comp-agent-chat-context__compacted mt-1 opacity-70">Compacted {useAgo(at)}: {tokens(before)} to {tokens(after)}</div>;
}

function Asked({ at }: { at: number }) {
  return <div className="comp-agent-chat-context__asked mt-1 opacity-70">Parts as of {useAgo(at)}</div>;
}
