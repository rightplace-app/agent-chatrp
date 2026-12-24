/** A team at work in a chat: who leads and which plan, every step with its agents, and what was thought of it. */
import { useContext, type ReactNode } from "react";
import { Button } from "@rightplace/ui";
import type { AgentCall } from "./acp/calls.js";
import { isOpen } from "./acp/calls.js";
import type { SessionState } from "./acp/session.js";
import { addressIn, answersOf, memberName, stepName, type Plan, type TeamRun } from "./acp/team.js";
import { AgentFace, CallsContext, callStatus, HeadLine, Status, type RoundChoice } from "./AgentCallCards.js";

export interface TeamActions {
  onStart(plan: Plan, isNew: boolean): void;
  onNote(note: { good?: (boolean | null)[]; keep?: true; closed?: true }): void;
  onChoose(choice: RoundChoice): void;
  onDismiss(): void;
}

export function TeamBlock({ group, states, onStart, onNote, onChoose, onDismiss }: { group: AgentCall[]; states: Record<string, SessionState> } & TeamActions) {
  const { groupId, text, team, delivered, decider } = group[0]!;
  const run = team as TeamRun;
  const { plan, phase } = run;
  const held = group.some((c) => c.held), done = phase === "done";
  const now = Math.max(0, ...group.map((c) => c.step ?? 0));
  const leaderCalls = group.filter((c) => c.agent === run.leader && ((c.step ?? 0) === 0 || (c.step ?? 0) > (plan?.steps.length ?? 0)));
  const lead = leaderCalls[leaderCalls.length - 1];
  const leader = memberName(run, run.leader.slice(run.leader.indexOf("/") + 1));
  const where = held ? "Stopped" : done ? "Finished" : phase === "confirm" ? "Waiting for you" : phase === "choose" ? `${leader} is choosing a plan` : phase === "judge" ? `${leader} is writing the result` : `Step ${now} of ${plan?.steps.length ?? now}`;
  return (
    <section className="comp-team-block" data-rp-id={groupId} data-rp-type="agent-chat.team-run" data-rp-label={`${run.name}: ${text.slice(0, 60)}`} aria-label={run.name}>
      {!delivered && text && <div className="mb-3 flex justify-end"><div className="comp-agent-chat-item__text max-w-[80%] whitespace-pre-wrap wrap-anywhere rounded-2xl bg-foreground/5 px-3.5 py-2">{text}</div></div>}
      <div className="flex flex-col gap-3 rounded-xl border border-border p-3">
        <div className="comp-team-block__head flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 truncate font-semibold">{run.name}</span>
          {plan && <span className="min-w-0 truncate opacity-70">{plan.name}{run.isNew ? " (new plan)" : ""}</span>}
          <span className={`ml-auto min-w-0 wrap-anywhere ${phase === "confirm" && !held ? "font-medium text-amber-600 dark:text-amber-400" : "opacity-70"}`} role="status">{where}</span>
        </div>
        <div className="comp-team-block__leader flex flex-col gap-1">
          <Row chatId={lead?.chatId ?? ""} name={leader} id={run.leader} note="leads">{lead && isOpen(lead) && <Status {...callStatus(lead, states[lead.chatId])} />}</Row>
          {run.why && <p className="whitespace-pre-wrap wrap-anywhere opacity-80">{run.why}</p>}
          {phase === "confirm" && !held && !plan && run.problem && <p className="wrap-anywhere text-amber-600 dark:text-amber-400">{leader} chose no plan that can be used: {run.problem}</p>}
        </div>
        {plan && <ol className="comp-team-block__steps flex flex-col gap-3">
          {plan.steps.map((step, i) => {
            const answers = answersOf(group, i + 1);
            return (
              <li key={i} className={`comp-team-block__step flex flex-col gap-1 border-l-2 pl-3 ${now === i + 1 && !done ? "border-foreground" : "border-border"} ${now < i + 1 ? "opacity-70" : ""}`}>
                <span className="font-medium">{stepName(step, i)}</span>
                {step.agents.map((m) => {
                  const calls = group.filter((c) => (c.step ?? 0) === i + 1 && c.agent === addressIn(run, m.agent)), last = calls[calls.length - 1];
                  const said = answers.find((a) => a.agent === addressIn(run, m.agent))?.text;
                  return (
                    <div key={m.agent} className="flex flex-col gap-0.5">
                      <Row chatId={last?.chatId ?? ""} name={memberName(run, m.agent)} id={addressIn(run, m.agent)} note={(last?.stage ?? 1) > 1 && last && isOpen(last) ? "reads the others" : ""}>{last && <Status {...callStatus(last, states[last.chatId])} />}</Row>
                      {said ? <p className="line-clamp-3 whitespace-pre-wrap wrap-anywhere opacity-80">{said}</p> : m.part && !last && <p className="line-clamp-2 wrap-anywhere">{m.part}</p>}
                    </div>
                  );
                })}
                {!step.agents.length && <span className="opacity-70">Nobody yet</span>}
                {done && step.agents.length > 0 && (
                  <div className="comp-team-block__judge flex flex-wrap items-center gap-x-3 gap-y-1">
                    {run.judged?.[i] && <span className="min-w-0 wrap-anywhere opacity-70">{leader}: {run.judged[i]}</span>}
                    {delivered && <span className="ml-auto flex min-w-0 flex-wrap gap-1" role="group" aria-label={`How was ${stepName(step, i)}?`}>
                      {([["Good", true], ["Not good", false]] as const).map(([label, value]) => (
                        <button key={label} type="button" aria-pressed={run.good?.[i] === value} className={`rounded px-2 ${run.good?.[i] === value ? "bg-foreground/10 font-medium" : "hover:bg-foreground/5"}`}
                          onClick={() => onNote({ good: plan.steps.map((_, n) => (n === i ? (run.good?.[i] === value ? null : value) : run.good?.[n] ?? null)) })}>{label}</button>
                      ))}</span>}
                  </div>
                )}
              </li>
            );
          })}
        </ol>}
        {phase === "confirm" && !held && (
          <div className="comp-team-block__confirm flex flex-wrap items-center gap-2">
            {plan && <Button size="sm" onClick={() => onStart(plan, true)}>Start</Button>}
            {run.plans.map((p) => <Button key={p.id} size="sm" variant="outline" className="max-w-full min-w-0" title={p.when || undefined} onClick={() => onStart(p, false)}><span className="truncate">Use {p.name}</span></Button>)}
            <Button size="sm" variant="ghost" onClick={onDismiss}>Cancel</Button>
          </div>
        )}
        {done && !delivered && decider === "person" && <p role="status" className="whitespace-pre-wrap wrap-anywhere">{run.result}{"\n\n"}Your decision: write it in the message box. The answers go with it.</p>}
        {!done && !held && phase !== "confirm" && (
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Who decides"><span className="mr-1 opacity-70">Who decides</span>
            {([["This chat", "chat"], ["I decide", "person"]] as const).map(([label, value]) => <button key={value} type="button" aria-pressed={(decider ?? "chat") === value} className={`rounded px-2 ${(decider ?? "chat") === value ? "bg-foreground/10 font-medium" : "hover:bg-foreground/5"}`} onClick={() => onChoose({ decider: value })}>{label}</button>)}</div>
        )}
        {delivered && (
          <div className="comp-team-block__end flex flex-wrap items-center gap-2">
            {run.isNew ? <><Button size="sm" className="max-w-full min-w-0" onClick={() => onNote({ keep: true })}><span className="truncate">Keep this plan</span></Button><span className="opacity-70">New plans stay in the team only when you keep them.</span></> : <span className="opacity-70">{leader} reads this the next time a plan is chosen.</span>}
            <Button size="sm" variant="ghost" className="ml-auto max-w-full min-w-0" onClick={() => onNote({ closed: true })}><span className="truncate">Put away</span></Button>
          </div>
        )}
        {held && !delivered && <div className="flex items-center gap-2"><span className="opacity-70">You stopped the team, so nothing was sent on.</span><Button size="sm" variant="ghost" onClick={onDismiss}>Dismiss</Button></div>}
      </div>
    </section>
  );
}

/** An agent of the team; opens its chat when it has one. */
function Row({ chatId, name, id, note, children }: { chatId: string; name: string; id: string; note: string; children?: ReactNode }) {
  const view = useContext(CallsContext);
  const open = chatId ? view.open(chatId) : null;
  return (
    <button type="button" disabled={!open} title={open ? `Open ${name}'s chat` : undefined} onClick={() => open?.()} data-rp-id={chatId || id} data-rp-type="agent-chat.called-agent" data-rp-label={name}
      className="flex w-full min-w-0 items-center gap-2 rounded text-left hover:bg-foreground/5 disabled:hover:bg-transparent">
      <AgentFace profile={view.profile(chatId) ?? { id, name, color: "#64748b" }} /><HeadLine name={name}>{note && <span className="min-w-0 truncate opacity-70">{note}</span>}{children}</HeadLine>
    </button>
  );
}
