/**
 * Agents called from chats: finds what a message calls, gives each agent its
 * chat and its request, watches those chats, and sends the reports back to the
 * chat that called. What a call is and what became of it is decided in
 * acp/calls.ts; the database lets one page do each step (backend calls.rs).
 * docs/agent-teams-phase1-plan.md; calls a chat's own model makes: agent-teams-phase2-plan.md.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentInfo, AgentSession, CalledAs, SessionState } from "./acp/session.js";
import type { ChatQueue, QueuedMessage, QueueView } from "./acp/queue.js";
import { calledAgents, callOutcome, cutReport, goesOn, groupsOf, isOpen, MAX_WORKING, reportMessage, requestText, splitRequest, takeNotes, type AgentCall, type AgentProfile } from "./acp/calls.js";
import { identityText, type SavedAgent } from "./acp/identity.js";
import { guideText, needsGuide } from "./acp/callGuide.js";
import { agentsNow, agentWorks, type Transcript } from "./acp/transcript.js";

export const CALLS_EVENT = "@rightplace/agent-chat.calls";
/** How often a call that waits for something is looked at again. */
const LOOK_MS = 5_000;
/** How often the agents are asked for again while they cannot be read (their Applet is not there yet, or not allowed yet). */
const RETRY_MS = 15_000;
/** A call of a chat's model that no window started in this long is not started any more. */
const STALE_MS = 600_000;
/** An agent whose own sub-agents go on after its turn has answered when nothing more came for this long. */
const QUIET_MS = 60_000;
/** A page that took a call and did not hand it over in this long gave it up (backend CLAIM_MS). */
const CLAIM_MS = 30_000;

export interface SavedAgentRow { resourceId: string; name: string; role: string | null; color: string | null; provider: string | null; portrait?: string | null }
export interface CallChat {
  id: string; agentId: string; title: string; cwd?: string | null; archivedAt?: number | null;
  parentChatId?: string | null; profile?: AgentProfile | null; identity?: string | null;
}

export interface AgentCallsEnv {
  /** A method of this Applet, for the chats of this Resource. */
  call(verb: string, params?: Record<string, unknown>): Promise<unknown>;
  /** A method that reaches the project, not one Resource. */
  wide(verb: string, params?: Record<string, unknown>): Promise<unknown>;
  emit(event: string, payload: unknown): Promise<unknown>;
  listen(event: string, handler: () => void): Promise<() => void>;
  projectId: string | null;
  resourceId: string;
  /** The providers that are on; null while they are not known. */
  providers: AgentInfo[] | null;
  /** The provider list could not be read: nothing is said about a provider that is missing. */
  providersUnknown: boolean;
  chats: CallChat[];
  chatsLoaded: boolean;
  states: Record<string, SessionState>;
  queueViews: Record<string, QueueView>;
  session(chatId: string): AgentSession | undefined;
  queue(chatId: string): ChatQueue | undefined;
  /** Runs a chat's session on this page, without showing it. */
  run(chat: CallChat): Promise<void>;
  /** Makes and starts a chat of an agent under another chat; answers its id. */
  createChat(parentChatId: string, agent: SavedAgent, provider: AgentInfo, request: string): Promise<string>;
  onError(cause: unknown): void;
}

/** The tokens the agent of a chat used for the chat that calls it, and what all agents of that chat may use. */
export interface Used { id: string; chatId: string; used: number; budget: number }

/** Whether sub-agents of the last turn that outlive it still work, or may: one of their steps runs, or something came just now. */
function goesOnAlone(transcript: Transcript, lastAt: number): boolean {
  const agents = agentsNow(transcript).filter((item) => item.agent.outlives);
  return agents.some((item) => agentWorks(transcript, item)) || (agents.length > 0 && Date.now() - lastAt < QUIET_MS);
}

/** What `prepare` found: the message calls these agents, all of them ready to be called. */
export interface Prepared { agents: { agent: SavedAgent; provider: AgentInfo }[] }

const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export const profileOf = (agent: SavedAgent): AgentProfile => ({ id: agent.resourceId, name: agent.name, color: agent.color });

export function useAgentCalls(env: AgentCallsEnv) {
  const { call, wide, emit, listen, projectId, providers, providersUnknown, chats, chatsLoaded, states, queueViews } = env;
  const latest = useRef(env);
  latest.current = env;
  const [saved, setSaved] = useState<{ available: boolean; agents: SavedAgentRow[] }>({ available: false, agents: [] });
  const [calls, setCalls] = useState<AgentCall[]>([]);
  const [used, setUsed] = useState<Used[]>([]);
  const savedRef = useRef(saved.agents);
  savedRef.current = saved.agents;
  const callsRef = useRef(calls);
  callsRef.current = calls;
  const [tick, setTick] = useState(0);

  const loadSaved = useCallback(async () => {
    if (!projectId) return null;
    const listed = (await wide("listSavedAgents", { projectId }).catch(() => null)) as typeof saved | null;
    if (listed) setSaved((prev) => (JSON.stringify(prev) === JSON.stringify(listed) ? prev : { available: listed.available === true, agents: listed.agents ?? [] }));
    return listed?.agents ?? null;
  }, [wide, projectId]);
  useEffect(() => {
    void loadSaved();
    const onShow = () => { if (document.visibilityState === "visible") void loadSaved(); };
    window.addEventListener("focus", onShow);
    document.addEventListener("visibilitychange", onShow);
    const timer = saved.available ? undefined : window.setInterval(onShow, RETRY_MS);
    return () => { window.removeEventListener("focus", onShow); document.removeEventListener("visibilitychange", onShow); window.clearInterval(timer); };
  }, [loadSaved, saved.available]);

  const loadCalls = useCallback(async () => {
    const listed = (await call("listCalls").catch(() => null)) as { calls?: AgentCall[]; used?: Used[] } | null;
    if (listed) { setCalls(listed.calls ?? []); setUsed(listed.used ?? []); }
  }, [call]);
  useEffect(() => {
    let live = true;
    let stop: (() => void) | undefined;
    void loadCalls();
    void listen(CALLS_EVENT, () => void loadCalls()).then((off) => { if (live) stop = off; else off(); }).catch(() => {});
    return () => { live = false; stop?.(); };
  }, [listen, loadCalls]);
  const changed = useCallback(async () => {
    await loadCalls();
    void emit(CALLS_EVENT, {}).catch(() => {});
  }, [loadCalls, emit]);

  /** One agent as it is now, with its provider. Throws, in words, when it cannot be called. */
  const readAgent = useCallback(async (resourceId: string): Promise<Prepared["agents"][number]> => {
    const agent = (await wide("getSavedAgent", { agent: resourceId })) as SavedAgent;
    if (!agent.provider) throw new Error(`${agent.name} has no provider yet. Open ${agent.name} and choose one.`);
    const provider = latest.current.providers?.find((p) => p.id === agent.provider);
    if (!provider) throw new Error(`${agent.name} works with ${agent.provider}, which is not turned on. Turn it on in Settings > Providers, or choose another for ${agent.name}.`);
    return { agent, provider };
  }, [wide]);

  /** The agents `text` calls, read as they are now; null when it calls none. Throws, in words, when one cannot be called. */
  const prepare = useCallback(async (text: string, parentChatId: string | null): Promise<Prepared | null> => {
    const called = calledAgents(text, saved.agents);
    if (!called.length) return null;
    const working = callsRef.current.filter((c) => c.parentChatId === parentChatId && isOpen(c)).length;
    if (working + called.length > MAX_WORKING) throw new Error(`At most ${MAX_WORKING} agents work for one chat at a time. ${working ? `${working} still ${working === 1 ? "works" : "work"}.` : ""}`.trim());
    return { agents: await Promise.all(called.map((row) => readAgent(row.resourceId))) };
  }, [saved, readAgent]);

  /** The agent's chat under the calling one, running here: the one it has, else a new one. */
  const chatFor = useCallback(async (parentChatId: string, { agent, provider }: Prepared["agents"][number], request: string): Promise<string> => {
    const before = latest.current.chats.find((c) => c.parentChatId === parentChatId && c.profile?.id === agent.resourceId && c.agentId === provider.id && !c.archivedAt);
    // A chat that is open but not running here is started by its queue's first message.
    if (before && !latest.current.session(before.id)) await latest.current.run(before);
    return before?.id ?? latest.current.createChat(parentChatId, agent, provider, request);
  }, []);
  /** Hands a request over to the agent's chat. */
  const handOver = useCallback(async (callId: string, chatId: string, title: string, message: QueuedMessage, data: string[]): Promise<void> => {
    const queue = latest.current.queue(chatId);
    const session = latest.current.session(chatId);
    if (!queue || !session) return;
    const { phase } = session.snapshot;
    await queue.add({ ...message, text: requestText(callId, title, message.text), typed: message.text }, data, phase !== "turn" && phase !== "ready").catch((cause) => latest.current.onError(cause));
    if (phase === "ended" || phase === "failed") void session.restart();
  }, []);

  /** Calls the agents of a prepared message from a saved chat. */
  const send = useCallback(async (parentChatId: string, title: string, message: QueuedMessage, data: string[], { agents }: Prepared): Promise<void> => {
    const { text } = message;
    const made: { id: string; chatId: string }[] = [];
    for (const agent of agents) made.push({ id: newId("call"), chatId: await chatFor(parentChatId, agent, text) });
    await call("addCalls", { groupId: newId("group"), parentChatId, text, calls: made });
    await changed();
    for (const { id, chatId } of made) await handOver(id, chatId, title, message, data);
  }, [call, changed, chatFor, handOver]);

  /** Starts a call a chat's own model made, on the one page that takes it. */
  const begin = useCallback(async (item: AgentCall, parent: CallChat): Promise<void> => {
    if (((await call("claimCall", { id: item.id })) as { claimed?: boolean } | null)?.claimed !== true) return;
    const failed = async (report: string) => { await call("settleCall", { id: item.id, state: "failed", report }); };
    try {
      if (Date.now() - item.createdAt > STALE_MS) { await failed("No window of this Agent Chat was open to start it."); return; }
      const wanted = (item.agent ?? "").toLowerCase();
      const named = (list: SavedAgentRow[]) => list.find((a) => a.name.trim().toLowerCase() === wanted);
      let list = savedRef.current;
      if (!named(list)) list = (await loadSaved()) ?? list;
      const row = named(list);
      if (!row) { await failed(`There is no agent named ${item.agent}. The agents here: ${list.map((a) => a.name).join(", ") || "none"}.`); return; }
      const request = item.request ?? "";
      const chatId = await chatFor(item.parentChatId, await readAgent(row.resourceId), request);
      // Stopped meanwhile: the request stays here.
      if (((await call("startCall", { id: item.id, chatId })) as { started?: boolean } | null)?.started !== true) return;
      await handOver(item.id, chatId, parent.title, { text: request }, []);
    } catch (cause) {
      await failed(cause instanceof Error ? cause.message : String(cause)).catch((error) => latest.current.onError(error));
    } finally {
      await changed();
    }
  }, [call, chatFor, handOver, readAgent, loadSaved, changed]);

  // Watching: what became of each call that runs, and the messages whose agents have all answered.
  const settling = useRef(new Set<string>());
  const starting = useRef(new Set<string>());
  useEffect(() => {
    if (!chatsLoaded || (providers === null && !providersUnknown)) return;
    const runQuietly = (chat: CallChat | undefined): boolean => {
      if (!chat) return false;
      if (latest.current.session(chat.id)) return true;
      if (!providers?.some((p) => p.id === chat.agentId) || starting.current.has(chat.id)) return false;
      starting.current.add(chat.id);
      void latest.current.run(chat).catch((cause) => latest.current.onError(cause)).finally(() => starting.current.delete(chat.id));
      return false;
    };
    const settle = async (item: AgentCall, state: string, said: string) => {
      if (settling.current.has(item.id)) return;
      settling.current.add(item.id);
      try {
        const { report, notes } = takeNotes(said);
        const answer = (await call("settleCall", { id: item.id, state, report: cutReport(report || "It only left itself a note."), tokens: latest.current.session(item.chatId)?.lastTurnTokens ?? 0 })) as { settled?: boolean } | null;
        const chat = latest.current.chats.find((c) => c.id === item.chatId);
        if (answer?.settled && chat?.profile) {
          for (const text of notes) await wide("noteForAgent", { agent: chat.profile.id, text: text.slice(0, 1000), chatId: chat.id, chatTitle: chat.title || null }).catch((cause) => latest.current.onError(cause));
        }
        await changed();
      } catch (cause) {
        latest.current.onError(cause);
        settling.current.delete(item.id);
      }
    };
    for (const item of calls) {
      if (item.state === "requested" || (item.state === "starting" && Date.now() - (item.claimedAt ?? 0) > CLAIM_MS)) {
        const parent = chats.find((c) => c.id === item.parentChatId);
        if (!parent || !providers || item.held || settling.current.has(item.id)) continue;
        settling.current.add(item.id);
        void begin(item, parent).catch((cause) => latest.current.onError(cause)).finally(() => settling.current.delete(item.id));
        continue;
      }
      if (item.state !== "running") continue;
      const chat = chats.find((c) => c.id === item.chatId);
      if (!chat) continue;
      if (!runQuietly(chat)) {
        if (!providersUnknown && providers && !providers.some((p) => p.id === chat.agentId)) void settle(item, "failed", "Its provider is not turned on.");
        continue;
      }
      const session = latest.current.session(chat.id)!;
      const facts = session.queueFacts();
      const waiting = queueViews[chat.id];
      if (!waiting) continue;
      const outcome = callOutcome(item.id, {
        items: session.snapshot.transcript.items, phase: facts.phase, known: facts.known, lastTurn: session.lastTurn, error: session.snapshot.error,
        goingOn: goesOnAlone(session.snapshot.transcript, facts.lastAt),
        queued: waiting.rows.some((row) => row.message.text.includes(`id="${item.id}"`)), age: Date.now() - Math.max(item.createdAt, item.claimedAt ?? 0),
      });
      if (outcome) void settle(item, outcome.state, outcome.report);
    }
    for (const group of groupsOf(calls)) {
      const { groupId, parentChatId, text } = group[0]!;
      if (settling.current.has(groupId) || !goesOn(group)) continue;
      const parent = chats.find((c) => c.id === parentChatId);
      if (!parent || !runQuietly(parent)) continue;
      settling.current.add(groupId);
      const nameOf = (c: AgentCall) => chats.find((x) => x.id === c.chatId)?.profile?.name ?? c.agent ?? "Agent";
      const queuedId = newId("q");
      const message = reportMessage(text, group.map((c) => ({ name: nameOf(c), chatId: c.chatId, state: c.state, text: c.report ?? "" })));
      void call("sendReports", { groupId, queuedId, message: { text: message, typed: message } }).then(async (answer) => {
        if ((answer as { sent?: boolean } | null)?.sent) await latest.current.queue(parentChatId)?.expect(queuedId);
        await changed();
      }).catch((cause) => { latest.current.onError(cause); });
    }
  }, [calls, chats, chatsLoaded, states, queueViews, providers, providersUnknown, tick, call, wide, changed, begin]);
  const waiting = calls.some(isOpen);
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => setTick((n) => n + 1), LOOK_MS);
    return () => window.clearInterval(timer);
  }, [waiting]);

  /** Who a chat's agent is now; null for a plain chat, and for an agent that cannot be read (it is gone, or its Applet is). */
  const identityOf = useCallback(async (chat: CallChat): Promise<CalledAs | null> => {
    if (!chat.profile) return null;
    const agent = (await wide("getSavedAgent", { agent: chat.profile.id }).catch(() => null)) as SavedAgent | null;
    return agent && calledAs(call, chat.id, agent, chat.identity ?? null);
  }, [wide, call]);

  /**
   * Before any page sends a request to an agent: the agent is read again, with
   * what its provider was told last, so it is called as it is now, whichever
   * window sends. The model of a plain chat where agents are spoken of is told
   * how it can call them.
   */
  const beforeSending = useCallback(async (chatId: string, text: string): Promise<void> => {
    const asked = splitRequest(text) !== null;
    const agents = savedRef.current;
    if (!asked && !needsGuide(text, agents, latest.current.session(chatId)?.snapshot.transcript.items ?? [])) return;
    const listed = (await call("listChats").catch(() => null)) as { chats?: CallChat[] } | null;
    const chat = listed?.chats?.find((c) => c.id === chatId);
    if (!asked) {
      if (!chat || chat.parentChatId) return;
      const { key } = ((await call("callKey", { id: chatId }).catch(() => null)) ?? {}) as { key?: string };
      if (key) latest.current.session(chatId)?.guide({ text: guideText(agents, latest.current.resourceId, key), given: chat.identity ?? null, onGiven: (hash) => { void call("setIdentity", { id: chatId, hash }).catch(() => {}); } });
      return;
    }
    const as = chat ? await identityOf(chat) : null;
    if (as) latest.current.session(chatId)?.callAs(as);
  }, [call, identityOf]);

  const dismiss = useCallback((groupId: string) => {
    void call("dismissCalls", { groupId }).then(changed).catch((cause) => latest.current.onError(cause));
  }, [call, changed]);
  /** Ends all agents of a chat and the chat's own turn; nothing of their calls goes on. */
  const stopAll = useCallback(async (parentChatId: string): Promise<void> => {
    await call("stopCalls", { id: parentChatId });
    const { chats: all, queue, session } = latest.current;
    await Promise.all(all.filter((c) => c.id === parentChatId || c.parentChatId === parentChatId).map(async ({ id }) => {
      await queue(id)?.changed();
      if (session(id)?.snapshot.phase === "turn") await queue(id)?.stop();
    }));
    await changed();
  }, [call, changed]);
  const allowMore = useCallback(async (parentChatId: string): Promise<void> => {
    await call("allowMore", { id: parentChatId });
    await changed();
  }, [call, changed]);
  /** An agent of this project by its Resource, also one made since the list was read. */
  const find = useCallback(async (resourceId: string): Promise<SavedAgentRow | null> => {
    const known = () => savedRef.current.find((a) => a.resourceId === resourceId) ?? null;
    return known() ?? (await loadSaved())?.find((a) => a.resourceId === resourceId) ?? null;
  }, [loadSaved]);

  return useMemo(() => ({ saved: saved.agents, find, calls, used, prepare, send, identityOf, beforeSending, dismiss, stopAll, allowMore, reload: changed }),
    [saved, find, calls, used, prepare, send, identityOf, beforeSending, dismiss, stopAll, allowMore, changed]);
}
export type AgentCalls = ReturnType<typeof useAgentCalls>;

export function calledAs(call: AgentCallsEnv["call"], chatId: string, agent: SavedAgent, given: string | null): CalledAs {
  return {
    text: identityText(agent), given, model: agent.model, mode: agent.mode, silos: (agent.silos ?? []).map((silo) => silo.id),
    onGiven: (hash) => { void call("setIdentity", { id: chatId, hash }).catch(() => {}); },
  };
}
