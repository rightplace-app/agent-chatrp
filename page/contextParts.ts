import { useCallback, useRef, useState } from "react";
import { lastContextReport, readContextReport, type ContextReport } from "./contextReport.js";
import type { AgentSession, SessionState } from "./acp/session.js";

/** The parts last asked for, by chat, and the numbers they were asked for. */
const known = new Map<string, { report: ContextReport; for: string }>();
/** One copy at a time, whatever the chat. */
let asking: string | null = null;

const numbersOf = (state: SessionState) => `${state.transcript.usage?.used ?? ""}/${state.transcript.compacted?.at ?? ""}`;

/**
 * What fills a Claude Code chat. `look` (the popup was opened) asks a hidden copy of the chat when the numbers
 * changed since the last answer; the answer costs the provider no tokens and leaves nothing in the chat.
 */
export function useContextParts(session: AgentSession | undefined, state: SessionState | undefined, agentId: string | undefined): { report: ContextReport | null; busy: boolean; look: () => void } {
  const [, redraw] = useState(0);
  const claude = agentId === "claude-code";
  const now = useRef({ session, state });
  now.current = { session, state };
  const look = useCallback(() => {
    const { session, state } = now.current;
    if (!claude || !session || !state || asking !== null) return;
    if ((state.phase !== "ready" && state.phase !== "ended") || !state.transcript.usage?.used || !session.canAskCopy) return;
    const numbers = numbersOf(state);
    if (known.get(session.key)?.for === numbers) return;
    asking = session.key;
    redraw((n) => n + 1);
    void session.askCopy("/context").then((text) => {
      const report = readContextReport(text);
      if (report) known.set(session.key, { report: { ...report, at: Date.now() }, for: numbers });
    }).catch(() => {}).finally(() => { asking = null; redraw((n) => n + 1); });
  }, [claude]);
  if (!claude || !state) return { report: null, busy: false, look };
  // The person may have asked in the chat too: the newer answer counts.
  const typed = lastContextReport(state.transcript.items);
  const asked = session ? known.get(session.key)?.report ?? null : null;
  return { report: (typed?.at ?? 0) > (asked?.at ?? 0) ? typed : asked ?? typed, busy: !!session && asking === session.key, look };
}
