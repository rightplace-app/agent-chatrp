/**
 * Agents called from chats: finds what a message calls, gives each agent its
 * chat and its request, watches those chats, and sends the reports back to the
 * chat that called. What a call is and what became of it is decided in
 * acp/calls.ts; the database lets one page do each step (backend calls.rs).
 * docs/agent-teams-phase1-plan.md.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentInfo, AgentSession, CalledAs, SessionState } from "./acp/session.js";
import type { ChatQueue, QueuedMessage, QueueView } from "./acp/queue.js";
import { calledAgents, callOutcome, cutReport, groupsOf, MAX_WORKING, reportMessage, requestText, splitRequest, takeNotes, type AgentCall, type AgentProfile } from "./acp/calls.js";
import { identityText, type SavedAgent } from "./acp/identity.js";

export const CALLS_EVENT = "@rightplace/agent-chat.calls";
/** How often a call that waits for something is looked at again. */
const LOOK_MS = 5_000;
/** How often the agents are asked for again while they cannot be read (their Applet is not there yet, or not allowed yet). */
const RETRY_MS = 15_000;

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
    const listed = (await call("listCalls").catch(() => null)) as { calls?: AgentCall[] } | null;
    if (listed) setCalls(listed.calls ?? []);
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

  /** The agents `text` calls, read as they are now; null when it calls none. Throws, in words, when one cannot be called. */
  const prepare = useCallback(async (text: string, parentChatId: string | null): Promise<Prepared | null> => {
    const called = calledAgents(text, saved.agents);
    if (!called.length) return null;
    const working = callsRef.current.filter((c) => c.parentChatId === parentChatId && c.state === "running").length;
    if (working + called.length > MAX_WORKING) throw new Error(`At most ${MAX_WORKING} agents work for one chat at a time. ${working ? `${working} still ${working === 1 ? "works" : "work"}.` : ""}`.trim());
    const agents = await Promise.all(called.map(async (row) => {
      const agent = (await wide("getSavedAgent", { agent: row.resourceId })) as SavedAgent;
      if (!agent.provider) throw new Error(`${agent.name} has no provider yet. Open ${agent.name} and choose one.`);
      const provider = latest.current.providers?.find((p) => p.id === agent.provider);
      if (!provider) throw new Error(`${agent.name} works with ${agent.provider}, which is not turned on. Turn it on in Settings > Providers, or choose another for ${agent.name}.`);
      return { agent, provider };
    }));
    return { agents };
  }, [saved, wide]);

  /** Calls the agents of a prepared message from a saved chat. */
  const send = useCallback(async (parentChatId: string, title: string, message: QueuedMessage, data: string[], { agents }: Prepared): Promise<void> => {
    const { text } = message;
    const made: { id: string; chatId: string }[] = [];
    for (const { agent, provider } of agents) {
      const before = latest.current.chats.find((c) => c.parentChatId === parentChatId && c.profile?.id === agent.resourceId && c.agentId === provider.id && !c.archivedAt);
      // A chat that is open but not running here is started by its queue's first message.
      if (before && !latest.current.session(before.id)) await latest.current.run(before);
      made.push({ id: newId("call"), chatId: before?.id ?? await latest.current.createChat(parentChatId, agent, provider, text) });
    }
    await call("addCalls", { groupId: newId("group"), parentChatId, text, calls: made });
    await changed();
    for (const { id, chatId } of made) {
      const queue = latest.current.queue(chatId);
      const session = latest.current.session(chatId);
      if (!queue || !session) continue;
      const { phase } = session.snapshot;
      await queue.add({ ...message, text: requestText(id, title, text), typed: text }, data, phase !== "turn" && phase !== "ready").catch((cause) => latest.current.onError(cause));
      if (phase === "ended" || phase === "failed") void session.restart();
    }
  }, [call, changed]);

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
        const answer = (await call("settleCall", { id: item.id, state, report: cutReport(report || "It only left itself a note.") })) as { settled?: boolean } | null;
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
        queued: waiting.rows.some((row) => row.message.text.includes(`id="${item.id}"`)), age: Date.now() - item.createdAt,
      });
      if (outcome) void settle(item, outcome.state, outcome.report);
    }
    for (const group of groupsOf(calls)) {
      const { groupId, parentChatId, text } = group[0]!;
      if (settling.current.has(groupId) || group.some((c) => c.state === "running") || !group.some((c) => c.state === "reported")) continue;
      const parent = chats.find((c) => c.id === parentChatId);
      if (!parent || !runQuietly(parent)) continue;
      settling.current.add(groupId);
      const nameOf = (id: string) => chats.find((c) => c.id === id)?.profile?.name ?? "Agent";
      const queuedId = newId("q");
      const message = reportMessage(text, group.map((c) => ({ name: nameOf(c.chatId), chatId: c.chatId, state: c.state, text: c.report ?? "" })));
      void call("sendReports", { groupId, queuedId, message: { text: message, typed: message } }).then(async (answer) => {
        if ((answer as { sent?: boolean } | null)?.sent) await latest.current.queue(parentChatId)?.expect(queuedId);
        await changed();
      }).catch((cause) => { latest.current.onError(cause); });
    }
  }, [calls, chats, chatsLoaded, states, queueViews, providers, providersUnknown, tick, call, wide, changed]);
  const waiting = calls.some((c) => c.state === "running");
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
   * window sends.
   */
  const beforeSending = useCallback(async (chatId: string, text: string): Promise<void> => {
    if (!splitRequest(text)) return;
    const listed = (await call("listChats").catch(() => null)) as { chats?: CallChat[] } | null;
    const chat = listed?.chats?.find((c) => c.id === chatId);
    const as = chat ? await identityOf(chat) : null;
    if (as) latest.current.session(chatId)?.callAs(as);
  }, [call, identityOf]);

  const dismiss = useCallback((groupId: string) => {
    void call("dismissCalls", { groupId }).then(changed).catch((cause) => latest.current.onError(cause));
  }, [call, changed]);
  const savedRef = useRef(saved.agents);
  savedRef.current = saved.agents;
  /** An agent of this project by its Resource, also one made since the list was read. */
  const find = useCallback(async (resourceId: string): Promise<SavedAgentRow | null> => {
    const known = () => savedRef.current.find((a) => a.resourceId === resourceId) ?? null;
    return known() ?? (await loadSaved())?.find((a) => a.resourceId === resourceId) ?? null;
  }, [loadSaved]);

  return useMemo(() => ({ saved: saved.agents, find, calls, prepare, send, identityOf, beforeSending, dismiss, reload: changed }),
    [saved, find, calls, prepare, send, identityOf, beforeSending, dismiss, changed]);
}
export type AgentCalls = ReturnType<typeof useAgentCalls>;

export function calledAs(call: AgentCallsEnv["call"], chatId: string, agent: SavedAgent, given: string | null): CalledAs {
  return {
    text: identityText(agent), given, model: agent.model, mode: agent.mode,
    onGiven: (hash) => { void call("setIdentity", { id: chatId, hash }).catch(() => {}); },
  };
}
