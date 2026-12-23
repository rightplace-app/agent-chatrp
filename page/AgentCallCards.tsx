/** Agents called from a chat, as they show in it: cards in the conversation and one line at its top. */
import { createContext, useContext, useState, type ReactNode } from "react";
import { Button } from "@rightplace/ui";
import { ChevronRight, X } from "lucide-react";
import { goesOn, isOpen, type AgentCall, type AgentProfile, type CallState, type Report } from "./acp/calls.js";
import type { PermissionAsk, SessionState } from "./acp/session.js";
import { PermissionCard } from "./PermissionCard.js";
import { Spinner } from "./Spinner.js";

/** What a card needs to know about the agents' chats; absent where none can be opened. */
export interface CallsView {
  profile(chatId: string): AgentProfile | undefined;
  /** Opens an agent's chat; null when it is gone. */
  open(chatId: string): (() => void) | null;
}
export const CallsContext = createContext<CallsView>({ profile: () => undefined, open: () => null });

/** How each agent of the project looks now, by its Resource; a chat keeps only the name and colour it was called with. */
export interface AgentLook { color: string | null; portrait: string | null }
export const LooksContext = createContext<ReadonlyMap<string, AgentLook>>(new Map());

export function AgentFace({ profile, size = 20 }: { profile: Pick<AgentProfile, "name" | "color"> & { id?: string }; size?: number }) {
  const look = useContext(LooksContext).get(profile.id ?? "");
  if (look?.portrait) return <img className="comp-agent-face comp-agent-face--portrait shrink-0 rounded-md object-cover" src={look.portrait} alt="" draggable={false} style={{ width: size, height: size }} />;
  return (
    <span className="comp-agent-face flex shrink-0 items-center justify-center rounded-md font-semibold text-white" aria-hidden
      style={{ background: look?.color || profile.color || "#64748b", width: size, height: size, fontSize: Math.round(size * 0.6), lineHeight: 1 }}>
      {[...profile.name.trim()][0]?.toUpperCase() ?? "?"}
    </span>
  );
}

const SAYS: Record<CallState, string> = { requested: "Starting", starting: "Starting", running: "Working", reported: "Reported", failed: "Did not finish", stopped: "Stopped" };

/** What a called agent does now, in words, from its chat. */
export function callStatus(call: Pick<AgentCall, "state">, state: SessionState | undefined): { text: string; tone: "run" | "wait" | "ok" | "bad" } {
  if (call.state === "requested" || call.state === "starting") return { text: SAYS[call.state], tone: "run" };
  if (call.state !== "running") return { text: SAYS[call.state], tone: call.state === "reported" ? "ok" : "bad" };
  if (state?.permissions.length) return { text: "Waiting for you", tone: "wait" };
  if (state?.phase === "auth") return { text: "Sign-in needed", tone: "wait" };
  if (!state || state.phase === "starting") return { text: "Starting", tone: "run" };
  return { text: SAYS.running, tone: "run" };
}

function Status({ text, tone }: { text: string; tone: "run" | "wait" | "ok" | "bad" }) {
  return (
    <span className={`comp-agent-call__status comp-agent-call__status--${tone} flex shrink-0 items-center gap-1.5 ${tone === "wait" ? "font-medium text-amber-600 dark:text-amber-400" : "opacity-70"}`}>
      {tone === "run" ? <Spinner size={12} /> : <span className={`size-2 rounded-full ${tone === "ok" ? "bg-green-600" : tone === "wait" ? "bg-amber-500" : "bg-foreground/40"}`} />}{text}
    </span>
  );
}

function Card({ chatId, name, status, children }: { chatId: string; name: string; status: ReactNode; children?: ReactNode }) {
  const view = useContext(CallsContext);
  const profile = view.profile(chatId) ?? { name, color: "#64748b" };
  const open = view.open(chatId);
  return (
    <div className="comp-agent-call rounded-xl border border-border px-3 py-2" data-rp-id={chatId} data-rp-type="agent-chat.called-agent" data-rp-label={name}>
      <button type="button" className="comp-agent-call__head flex w-full min-w-0 items-center gap-2 rounded text-left hover:bg-foreground/5 disabled:hover:bg-transparent"
        disabled={!open} title={open ? `Open ${name}'s chat` : undefined} onClick={() => open?.()}>
        <AgentFace profile={profile} />
        <span className="comp-agent-call__name min-w-0 truncate font-medium">{name}</span>
        <span className="ml-auto" />
        {status}
        {open && <ChevronRight size={14} className="shrink-0 opacity-70" />}
      </button>
      {children}
    </div>
  );
}

/** The reports of a message that has gone on, read from the conversation. `text` draws Markdown. */
export function ReportCards({ reports, text }: { reports: Report[]; text: (id: string, value: string) => ReactNode }) {
  return (
    <div className="comp-agent-calls mt-3 flex flex-col gap-2">
      {reports.map((r, i) => (
        <Card key={i} chatId={r.chatId} name={r.name} status={<Status {...callStatus({ state: r.state }, undefined)} />}>
          <Fold>{text(`${r.chatId}:${i}`, r.text)}</Fold>
        </Card>
      ))}
    </div>
  );
}

/** A long report shows its beginning. */
function Fold({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  return (
    <div className="comp-agent-call__report mt-2">
      <div className={open ? "" : "max-h-40 overflow-hidden"} ref={(el) => { if (el && !open) setLong(el.scrollHeight > el.clientHeight + 4); }}>{children}</div>
      {(long || open) && <button type="button" className="comp-agent-call__more mt-1 underline underline-offset-2 opacity-70 hover:opacity-100" onClick={() => setOpen((v) => !v)}>{open ? "Show less" : "Show all"}</button>}
    </div>
  );
}

/** A message whose agents still work, or that nobody answered: it has not gone on yet. */
export function PendingCalls({ group, states, onDismiss }: { group: AgentCall[]; states: Record<string, SessionState>; onDismiss: () => void }) {
  const view = useContext(CallsContext);
  const over = !group.some(isOpen);
  const { groupId, text } = group[0]!;
  return (
    <div className="comp-agent-calls comp-agent-calls--pending" data-rp-id={groupId} data-rp-type="agent-chat.message" data-rp-label={(text || "Agents called by this chat").slice(0, 80)}>
      {text && <div className="flex justify-end"><div className="comp-agent-chat-item__text max-w-[80%] whitespace-pre-wrap wrap-anywhere rounded-2xl bg-foreground/5 px-3.5 py-2">{text}</div></div>}
      <div className="mt-3 flex flex-col gap-2">
        {group.map((c) => (
          <Card key={c.id} chatId={c.chatId} name={view.profile(c.chatId)?.name ?? c.agent ?? "Agent"} status={<Status {...callStatus(c, states[c.chatId])} />}>
            {c.request && <p className="comp-agent-call__request mt-1 line-clamp-3 whitespace-pre-wrap wrap-anywhere opacity-70">{c.request}</p>}
            {!isOpen(c) && c.report && <p className="comp-agent-call__report mt-2 line-clamp-4 whitespace-pre-wrap wrap-anywhere opacity-80">{c.report}</p>}
          </Card>
        ))}
      </div>
      {over && !goesOn(group) && (
        <div className="comp-agent-calls__over mt-2 flex items-center gap-2">
          <span className="opacity-70">{group.some((c) => c.held) ? "You stopped the agents, so nothing was sent on." : "No agent answered, so nothing was sent on."}</span>
          <Button variant="ghost" size="sm" onClick={onDismiss}><X />Dismiss</Button>
        </div>
      )}
    </div>
  );
}

export interface ChatAgent { chatId: string; profile: AgentProfile; call: AgentCall | undefined; state: SessionState | undefined; used: number }
/** What all agents of a chat used of the tokens they may. */
export interface AgentUse { used: number; budget: number }

const tokensText = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
/** What an agent's chat cost so far, where its provider says so. */
const costText = (cost: { amount: number; currency: string } | undefined) => (cost && cost.amount > 0 ? `, ${cost.currency === "USD" ? "$" : `${cost.currency} `}${cost.amount.toFixed(2)}` : "");

/** The agents of this chat at its top: who, how many wait for the person, and their requests, answered here. */
export function AgentStrip({ agents, use, turn, onAnswer, onStop, onMore }: {
  agents: ChatAgent[];
  use: AgentUse | null;
  /** The chat's own model works. */
  turn: boolean;
  onAnswer: (chatId: string, ask: PermissionAsk, optionId: string) => void;
  onStop: () => void;
  onMore: () => void;
}) {
  const [open, setOpen] = useState(false);
  const view = useContext(CallsContext);
  if (!agents.length) return null;
  const asking = agents.filter((a) => a.state?.permissions.length);
  const working = agents.filter((a) => a.call || a.state?.phase === "turn");
  const spent = use !== null && use.used >= use.budget;
  return (
    <div className="comp-agent-strip flex max-h-[50%] shrink-0 flex-col border-b border-border/40">
      <button type="button" className="comp-agent-strip__bar flex w-full shrink-0 items-center gap-2 px-4 py-1.5 text-left hover:bg-foreground/5" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="flex shrink-0 -space-x-1">{agents.slice(0, 5).map((a) => <AgentFace key={a.chatId} profile={a.profile} />)}</span>
        <span className="min-w-0 truncate">{agents.length === 1 ? agents[0]!.profile.name : `${agents.length} agents`}{working.length ? `, ${working.length} working` : ""}</span>
        {use && use.used > 0 && <span className={`comp-agent-strip__use min-w-0 shrink truncate ${spent ? "font-medium text-amber-600 dark:text-amber-400" : "opacity-70"}`} title="Tokens the agents of this chat used, as their providers say, and what they may use">{tokensText(use.used)} of {tokensText(use.budget)} tokens</span>}
        {asking.length > 0 && <span className="comp-agent-strip__waiting ml-auto shrink-0 font-medium text-amber-600 dark:text-amber-400">{asking.length} waiting for you</span>}
        <ChevronRight size={14} className={`shrink-0 opacity-70 ${asking.length ? "" : "ml-auto"} ${open ? "rotate-90" : ""}`} />
      </button>
      {spent && (
        <div className="comp-agent-strip__budget flex flex-wrap items-center gap-2 px-4 pb-2">
          <span className="min-w-0">This chat&apos;s model cannot call more agents: they used the tokens they may.</span>
          <Button variant="outline" size="sm" onClick={onMore}>Go on</Button>
        </div>
      )}
      {(open || asking.length > 0) && (
        <div className="comp-agent-strip__body flex flex-col gap-2 overflow-y-auto px-4 pb-3">
          {asking.flatMap((a) => a.state!.permissions.map((ask) => (
            <PermissionCard key={`${a.chatId}:${ask.id}`} title={`${a.profile.name}: ${ask.title}`} options={ask.options} onAnswer={(optionId) => onAnswer(a.chatId, ask, optionId)} />
          )))}
          {open && agents.map((a) => (
            <button key={a.chatId} type="button" className="comp-agent-strip__row flex w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-foreground/5"
              data-rp-id={a.chatId} data-rp-type="agent-chat.called-agent" data-rp-label={a.profile.name} onClick={() => view.open(a.chatId)?.()}>
              <AgentFace profile={a.profile} />
              <span className="min-w-0 truncate">{a.profile.name}</span>
              {a.used > 0 && <span className="min-w-0 truncate opacity-70">{tokensText(a.used)} tokens{costText(a.state?.transcript.usage?.cost)}</span>}
              <span className="ml-auto" />
              {a.call ? <Status {...callStatus(a.call, a.state)} /> : <span className="opacity-70">{a.state?.phase === "turn" ? "Working" : "Idle"}</span>}
            </button>
          ))}
          {open && (working.length > 0 || turn) && <Button variant="outline" size="sm" className="self-end text-destructive" title="Ends the agents and this chat's own turn. Nothing they found is sent on." onClick={onStop}>Stop all</Button>}
        </div>
      )}
    </div>
  );
}
