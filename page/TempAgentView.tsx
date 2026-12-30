/** A provider's own sub-agent, opened over the chat that it works for: read only, nothing can be written to it. */
import { useEffect, useRef } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@rightplace/ui";
import type { AgentItem, Transcript } from "./acp/transcript.js";
import { AgentFace, tempFacts, Temporary, TempStatus } from "./AgentCallCards.js";
import { Markdown } from "./Markdown.js";
import { AgentSteps } from "./Thread.js";
import { canFind, ThreadFind } from "./ThreadFind.js";

export function TempAgentView({ item, transcript, openLink, onBack }: { item: AgentItem; transcript: Transcript; openLink: (href: string) => void; onBack: () => void }) {
  const { agent } = item;
  const back = useRef<HTMLButtonElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => { back.current?.focus(); }, [item.toolCallId]);
  const facts = tempFacts(transcript, item);
  const steps = transcript.steps[item.toolCallId]?.length ?? 0;
  return (
    <section className="comp-temp-agent absolute inset-0 z-10 flex min-w-0 flex-col bg-background" aria-label={`${agent.name}, temporary agent`}
      onKeyDown={(e) => {
        // With the find bar open, Escape closes the bar.
        if (e.key === "Escape" && !e.currentTarget.querySelector(".comp-find-bar")) { e.stopPropagation(); onBack(); }
      }}>
      <div className="comp-temp-agent__bar flex shrink-0 items-center gap-2 border-b border-border/40 px-4" style={{ height: "var(--toolbar-height)" }}>
        <Button ref={back} variant="ghost" size="sm" className="comp-temp-agent__back h-6 shrink-0" onClick={onBack}><ArrowLeft />Back</Button>
        <AgentFace profile={{ name: agent.name, color: "#64748b" }} />
        <span className="comp-temp-agent__name min-w-0 truncate font-medium">{agent.name}</span>
        <Temporary />
        <span className="ml-auto" />
        <TempStatus transcript={transcript} item={item} />
      </div>
      <div className="comp-temp-agent__area relative flex min-h-0 flex-1 flex-col">
        {canFind && <ThreadFind key={item.toolCallId} scroller={scroller} who={agent.name} />}
        <div ref={scroller} className="comp-temp-agent__body relative min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto flex w-full max-w-(--agent-chat-width) flex-col gap-4">
          {facts && <p className="comp-temp-agent__facts wrap-anywhere opacity-70">{facts}</p>}
          {agent.task && <div className="comp-temp-agent__task whitespace-pre-wrap wrap-anywhere rounded-2xl bg-foreground/5 px-3.5 py-2">{agent.task}</div>}
          <AgentSteps item={item} transcript={transcript} openLink={openLink} />
          {agent.report && <div className="comp-temp-agent__report min-w-0"><Markdown id={`${item.id}:report`} text={agent.report} openLink={openLink} /></div>}
          {!steps && !agent.report && <p className="comp-temp-agent__none opacity-70">The provider tells nothing more about this agent.</p>}
        </div>
        </div>
      </div>
    </section>
  );
}
