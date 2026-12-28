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
import { calledAgents, callOutcome, cutReport, groupsOf, isOpen, MAX_WORKING, reportMessage, requestText, splitRequest, takeNotes, type AgentCall, type AgentProfile } from "./acp/calls.js";
import { identityText, type SavedAgent } from "./acp/identity.js";
import { guideText, needsGuide } from "./acp/callGuide.js";
import { decisionText, readingText, reportsOf, roundStep, stageOf } from "./acp/rounds.js";
import { agentsNow, agentWorks, type Transcript } from "./acp/transcript.js";
import { calledBy, unclearNames } from "./acp/names.js";
import { chooseText, lastStep, newToken, started, teamMove, teamTold, usablePlans, type Plan, type TeamMove, type TeamRun } from "./acp/team.js";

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

/** `id` is its address, `<resourceId>/<agentId>`; `name` what it is called by, which says its Resource when two agents have one name. */
export interface SavedAgentRow { id: string; name: string; ownName?: string; resourceName?: string; role: string | null; color: string | null; provider: string | null; portrait?: string | null }
/** A team as it is called; `leader` and `members` are the agents' own ids in its Resource. */
export interface SavedTeamRow { id: string; resourceId: string; name: string; ownName?: string; resourceName?: string; leader: string | null; members: string[] }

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
  /** The projects whose agents can be called, in place of `projectId`. */
  projects?: () => Promise<string[]>;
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
  const agents = agentsNow(transcript).filter((item) => item.agent.outlives || item.agent.background);
  return agents.some((item) => agentWorks(transcript, item)) || (agents.length > 0 && Date.now() - lastAt < QUIET_MS);
}

/** What `prepare` found: the message calls these agents, all of them ready to be called. */
export interface Prepared { team?: Omit<TeamRun, "token">; agents: { agent: SavedAgent; provider: AgentInfo }[] }

const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export const profileOf = (agent: SavedAgent): AgentProfile => ({ id: agent.id, name: agent.name, color: agent.color });

export function useAgentCalls(env: AgentCallsEnv) {
  const { call, wide, emit, listen, projectId, projects, providers, providersUnknown, chats, chatsLoaded, states, queueViews } = env;
  const latest = useRef(env);
  latest.current = env;
  const [saved, setSaved] = useState<{ available: boolean; agents: SavedAgentRow[]; teams: SavedTeamRow[] }>({ available: false, agents: [], teams: [] });
  const [calls, setCalls] = useState<AgentCall[]>([]);
  const [used, setUsed] = useState<Used[]>([]);
  const savedRef = useRef(saved.agents);
  savedRef.current = saved.agents;
  const callsRef = useRef(calls);
  callsRef.current = calls;
  const [tick, setTick] = useState(0);

  const loadSaved = useCallback(async () => {
    const from = projects ? await projects().catch(() => null) : projectId ? [projectId] : null;
    if (!from) return null;
    const lists = await Promise.all(from.map((id) => wide("listSavedAgents", { projectId: id }).catch(() => null) as Promise<typeof saved | null>));
    const known = lists.filter((list) => list !== null);
    // One project that does not answer leaves the agents of the others.
    const listed = known.length || !from.length ? {
      available: known.some((list) => list.available === true),
      agents: known.flatMap((list) => list.agents ?? []), teams: known.flatMap((list) => list.teams ?? []),
    } : null;
    const rows = listed && [...(listed.agents ?? []), ...(listed.teams ?? [])];
    // Agents and teams are called in one way, so their names are told apart together.
    const named = rows && calledBy<SavedAgentRow | SavedTeamRow>(rows);
    const next = listed && named && { available: listed.available === true, agents: named.slice(0, listed.agents?.length ?? 0) as SavedAgentRow[], teams: named.slice(listed.agents?.length ?? 0) as SavedTeamRow[] };
    if (next) setSaved((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    return next?.agents ?? null;
  }, [wide, projectId, projects]);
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
  const readAgent = useCallback(async (address: string): Promise<Prepared["agents"][number]> => {
    const agent = (await wide("getSavedAgent", { agent: address })) as SavedAgent;
    if (!agent.provider) throw new Error(`${agent.name} has no provider yet. Open ${agent.name} and choose one.`);
    const provider = latest.current.providers?.find((p) => p.id === agent.provider);
    if (!provider) throw new Error(`${agent.name} works with ${agent.provider}, which is not turned on. Turn it on in Settings > Providers, or choose another for ${agent.name}.`);
    return { agent, provider };
  }, [wide]);

  /** The agents `text` calls, read as they are now; null when it calls none. Throws, in words, when one cannot be called. */
  const prepare = useCallback(async (text: string, parentChatId: string | null): Promise<Prepared | null> => {
    const unclear = unclearNames(text, [...saved.agents, ...saved.teams]);
    if (unclear) throw new Error(unclear);
    const all = calledAgents(text, [...saved.agents.map((row) => ({ name: row.name, row, team: null })), ...saved.teams.map((team) => ({ name: team.name, row: null, team }))]);
    const team = all.find((one) => one.team)?.team;
    if (team) {
      if (all.length > 1) throw new Error(`Call ${team.name} alone: its leader decides who works.`);
      if (callsRef.current.some((c) => c.parentChatId === parentChatId && isOpen(c))) throw new Error("Agents of this chat still work. Call the team when they have answered, or stop them.");
      if (!team.leader) throw new Error(`${team.name} has no leader yet. Open it in Agents and choose one.`);
      const { plans } = (await wide("getSavedTeam", { team: team.id })) as { plans?: Plan[] };
      const leader = `${team.resourceId}/${team.leader}`;
      await readAgent(leader);
      const members = saved.agents.filter((a) => a.id.startsWith(`${team.resourceId}/`)).map((a) => ({ id: a.id.slice(team.resourceId.length + 1), name: a.ownName ?? a.name, role: a.role }));
      return { agents: [], team: { team: team.id, name: team.ownName ?? team.name, leader, members, plans: usablePlans(plans ?? [], members), phase: "choose" } };
    }
    const called = calledAgents(text, saved.agents);
    if (!called.length) return null;
    const working = callsRef.current.filter((c) => c.parentChatId === parentChatId && isOpen(c)).length;
    if (working + called.length > MAX_WORKING) throw new Error(`At most ${MAX_WORKING} agents work for one chat at a time. ${working ? `${working} still ${working === 1 ? "works" : "work"}.` : ""}`.trim());
    return { agents: await Promise.all(called.map((row) => readAgent(row.id))) };
  }, [saved, readAgent, wide]);

  /** The agent's chat under the calling one, running here: the one it has, else a new one. */
  const chatFor = useCallback(async (parentChatId: string, { agent, provider }: Prepared["agents"][number], request: string): Promise<string> => {
    const before = latest.current.chats.find((c) => c.parentChatId === parentChatId && c.profile?.id === agent.id && c.agentId === provider.id && !c.archivedAt);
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
  const send = useCallback(async (parentChatId: string, title: string, message: QueuedMessage, data: string[], { agents, team }: Prepared): Promise<void> => {
    const { text } = message;
    if (team) {
      const run: TeamRun = { ...team, token: newToken() };
      await call("startTeam", { groupId: newId("group"), parentChatId, text, team: run, calls: [{ agent: run.leader, request: chooseText(text, run) }] });
      await changed();
      return;
    }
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
      // The chat's model names an agent; a team's step gives its address.
      const named = (list: SavedAgentRow[]) => list.find((a) => (item.team ? a.id === item.agent : a.name.trim().toLowerCase() === wanted));
      let list = savedRef.current;
      if (!named(list)) list = (await loadSaved()) ?? list;
      const row = named(list);
      if (!row) { await failed(`There is no agent named ${item.agent}. The agents here: ${list.map((a) => a.name).join(", ") || "none"}.`); return; }
      const request = item.request ?? "";
      const chatId = await chatFor(item.parentChatId, await readAgent(row.id), request);
      // Stopped meanwhile: the request stays here.
      if (((await call("startCall", { id: item.id, chatId })) as { started?: boolean } | null)?.started !== true) return;
      await handOver(item.id, chatId, parent.title, { text: request }, []);
    } catch (cause) {
      await failed(cause instanceof Error ? cause.message : String(cause)).catch((error) => latest.current.onError(error));
    } finally {
      await changed();
    }
  }, [call, chatFor, handOver, readAgent, loadSaved, changed]);

  const nameOf = useCallback((c: AgentCall) => latest.current.chats.find((x) => x.id === c.chatId)?.profile?.name ?? savedRef.current.find((a) => a.id === c.agent)?.name ?? c.agent ?? "Agent", []);
  /** The agents of a group read each other's answers and answer again; false when they do not. */
  const askAgain = useCallback(async (group: AgentCall[], parent: CallChat): Promise<boolean> => {
    const { groupId, text } = group[0]!;
    const { calls: made = [] } = ((await call("nextStage", { groupId })) ?? {}) as { calls?: AgentCall[] };
    if (!made.length) return false;
    await changed();
    const stage = stageOf(group), step = made[0]!.step ?? 0;
    const answers = group.filter((c) => (c.step ?? 0) === step && (c.stage ?? 1) === stage && c.state === "reported");
    for (const item of made) {
      const chat = latest.current.chats.find((c) => c.id === item.chatId);
      if (chat && !latest.current.session(chat.id)) await latest.current.run(chat);
      const question = (item.team ? "" : text) || group.find((c) => c.chatId === item.chatId && (c.step ?? 0) === step && c.request)?.request || "";
      const others = answers.filter((c) => c.chatId !== item.chatId).map((c) => ({ name: nameOf(c), text: c.report ?? "" }));
      await handOver(item.id, item.chatId, parent.title, { text: readingText(question, others) }, []);
    }
    return true;
  }, [call, changed, handOver, nameOf]);
  /** A team's result for its chat: the leader's words, then the answers of the last step. */
  const teamMessage = useCallback((text: string, group: AgentCall[], run: TeamRun, told: string): string => {
    const last = lastStep(run.plan), lead = group.filter((c) => c.agent === run.leader).pop();
    const answers = reportsOf(group.filter((c) => (c.step ?? 0) === last && last > 0), nameOf);
    return reportMessage(text, [{ name: lead ? nameOf(lead) : run.name, chatId: lead?.chatId ?? "", state: "reported", text: run.result ?? "" }, ...answers.map(({ stage: _stage, ...r }) => r)], told);
  }, [nameOf]);
  /** A team goes on: true when this page moved it, false when another did or nothing more may be used now. */
  const advance = useCallback(async (group: AgentCall[], move: TeamMove): Promise<boolean> => {
    if (move.do !== "advance") return false;
    const { groupId, team } = group[0]!;
    const answer = (await call("advanceTeam", { groupId, from: team!.token, team: { ...move.run, token: newToken() }, step: move.step, calls: move.calls })) as { advanced?: boolean; over?: boolean } | null;
    // The budget is used up: it waits for the person's Go on, and nothing changed.
    if (answer?.over) return true;
    if (answer?.advanced && move.run.phase === "done" && !move.run.isNew) await judged(groupId, group[0]!.text, move.run);
    await changed();
    return answer?.advanced === true;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [call, changed]);
  /** Keeps with the plan what was thought of its steps. A plan that is gone from the team meanwhile keeps nothing. */
  const judged = useCallback(async (run: string, text: string, team: Omit<TeamRun, "token">): Promise<void> => {
    await wide("judgePlan", { team: team.team, planId: team.plan!.id, run, for: text.replace(/\s+/g, " ").slice(0, 200), steps: (team.judged ?? []).map((leader, i) => ({ leader, good: team.good?.[i] ?? null })) }).catch(() => {});
  }, [wide]);
  /** The answers go on to the chat that called, once. */
  const passOn = useCallback(async (group: AgentCall[]): Promise<void> => {
    const { groupId, parentChatId, text } = group[0]!;
    const queuedId = newId("q");
    const run = group[0]!.team;
    const message = run ? teamMessage(text, group, run, teamTold(run)) : reportMessage(text, reportsOf(group, nameOf), decisionText(stageOf(group), "chat"));
    const answer = (await call("sendReports", { groupId, queuedId, message: { text: message, typed: message } })) as { sent?: boolean } | null;
    if (answer?.sent) await latest.current.queue(parentChatId)?.expect(queuedId);
    await changed();
  }, [call, changed, nameOf, teamMessage]);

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
      const { groupId, parentChatId, team, delivered } = group[0]!;
      if (delivered) continue;
      if (team) {
        const move = teamMove(group);
        const at = `${groupId}:${team.token}:${group.length}:${move.do}:${used.find((u) => u.id === parentChatId)?.budget ?? 0}`;
        const chat = chats.find((c) => c.id === parentChatId);
        if ((move.do !== "advance" && move.do !== "read" && move.do !== "send") || settling.current.has(at) || !chat || !runQuietly(chat)) continue;
        settling.current.add(at);
        void (move.do === "send" ? passOn(group).then(() => true)
          : move.do === "read" ? askAgain(group, chat).then((asked) => asked || advance(group, teamMove(group, true)))
          : advance(group, move))
          // Not moved: another page was faster, or an answer was not there yet. Looked at again in a while.
          .then((moved) => { if (!moved) window.setTimeout(() => { settling.current.delete(at); setTick((n) => n + 1); }, LOOK_MS); })
          .catch((cause) => { latest.current.onError(cause); });
        continue;
      }
      const step = roundStep(group);
      const key = `${groupId}:${stageOf(group)}`;
      if ((step !== "read" && step !== "decide") || settling.current.has(key)) continue;
      const parent = chats.find((c) => c.id === parentChatId);
      if (!parent || !runQuietly(parent)) continue;
      settling.current.add(key);
      void (step === "read" ? askAgain(group, parent) : Promise.resolve(false))
        // Nobody to ask again after all: the agents have used what they may.
        .then((asked) => (asked ? undefined : passOn(group)))
        .catch((cause) => { latest.current.onError(cause); });
    }
  }, [calls, chats, chatsLoaded, states, queueViews, providers, providersUnknown, tick, call, wide, changed, begin, askAgain, passOn, advance, used]);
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
  /** The person's choices for a group: how often its agents read each other, and who decides. */
  const setRound = useCallback(async (groupId: string, choice: { readings?: number; decider?: "chat" | "person" }): Promise<void> => {
    await call("setRound", { groupId, ...choice });
    await changed();
  }, [call, changed]);
  /** No more waiting and no more reading: the answers there are go on. */
  const goOnNow = useCallback(async (group: AgentCall[]): Promise<void> => {
    await call("setRound", { groupId: group[0]!.groupId, readings: stageOf(group) - 1 });
    for (const item of group.filter(isOpen)) {
      await call("settleCall", { id: item.id, state: "stopped", report: "You went on without it." });
      if (latest.current.session(item.chatId)?.snapshot.phase === "turn") await latest.current.queue(item.chatId)?.stop();
    }
    await changed();
  }, [call, changed]);
  /** What the person writes in a chat whose agents' answers wait for the person's decision: the answers go with it. */
  const withAnswers = useCallback((chatId: string, text: string): { text: string; sent(): void } | null => {
    const group = groupsOf(callsRef.current.filter((c) => c.parentChatId === chatId)).find((g) => !g[0]!.delivered && (g[0]!.team ? g[0]!.team.phase === "done" && teamMove(g).do === "person" : roundStep(g) === "person"));
    if (!group) return null;
    const { groupId, text: question, team } = group[0]!;
    if (team) return { text: teamMessage(text, group, team, decisionText(1, "person", question)!), sent: () => dismiss(groupId) };
    return { text: reportMessage(text, reportsOf(group, nameOf), decisionText(stageOf(group), "person", question)), sent: () => dismiss(groupId) };
  }, [nameOf, dismiss, teamMessage]);
  /** The person starts the leader's new plan, or picks one of the team's. */
  const startPlan = useCallback(async (group: AgentCall[], plan: Plan, isNew: boolean): Promise<void> => { await advance(group, started(group, plan, isNew)); }, [advance]);
  /** What the person thinks of a finished run: of a step, whether a new plan is kept, or that it is put away. */
  const noteTeam = useCallback(async (group: AgentCall[], note: { good?: (boolean | null)[]; keep?: true; closed?: true }): Promise<void> => {
    const { groupId, text } = group[0]!;
    const { keep, ...rest } = note;
    const run: TeamRun = { ...group[0]!.team!, ...rest, ...(keep ? { isNew: false } : {}) };
    if (keep) await wide("keepPlan", { team: run.team, plan: run.plan! });
    await call("noteTeam", { groupId, team: run });
    if (!run.isNew && (keep || note.good)) await judged(groupId, text, run);
    await changed();
  }, [call, wide, judged, changed]);
  const allowMore = useCallback(async (parentChatId: string): Promise<void> => {
    await call("allowMore", { id: parentChatId });
    await changed();
  }, [call, changed]);
  /** An agent of this project by its address, also one made since the list was read. */
  const find = useCallback(async (address: string): Promise<SavedAgentRow | null> => {
    const known = () => savedRef.current.find((a) => a.id === address) ?? null;
    return known() ?? (await loadSaved())?.find((a) => a.id === address) ?? null;
  }, [loadSaved]);

  return useMemo(() => ({ saved: saved.agents, find, calls, used, prepare, send, identityOf, beforeSending, dismiss, stopAll, allowMore, setRound, goOnNow, withAnswers, startPlan, noteTeam, teams: saved.teams, reload: changed }),
    [saved, find, calls, used, prepare, send, identityOf, beforeSending, dismiss, stopAll, allowMore, setRound, goOnNow, withAnswers, startPlan, noteTeam, changed]);
}
export type AgentCalls = ReturnType<typeof useAgentCalls>;

export function calledAs(call: AgentCallsEnv["call"], chatId: string, agent: SavedAgent, given: string | null): CalledAs {
  return {
    text: identityText(agent), given, model: agent.model, mode: agent.mode, silos: (agent.silos ?? []).map((silo) => silo.id),
    onGiven: (hash) => { void call("setIdentity", { id: chatId, hash }).catch(() => {}); },
  };
}
