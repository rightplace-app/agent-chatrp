import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type DragEvent, type ReactNode } from "react";
import { useSidebarHost, type AppletCtx, type SidebarAction, type SidebarHostMenuPresenter, type SidebarModel } from "@rightplace/applet-sdk/v2";
import { Archive, ArchiveRestore, ChevronLeft, PanelLeft, Pencil, Plus, Trash2 } from "lucide-react";
import { Button, ConfirmDialog, Input, Modal } from "@rightplace/ui";
import { AgentSession, forgetChat, WRITTEN_EVENT, type AgentInfo, type CalledAs, type SessionHost, type SessionState } from "./acp/session.js";
import { APP_TEXT_SIZE, AppearanceContext, chatStyle, useAppearance } from "./appearance.js";
import { Composer, Elapsed } from "./Composer.js";
import { ProviderMark } from "./providerMarks.js";
import { Spinner } from "./Spinner.js";
import { PermissionCard } from "./PermissionCard.js";
import { Thread, type AnswerActions } from "./Thread.js";
import { SideChat, sideItems } from "./SideChat.js";
import { forgetChapters, useChapters, type Chapters } from "./chapters.js";
import { Onboarding, providerName } from "./Onboarding.js";
import { SavedChat } from "./SavedChat.js";
import { nativeDrops as hearDrops, type NativeDrops } from "./nativeDrop.js";
import { homeOf, projectsWithAgents, type Home } from "./home.js";
import { chatFolder, folderMemory, isOutside, projectRootFrom, type AppletStore } from "./folders.js";
import { openWebLink } from "./openLink.js";
import type { ResolveImage } from "./remoteImages.js";
import { buildPrompt, mentionsInText, mentionToken, type ContentBlock, type Mention } from "./acp/prompt.js";
import { attachmentBlocks, recorded, type PendingAttachment } from "./acp/attachments.js";
import { SignIn } from "./SignIn.js";
import { ChatQueue, MAX_QUEUED, QUEUE_EVENT, type QueuedMessage, type QueueView, type SendOutcome } from "./acp/queue.js";
import { ago } from "./ago.js";
import { QueueList } from "./Queue.js";
import { PlaceMenu } from "./PlaceMenu.js";
import { modelCache, selectOptions, withPick, type ConfigSelect, type OptionPick } from "./acp/modelCache.js";
import { insideWorktree, listWorktrees, lockReason, madeByAgentChat, placeOf, worktreeAt, worktreeName, type Worktree } from "./worktrees.js";
import { openGit, useGitState, type GitState } from "./git.js";
import type { EntryList } from "./commands.js";
import type { ContextDropTarget } from "./acp/contextChips.js";
import { AgentTip, MentionsContext, type MentionedAgent } from "./AgentMentions.js";
import { inPickerOrder, LocalModels } from "./localUse.js";
import { AgentFace, AgentStrip, CallsContext, LooksContext, PendingCalls, TempContext, type AgentLook, type CallsView, type ChatAgent } from "./AgentCallCards.js";
import { calledAs, profileOf, useAgentCalls, type CallChat, type Prepared, type SavedAgentRow } from "./useAgentCalls.js";
import { TempAgentView } from "./TempAgentView.js";
import { TeamBlock } from "./TeamBlock.js";
import { agentsNow, agentsOf } from "./acp/transcript.js";
import { groupsOf, isOpen, type AgentProfile } from "./acp/calls.js";
import type { SavedAgent } from "./acp/identity.js";
import { agentIcon, usePortraitIcons } from "./agentIcon.js";
import { agentDrop, type AgentDrop } from "./agentDrop.js";

const A = "@rightplace/agent-chat";
const CHATS_RELOAD_MS = 1500;
const AGENT_RELOAD_MS = 5000;
/** How often a shown page asks whether another page wants one of its chats opened. */
const SEED_MS = 1000;
/** How long an agent a new chat was asked for is looked for: the lists of several projects are read. */
const CALLING_MS = 8000;
/** A request of another page: one of the chats, or a new chat that calls an agent or a team by its address. */
type Asked = { chatId: string } | { call: string };
/** View state key of the chat that was open last (per Resource). */
const LAST_CHAT_KEY = "lastChatId";
/** View state key: whether the Archived section is open (per Resource). */
const ARCHIVED_OPEN_KEY = "archivedOpen";
/** View state key: the chats whose agents are folded away in the list (per Resource). */
const FOLDED_KEY = "foldedChats";
/** The mode last chosen for a provider (Manual, Plan, …), per Resource; new chats start in it. */
const modeKey = (agentId: string) => `mode:${agentId}`;

interface ChatRecord { id: string; agentId: string; agentSessionId: string | null; title: string; titleBy?: string; createdAt: number; lastUsedAt: number; archivedAt?: number | null; cwd?: string | null; seenAt?: number | null; waiting?: number; parentChatId?: string | null; profile?: AgentProfile | null; identity?: string | null }

type Methods = Record<string, (params: Record<string, unknown>) => Promise<unknown>>;

function methodsOf(ctx: AppletCtx): Methods {
  return ctx.methods as unknown as Methods;
}

function newId(): string {
  return `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** A new chat before its first message: its provider and, once started, its session key. */
/** What a failed call says, without the error's class name. */
const messageOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

/** "Title (fork)", then "Title (fork 2)", …: a name the list does not have yet. */
export function forkTitle(title: string, taken: readonly string[]): string {
  const base = title.replace(/ \(fork(?: \d+)?\)$/, "").slice(0, 68);
  for (let n = 1; ; n += 1) {
    const name = `${base} (fork${n > 1 ? ` ${n}` : ""})`;
    if (!taken.includes(name)) return name;
  }
}

interface Draft { key: string; agentId: string; started: boolean; cwd: string }

/**
 * Agent Chat: the providers come from Core (Settings > Providers). A new chat
 * opens with the composer in the middle of the empty page; the provider is
 * picked in the composer, and is started while the first message is typed.
 * The chat is saved when that message is sent.
 * Design: rightplace-project docs/proposals/2026-12-19-acp-client-design.md §4.1;
 * look: mockups/chat-composer.html (owner approved 2026-12-21).
 */
/** An agent as the message box names it: its key there is still called `resourceId`, and holds the address. */
type ComposerAgent = SavedAgentRow;

/** `embedded`: beside the page the person works in (the widget), so it takes the keyboard only when they ask for a new chat. */
export default function AgentChatApp({ ctx, embedded = false }: { ctx: AppletCtx; embedded?: boolean }) {
  const resourceId = ctx.resourceId ?? undefined;
  const methods = methodsOf(ctx);
  const call = useCallback(
    // Async, so a method this RightPlace does not have is a failed call, not an exception in the page.
    async (verb: string, params: Record<string, unknown> = {}) => methods[`${A}.${verb}`]({ resourceId, ...params }),
    [methods, resourceId],
  );

  /** For a method that reaches the project: it names no Resource of its own. */
  const wide = useCallback(async (verb: string, params: Record<string, unknown> = {}) => methods[`${A}.${verb}`](params), [methods]);

  const [agents, setAgents] = useState<AgentInfo[] | null>(null);
  /** Why the providers could not be listed, while no list has come yet (a paired browser is refused them). */
  const [agentsError, setAgentsError] = useState<string | null>(null);
  const [chats, setChats] = useState<ChatRecord[]>([]);
  const [chatsLoaded, setChatsLoaded] = useState(false);
  const [newChatTick, setNewChatTick] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const sessions = useRef(new Map<string, AgentSession>());
  const savedIds = useRef(new Set<string>());
  const draftSessionIds = useRef(new Map<string, string>());
  /** The queue of each chat this page runs; what waits is in the Applet's database (acp/queue.ts). */
  const queues = useRef(new Map<string, ChatQueue>());
  const [queueViews, setQueueViews] = useState<Record<string, QueueView>>({});
  /** Messages being written to the queue; the page is held for them. */
  const writing = useRef(0);
  /** Each chat's folder relative to the project folder, for reading the files mentioned in it. */
  const relFolders = useRef(new Map<string, string>());
  const chatsRef = useRef<ChatRecord[]>([]);
  const draftAttachRef = useRef<((files: File[]) => void) | null>(null);
  chatsRef.current = chats;
  const [states, setStates] = useState<Record<string, SessionState>>({});

  // The chats and the providers load apart: the chat list comes at once, the
  // provider list can take seconds (Core reads each program's version).
  const refresh = useCallback(async () => {
    const chatsLoaded = (async () => {
      const chatList = await call("listChats");
      const list = ((chatList as { chats?: ChatRecord[] })?.chats ?? []) as ChatRecord[];
      for (const chat of list) savedIds.current.add(chat.id);
      setChats(list);
    })().finally(() => setChatsLoaded(true));
    const agentsLoaded = (async () => {
      const agentList = await call("listAgents");
      setAgents(inPickerOrder((agentList as { agents?: AgentInfo[] })?.agents ?? []));
    })();
    const [chatsResult, agentsResult] = await Promise.allSettled([chatsLoaded, agentsLoaded]);
    if (chatsResult.status === "rejected") setError(String(chatsResult.reason));
    if (agentsResult.status === "rejected") {
      setAgentsError(messageOf(agentsResult.reason));
      setAgents((prev) => prev ?? []);
    }
  }, [call]);
  useEffect(() => { void refresh(); }, [refresh]);

  // Core sends no event when a provider is turned on or off in Settings > AI
  // tools, so the list is read again when the window regains focus or becomes
  // visible, and every few seconds while the page is shown. While the list is
  // refused, only a return to the window asks again.
  /** Opens Settings > Providers over the page. A RightPlace that cannot do it yet answers nothing: then the way there is said in words. */
  const [settingsHint, setSettingsHint] = useState(false);
  const openProviders = useCallback(async () => {
    const opened = await (ctx.sdk.navigation?.setActiveRoute("/settings/providers") as Promise<unknown> | undefined)?.catch(() => null);
    const done = (opened as { opened?: boolean } | null | undefined)?.opened === true;
    setSettingsHint(!done);
    return done;
  }, [ctx]);

  const reloadAgents = useCallback(async () => {
    try {
      const agentList = await call("listAgents");
      const next = inPickerOrder((agentList as { agents?: AgentInfo[] })?.agents ?? []);
      setAgents((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      setAgentsError(null);
    } catch {
      // keep the last list; the next reload tries again
    }
  }, [call]);
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === "visible") void reloadAgents(); };
    window.addEventListener("focus", onShow);
    document.addEventListener("visibilitychange", onShow);
    const timer = agentsError === null ? window.setInterval(onShow, AGENT_RELOAD_MS) : undefined;
    return () => {
      window.removeEventListener("focus", onShow);
      document.removeEventListener("visibilitychange", onShow);
      window.clearInterval(timer);
    };
  }, [reloadAgents, agentsError]);

  const host: SessionHost = useMemo(() => ({
    call: (method, params) => call(method, params),
    listen: (event, handler) => ctx.sdk.events.listen(event, handler),
    emit: async (event, payload) => ctx.sdk.events.emit(event, payload),
    store: ctx.sdk.appletState as AppletStore | undefined,
  }), [call, ctx]);

  const agentOf = useCallback((id: string | undefined) => agents?.find((a) => a.id === id), [agents]);

  const promptRef = useRef<(key: string, message: { text: string; mentions: Mention[]; attachments: PendingAttachment[] }, requestId?: number) => Promise<SendOutcome>>(async () => "unsent");

  // The models each provider listed last show at once while it starts (modelCache.ts).
  const models = useMemo(() => modelCache(ctx.sdk.appletState as AppletStore | undefined), [ctx]);
  const [, modelsChanged] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    let live = true;
    void Promise.all((agents ?? []).map((a) => models.load(a.id))).then((all) => { if (live && all.some(Boolean)) modelsChanged(); });
    return () => { live = false; };
  }, [agents, models]);

  /** Starts a session for `key`; the chat record is written only once the chat is saved. */
  const startSession = useCallback((key: string, agent: AgentInfo, previousSessionId: string | null, cwd: string | null = null, fork?: { of: string; modeId: string | null; at?: string }, as: CalledAs | null = null, picks: readonly OptionPick[] = []): Promise<void> => {
    // Until its first answer, a new chat of the person's own tells what the provider starts with.
    let fresh = !previousSessionId && !fork && !as;
    let told: unknown[] | null = null;
    const session = new AgentSession(
      host, key, agent,
      (state) => {
        setStates((prev) => ({ ...prev, [key]: state }));
        queues.current.get(key)?.look();
        const selects = state.phase === "ready" || state.phase === "turn" ? selectOptions(state.transcript) : [];
        const { configOptions, models: listed } = state.transcript;
        if (!selects.length || (told && told[0] === configOptions && told[1] === listed)) return;
        told = [configOptions, listed];
        if (models.learn(agent.id, selects, fresh)) modelsChanged();
        fresh = false;
      },
      (sessionId) => {
        if (savedIds.current.has(key)) {
          void call("saveChat", { chat: { id: key, agentId: agent.id, agentSessionId: sessionId } }).then(() => refresh());
        } else {
          draftSessionIds.current.set(key, sessionId);
        }
      },
      {
        last: async () => (await ctx.sdk.viewState?.get<string>(modeKey(agent.id))) ?? null,
        chosen: (modeId) => { void ctx.sdk.viewState?.set(modeKey(agent.id), modeId).catch(() => {}); },
      },
      as, picks,
    );
    sessions.current.set(key, session);
    queues.current.get(key)?.close();
    queues.current.set(key, new ChatQueue(
      { call, emit: host.emit }, key, session,
      (message, data, requestId) => promptRef.current(key, {
        text: message.text, mentions: message.mentions ?? [],
        attachments: (message.attachments ?? []).map((a, i) => ({ ...a, data: data[i] ?? "" })),
      }, requestId),
      (view) => setQueueViews((prev) => ({ ...prev, [key]: view })),
      (cause) => setError(messageOf(cause)),
    ));
    setStates((prev) => ({ ...prev, [key]: session.snapshot }));
    return fork ? session.startFork(fork.of, cwd, fork.modeId, fork.at) : session.start(previousSessionId, cwd);
  }, [host, call, refresh, ctx, models]);

  // Another window started or used a chat this page does not run: read the list again.
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    const reload = () => {
      void call("listChats").then((result) => {
        if (!live) return;
        const list = ((result as { chats?: ChatRecord[] })?.chats ?? []) as ChatRecord[];
        for (const chat of list) savedIds.current.add(chat.id);
        setChats(list);
      }).catch(() => {});
    };
    const offs: (() => void)[] = [];
    const listen = (event: string, mine: (key: string) => void) => {
      void ctx.sdk.events.listen(event, (payload) => {
        const key = (payload as { key?: string } | null)?.key;
        if (!key) return;
        if (sessions.current.has(key)) { mine(key); return; }
        window.clearTimeout(timer);
        timer = window.setTimeout(reload, CHATS_RELOAD_MS);
      }).then((stop) => { if (live) offs.push(stop); else stop(); }).catch(() => {});
    };
    listen(WRITTEN_EVENT, () => {});
    // Another window changed what waits in a chat.
    listen(QUEUE_EVENT, (key) => { void queues.current.get(key)?.changed().catch(() => {}); });
    return () => { live = false; window.clearTimeout(timer); for (const off of offs) off(); };
  }, [call, ctx]);

  /** Ends a chat's provider. A new chat nobody sent goes away with its journal. */
  const stopSession = useCallback(async (key: string) => {
    const session = sessions.current.get(key);
    sessions.current.delete(key);
    queues.current.get(key)?.close();
    queues.current.delete(key);
    setStates((prev) => { const next = { ...prev }; delete next[key]; return next; });
    setQueueViews((prev) => { const next = { ...prev }; delete next[key]; return next; });
    if (savedIds.current.has(key)) await session?.stop();
    else await session?.discard();
  }, []);

  /** Runs a saved chat's session on this page. The chat of a called agent is first told who it is now. */
  const identityRef = useRef<(chat: CallChat) => Promise<CalledAs | null>>(async () => null);
  const opening = useRef(new Map<string, Promise<void>>());
  const runChat = useCallback((chat: CallChat): Promise<void> => {
    if (sessions.current.has(chat.id)) return Promise.resolve();
    const running = opening.current.get(chat.id);
    if (running) return running;
    const agent = agentOf(chat.agentId);
    if (!agent) return Promise.reject(new Error(`${chat.agentId} is not turned on.`));
    const agentSessionId = chatsRef.current.find((c) => c.id === chat.id)?.agentSessionId ?? null;
    if (!chat.profile) { void startSession(chat.id, agent, agentSessionId, chat.cwd ?? null); return Promise.resolve(); }
    const started = identityRef.current(chat).then((as) => {
      if (!sessions.current.has(chat.id)) void startSession(chat.id, agent, agentSessionId, chat.cwd ?? null, undefined, as);
    }).finally(() => opening.current.delete(chat.id));
    opening.current.set(chat.id, started);
    return started;
  }, [agentOf, startSession]);

  const open = useCallback((chat: ChatRecord) => {
    setSelected(chat.id);
    if (sessions.current.has(chat.id)) return;
    const agent = agentOf(chat.agentId);
    if (!agent) {
      // The page body says why: the provider is off, or the providers could not be listed.
      setError(null);
      return;
    }
    setError(null);
    void runChat(chat).catch((cause) => setError(messageOf(cause)));
  }, [agentOf, runChat]);

  // The chat that was open last time, per Resource (ctx.sdk.viewState, kept in
  // Core's appcache.db). It is read at once and reopened when the chats and
  // providers are in; a chat that is gone leaves the new-chat page.
  const viewState = ctx.sdk.viewState;
  const folders = useMemo(() => folderMemory(ctx.sdk.appletState as AppletStore | undefined), [ctx]);
  // Contexts dragged inside RightPlace onto the composer (feature-detected: older Core UI has none).
  const nativeDrops = useMemo(() => hearDrops(ctx, `${A}.readDrop`, resourceId), [ctx, resourceId]);
  const dropContext = useMemo<ContextDropTarget | undefined>(() => {
    const ids = ctx.sdk.contextIds;
    return ids?.dropTarget ? (el, handlers) => ids.dropTarget(el, handlers) : undefined;
  }, [ctx]);
  const lastChat = useRef<Promise<string | null> | null>(null);
  if (lastChat.current === null) {
    lastChat.current = viewState ? viewState.get<string>(LAST_CHAT_KEY).catch(() => null) : Promise.resolve(null);
  }
  /** What another page asked to open here (an agent's page lists its chats, and starts new ones); each request is answered once. */
  const askedChat = useCallback(async (): Promise<Asked | null> => {
    const { chatId, call: address } = ((await ctx.sdk.workspaces?.takeSeed?.().catch(() => null)) ?? {}) as { chatId?: unknown; call?: unknown };
    return typeof chatId === "string" ? { chatId } : typeof address === "string" ? { call: address } : null;
  }, [ctx]);
  /** The agent or team a new chat was asked for, until its name stands in the message box. */
  const [calling, setCalling] = useState<string | null>(null);
  /** The name the last such request wrote. */
  const calledToken = useRef<string | null>(null);
  const startCall = useCallback((address: string) => {
    touchedRef.current = true;
    setSelected(null);
    setError(null);
    setCalling(address);
  }, []);
  const seedChat = useRef<Promise<Asked | null> | null>(null);
  if (seedChat.current === null) seedChat.current = askedChat();
  const [restored, setRestored] = useState(false);
  const touchedRef = useRef(false);
  useEffect(() => {
    if (restored || !chatsLoaded || agents === null) return;
    let live = true;
    void Promise.all([lastChat.current!, seedChat.current!]).then(([last, asked]) => {
      if (!live) return;
      setRestored(true);
      if (asked && "call" in asked) { startCall(asked.call); return; }
      const id = asked?.chatId ?? last;
      if (touchedRef.current || !id) return;
      const chat = chats.find((c) => c.id === id);
      if (chat) open(chat);
    });
    return () => { live = false; };
  }, [restored, chatsLoaded, agents, chats, open, startCall]);
  // RightPlace tells a page that is already open nothing of a new request, so it asks while it is shown.
  useEffect(() => {
    if (!restored || !ctx.sdk.workspaces?.takeSeed) return;
    let live = true;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void askedChat().then(async (asked) => {
        if (!asked || !live) return;
        if ("call" in asked) { startCall(asked.call); return; }
        const id = asked.chatId;
        if (!chatsRef.current.some((c) => c.id === id)) await refresh();
        const chat = chatsRef.current.find((c) => c.id === id);
        if (live && chat) { touchedRef.current = true; openRef.current(chat); }
      });
    }, SEED_MS);
    return () => { live = false; window.clearInterval(timer); };
  }, [restored, ctx, askedChat, refresh, startCall]);
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    if (!restored || !viewState) return;
    const saved = selected && savedIds.current.has(selected) ? selected : null;
    void (saved ? viewState.set(LAST_CHAT_KEY, saved) : viewState.delete(LAST_CHAT_KEY)).catch(() => {});
  }, [restored, selected, viewState]);

  // The provider a new chat starts with: the one of the latest chat, else the first one turned on.
  const defaultAgentId = useMemo(() => {
    const latest = chats.find((c) => agentOf(c.agentId));
    return latest?.agentId ?? agents?.[0]?.id ?? null;
  }, [chats, agents, agentOf]);
  const draftAgentId = draft?.agentId ?? defaultAgentId;

  /** Starts the new chat's provider (typing has begun, or a provider was picked). */
  const draftRef = useRef(draft);
  draftRef.current = draft;
  // The folder a new chat runs in: relative to the project folder ("" is the
  // project folder), or an absolute path outside it (`folders.ts`). It stays for the next new chat on this page.
  const [draftCwd, setDraftCwd] = useState("");
  /** Where new chats start (`home.ts`); null while it is not known, and no new chat is offered. */
  const [home, setHome] = useState<Home | null>(null);
  const [homeError, setHomeError] = useState<string | null>(null);
  const draftCwdRef = useRef(draftCwd);
  draftCwdRef.current = draftCwd;
  // The new chat gets a worktree of its own. It is made when the first message
  // is sent, so a chat nobody sent leaves nothing behind; its provider starts then.
  const [freshWorktree, setFreshWorktree] = useState(false);
  const freshRef = useRef(freshWorktree);
  freshRef.current = freshWorktree;
  // What was chosen for the new chat, kept when its provider starts again in another folder.
  const [draftPicks, setDraftPicks] = useState<{ agentId: string; picks: readonly OptionPick[] } | null>(null);
  const draftPicksRef = useRef(draftPicks);
  draftPicksRef.current = draftPicks;
  const picksOf = (agentId: string) => (draftPicksRef.current?.agentId === agentId ? draftPicksRef.current.picks : []);
  const pickForDraft = useCallback((agentId: string | null, pick: OptionPick) => {
    if (!agentId) return;
    const next = { agentId, picks: withPick(picksOf(agentId), pick) };
    draftPicksRef.current = next;
    setDraftPicks(next);
    const current = draftRef.current;
    if (current?.started && current.agentId === agentId) void sessions.current.get(current.key)?.pick(pick);
  }, []);
  const warmDraft = useCallback((agentId: string | null) => {
    if (!agentId) return;
    const agent = agentOf(agentId);
    if (!agent) return;
    const current = draftRef.current;
    if (freshRef.current) {
      if (current?.started) void stopSession(current.key);
      if (current?.started || current?.agentId !== agentId) {
        const next = { key: newId(), agentId, started: false, cwd: draftCwdRef.current };
        draftRef.current = next;
        setDraft(next);
      }
      return;
    }
    const cwd = draftCwdRef.current;
    if (current?.started && current.agentId === agentId && current.cwd === cwd) return;
    if (current?.started) void stopSession(current.key);
    const key = current && !current.started ? current.key : newId();
    const next = { key, agentId, started: true, cwd };
    draftRef.current = next;
    setDraft(next);
    void startSession(key, agent, null, cwd || null, undefined, null, picksOf(agentId));
  }, [agentOf, startSession, stopSession]);

  const pickDraftProvider = warmDraft;

  /** Chooses the new chat's folder; a provider already started for it starts again there. */
  const pickDraftFolder = useCallback((cwd: string) => {
    draftCwdRef.current = cwd;
    setDraftCwd(cwd);
    const current = draftRef.current;
    if (current?.started && current.cwd !== cwd) warmDraft(current.agentId);
  }, [warmDraft]);

  /** The folder the new chat had before a worktree was chosen. */
  const homeFolder = useRef("");
  useEffect(() => {
    let live = true;
    homeOf(ctx.sdk.resources, resourceId).then((next) => {
      if (!live) return;
      homeFolder.current = next.folder;
      if (next.folder) pickDraftFolder(next.folder);
      setHome(next);
    }, (cause) => { if (live) setHomeError(messageOf(cause)); });
    return () => { live = false; };
    // Once per Resource: it does not change, and the person's own choice of a folder must stay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx, resourceId]);

  // The project folder, learned from any started provider: its folder minus
  // the part chosen inside the project.
  const knownRoot = useMemo(() => {
    for (const [key, state] of Object.entries(states)) {
      if (!state.cwd) continue;
      const relative = draft?.key === key ? draft.cwd : chats.find((c) => c.id === key)?.cwd ?? "";
      const root = projectRootFrom(state.cwd, relative);
      if (root) return root;
    }
    return null;
  }, [states, draft, chats]);
  // It does not move while the page is open, so it stays known when no provider runs.
  const lastRoot = useRef<string | null>(null);
  if (knownRoot) lastRoot.current = knownRoot;
  const projectRoot = lastRoot.current;
  const projectFolderName = home?.own ? "RightPlace Chat folder" : projectRoot?.split(/[\\/]/).filter(Boolean).pop() ?? "Project folder";

  /** The system's folder dialog, for a folder outside the project (scope `fs:local:read`, checked by the host). */
  const openFile = ctx.sdk.dialog?.openFile;
  const pickOutside = useMemo(() => openFile && (async () => {
    const picked = await openFile({ directory: true, title: "Choose a folder for this chat" });
    const path = Array.isArray(picked) ? picked[0] : picked;
    return path ? chatFolder(path, projectRoot) : null;
  }), [openFile, projectRoot]);

  /** The "@" picker's listing: `dir` inside the chat's folder `base` (both relative to the project folder). */
  const listEntriesIn = useCallback(async (base: string, dir: string): Promise<EntryList> => {
    const path = [base, dir].filter(Boolean).join("/").replace(/\/+$/, "");
    const result = (await call("listEntries", { path })) as Partial<EntryList> | null;
    return { folders: result?.folders ?? [], files: result?.files ?? [] };
  }, [call]);

  const beforeSendingRef = useRef<(key: string, text: string) => Promise<void>>(async () => {});
  /** Sends a turn with its mentions as ACP content blocks (resource_link, or the file whole when the provider takes it). */
  const promptWith = useCallback(async (key: string, { text, mentions, attachments }: { text: string; mentions: Mention[]; attachments: PendingAttachment[] }, requestId?: number): Promise<SendOutcome> => {
    const session = sessions.current.get(key);
    if (!session) return "unsent";
    await beforeSendingRef.current(key, text);
    const cwd = session.snapshot.cwd;
    // Attachments the provider cannot take are left out, and the chat says so.
    const { blocks: attached, refused } = attachmentBlocks(attachments, session.promptCapabilities, session.agent.name);
    for (const r of refused) session.notice(`${r.name} was not sent: ${r.reason}.`, "error");
    const sent = attachments.filter((a) => !refused.some((r) => r.name === a.name));
    const finish = async (blocks: ContentBlock[]): Promise<SendOutcome> => {
      const all = [...blocks.filter((b) => b.type !== "text" || b.text), ...attached];
      if (!all.length) return "nothing";
      return (await session.prompt(text, all, recorded(sent), requestId)) ? "sent" : "unsent";
    };
    if (!mentions.length || !cwd) return finish([{ type: "text", text }]);
    const base = relFolders.current.get(key) ?? chatsRef.current.find((c) => c.id === key)?.cwd ?? "";
    const read = async (path: string) => {
      const full = [base, path].filter(Boolean).join("/");
      const result = (await call("readFile", { path: full })) as { text?: string } | null;
      return typeof result?.text === "string" ? result.text : null;
    };
    return finish(await buildPrompt(text, mentions, { cwd, embeddedContext: session.embeddedContext, read }));
  }, [call]);
  promptRef.current = promptWith;

  const listFolders = useCallback(async (path: string) => {
    const result = (await call("listFolders", { path })) as { folders?: string[] };
    return result?.folders ?? [];
  }, [call]);

  // A new chat is always visible: an empty composer, focused, even when the
  // new-chat page is already shown.
  const newChat = useCallback(() => {
    touchedRef.current = true;
    setSelected(null);
    setError(null);
    setTexts((prev) => ({ ...prev, new: "" }));
    setNewChatTick((tick) => tick + 1);
  }, []);

  /**
   * Sends a message. With no turn running it goes at once, also past a paused
   * queue; while the provider starts, or a turn runs, it waits in the queue.
   */
  const deliver = useCallback(async (key: string, text: string, mentions: Mention[] = [], attachments: PendingAttachment[] = [], typed?: string): Promise<boolean> => {
    const session = sessions.current.get(key);
    const queue = queues.current.get(key);
    if (!session || !queue) return false;
    const { phase } = session.snapshot;
    const { rows, paused } = queue.view;
    const first = !rows.some((row) => row.state === "sending") && (!rows.length || paused !== null);
    // Before the conversation is open there is nothing to send to: the message waits for the sign-in.
    if ((phase === "auth" && session.opened) || (phase === "ready" && first)) { void promptWith(key, { text, mentions, attachments }); return true; }
    const message: QueuedMessage = { text, typed: typed ?? text, mentions, attachments: attachments.map(({ data: _data, ...info }) => info) };
    writing.current += 1;
    try {
      await queue.add(message, attachments.map((a) => a.data), phase !== "turn" && phase !== "ready");
      // A provider that ended (idle limit, a crash) starts again for the message.
      if (phase === "ended" || phase === "failed") void session.restart();
      return true;
    } catch (cause) {
      setTexts((prev) => ({ ...prev, [key]: prev[key] || (typed ?? text) }));
      setError(messageOf(cause));
      return false;
    } finally {
      writing.current -= 1;
    }
  }, [promptWith]);

  const makeWorktreeRef = useRef<(name: string, title: string) => Promise<string>>(async () => { throw new Error("no repository"); });
  const inRepositoryRef = useRef(false);

  // Agents called by name: each works in a chat of its own under this one.
  const createChat = useCallback(async (parentChatId: string, agent: SavedAgent, provider: AgentInfo, request: string): Promise<string> => {
    const key = newId();
    const title = titleFrom(request);
    const parentCwd = relFolders.current.get(parentChatId) ?? chatsRef.current.find((c) => c.id === parentChatId)?.cwd ?? "";
    const cwd = agent.worktree && inRepositoryRef.current ? await makeWorktreeRef.current(worktreeName(agent.name), `${agent.name}: ${title}`) : parentCwd;
    relFolders.current.set(key, cwd);
    const profile = profileOf(agent);
    const saved = (await call("saveChat", { chat: { id: key, agentId: provider.id, title, titleBy: "first", cwd: cwd || null } })) as { chat: ChatRecord };
    await call("setCalled", { id: key, parentChatId, profile });
    savedIds.current.add(key);
    setChats((prev) => [{ ...saved.chat, parentChatId, profile }, ...prev.filter((c) => c.id !== key)]);
    void startSession(key, provider, null, cwd || null, undefined, calledAs(call, key, agent, null));
    return key;
  }, [call, startSession]);
  const listenCalls = useCallback((event: string, handler: () => void) => ctx.sdk.events.listen(event, handler), [ctx]);
  // RightPlace's own Agent Chat belongs to no project: it calls the agents of all of them.
  const agentProjects = useMemo(() => (home?.own ? () => projectsWithAgents(ctx.sdk.resources) : undefined), [home, ctx]);
  const agentCalls = useAgentCalls({
    call, wide, emit: host.emit, listen: listenCalls, projectId: ctx.projectId ?? null, resourceId: resourceId ?? "", projects: agentProjects,
    providers: agents, providersUnknown: agentsError !== null, chats, chatsLoaded, states, queueViews,
    session: (id) => sessions.current.get(id), queue: (id) => queues.current.get(id),
    run: runChat, createChat, onError: (cause) => setError(messageOf(cause)),
  });
  identityRef.current = agentCalls.identityOf;
  beforeSendingRef.current = agentCalls.beforeSending;
  const { prepare: prepareCalls, send: sendCalls, reload: reloadCalls, find: findAgent, withAnswers } = agentCalls;
  /** An agent dragged here from its own page is called by its name in the message. */
  const dropAgent = useMemo(() => agentDrop(ctx, findAgent, (problem) => setError(problem)), [ctx, findAgent]);
  /** Gives a message to the agents it calls; false when it calls none, so it goes to this chat's own provider. */
  const callAgents = useCallback(async (key: string, text: string, mentions: Mention[], attachments: PendingAttachment[], typed?: string): Promise<boolean> => {
    const chat = chatsRef.current.find((c) => c.id === key);
    if (!chat || chat.parentChatId) return false;
    const prepared = await prepareCalls(typed ?? text, key);
    if (!prepared) return false;
    await sendCalls(key, chat.title, { text, mentions, attachments: attachments.map(({ data: _data, ...info }) => info) }, attachments.map((a) => a.data), prepared);
    return true;
  }, [prepareCalls, sendCalls]);
  /** Sends what the person wrote in an open chat, to the agents it calls or to the chat's provider. */
  const sendInChat = useCallback((key: string, text: string, mentions: Mention[], attachments: PendingAttachment[], typed?: string) => {
    setTexts((prev) => ({ ...prev, [key]: "" }));
    void callAgents(key, text, mentions, attachments, typed)
      .then(async (called) => {
        setError(null);
        if (called) return;
        // The person's decision after a round goes with the agents' answers.
        const answers = withAnswers(key, text);
        if (await deliver(key, answers?.text ?? text, mentions, attachments, typed ?? (answers ? text : undefined))) answers?.sent();
      })
      .catch((cause) => { setTexts((prev) => ({ ...prev, [key]: prev[key] || (typed ?? text) })); setError(messageOf(cause)); });
  }, [callAgents, deliver, withAnswers]);
  const sendFromDraft = useCallback(async (text: string, mentions: Mention[] = [], attachments: PendingAttachment[] = [], typed?: string) => {
    const agentId = draftAgentId;
    if (!agentId || !agentOf(agentId)) return;
    const draft = draftRef.current;
    let cwd = draftCwdRef.current;
    // Agents the first message calls are looked up before anything is made.
    let calledFirst: Prepared | null;
    try {
      calledFirst = await prepareCalls(typed ?? text, null);
    } catch (cause) {
      setTexts((prev) => ({ ...prev, new: prev.new || (typed ?? text) }));
      setError(messageOf(cause));
      return;
    }
    const title = titleFrom((typed ?? text) || attachments.map((a) => a.name).join(", ") || text);
    if (freshRef.current) {
      const name = worktreeName(typed ?? text);
      try {
        cwd = await makeWorktreeRef.current(name, title);
      } catch (cause) {
        setTexts((prev) => ({ ...prev, new: prev.new || (typed ?? text) }));
        setError(`The worktree could not be made, so nothing was sent: ${messageOf(cause)}`);
        return;
      }
      freshRef.current = false;
      setFreshWorktree(false);
    }
    let key = draft?.key ?? newId();
    if (!draft?.started || draft.agentId !== agentId || draft.cwd !== cwd) {
      if (draft?.started) void stopSession(draft.key);
      key = newId();
      void startSession(key, agentOf(agentId)!, null, cwd || null, undefined, null, picksOf(agentId));
    }
    setDraft(null);
    setDraftPicks(null);
    setTexts((prev) => ({ ...prev, new: "" }));
    savedIds.current.add(key);
    const agentSessionId = draftSessionIds.current.get(key) ?? null;
    draftSessionIds.current.delete(key);
    relFolders.current.set(key, cwd);
    setSelected(key);
    try {
      const saved = (await call("saveChat", { chat: { id: key, agentId, title, titleBy: "first", agentSessionId, cwd: cwd || null } })) as { chat: ChatRecord };
      setChats((prev) => [saved.chat, ...prev.filter((c) => c.id !== key)]);
    } catch (cause) {
      setError(String(cause));
    }
    // After the chat is saved: its queue belongs to it.
    if (calledFirst) {
      await sendCalls(key, title, { text, mentions, attachments: attachments.map(({ data: _data, ...info }) => info) }, attachments.map((a) => a.data), calledFirst)
        .catch((cause) => { setTexts((prev) => ({ ...prev, [key]: prev[key] || (typed ?? text) })); setError(messageOf(cause)); });
      return;
    }
    void deliver(key, text, mentions, attachments, typed);
  }, [draftAgentId, agentOf, startSession, stopSession, deliver, call, prepareCalls, sendCalls]);

  /** Moves a chat to the top of the list when a message is sent in it. */
  // A chat's time moves only on activity: the person sends a message, or a
  // turn of its provider ends. Opening a chat marks it seen without moving it.
  // A chat is unread when its last activity is later than when it was seen.
  const touch = useCallback((id: string, seen: boolean, person = false) => {
    const chat = chatsRef.current.find((c) => c.id === id);
    if (!chat) return;
    const at = Date.now();
    setChats((prev) => [{ ...chat, lastUsedAt: at, seenAt: seen ? at : chat.seenAt }, ...prev.filter((c) => c.id !== id)]);
    void call("saveChat", { chat: { id, agentId: chat.agentId, touch: true, seen, ...(person ? { person } : {}) } }).catch(() => {});
  }, [call]);
  const markSeen = useCallback((id: string) => {
    const chat = chatsRef.current.find((c) => c.id === id);
    if (!chat || !isUnread(chat)) return;
    setChats((prev) => prev.map((c) => (c.id === id ? { ...c, seenAt: Date.now() } : c)));
    void call("saveChat", { chat: { id, agentId: chat.agentId, seen: true } }).catch(() => {});
  }, [call]);
  // A turn that ends is activity: the chat moves up, and it is seen only when
  // it is the open chat and the page is shown.
  const lastPhase = useRef(new Map<string, string>());
  useEffect(() => {
    for (const [key, state] of Object.entries(states)) {
      const before = lastPhase.current.get(key);
      lastPhase.current.set(key, state.phase);
      if (before === "turn" && state.phase !== "turn" && savedIds.current.has(key)) {
        touch(key, key === selected && document.visibilityState === "visible");
      }
    }
  }, [states, selected, touch]);
  // The open chat is seen while the page is shown.
  useEffect(() => {
    if (!selected) return;
    const look = () => { if (document.visibilityState === "visible") markSeen(selected); };
    look();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [selected, chats, markSeen]);

  const closeChat = useCallback(async (id: string) => {
    setSelected(null);
    await stopSession(id);
  }, [stopSession]);

  // A chat runs on when its page goes away (another window may show it, and
  // any page can open it again); only a new chat nobody sent is ended. The
  // page is held only while a message is being written to the queue.
  useEffect(() => {
    const guard = ctx.viewActivity?.registerExitGuard(async () => {
      return writing.current ? { safe: false, reason: "pending-write" as const } : { safe: true };
    });
    const live = sessions.current;
    const waiting = queues.current;
    return () => {
      guard?.();
      for (const queue of waiting.values()) queue.close();
      waiting.clear();
      for (const [key, session] of live) {
        if (savedIds.current.has(key)) session.leave();
        else void session.discard();
      }
      live.clear();
    };
  }, [ctx]);

  const [renaming, setRenaming] = useState<ChatRecord | null>(null);
  const [renameText, setRenameText] = useState("");
  const saveTitle = useCallback(async (chat: ChatRecord, title: string, by: "agent" | "person") => {
    const saved = (await call("saveChat", { chat: { id: chat.id, agentId: chat.agentId, title, titleBy: by } })) as { chat: ChatRecord };
    setChats((prev) => prev.map((c) => (c.id === chat.id ? { ...c, title: saved.chat.title, titleBy: saved.chat.titleBy } : c)));
  }, [call]);
  // A provider that names its conversation (ACP session_info_update) names the
  // chat, unless the person renamed it.
  useEffect(() => {
    for (const chat of chats) {
      const title = states[chat.id]?.transcript.title?.trim().slice(0, 80);
      if (title && chat.titleBy !== "person" && chat.title !== title && savedIds.current.has(chat.id)) {
        void saveTitle(chat, title, "agent").catch((cause) => setError(`The provider's title was not saved: ${String(cause)}`));
      }
    }
  }, [chats, states, saveTitle]);
  // Archive keeps the chat's record out of the list; Delete removes it (the
  // provider keeps its own history). Either one closes the chat if it is open.
  const [deleting, setDeleting] = useState<ChatRecord | null>(null);
  /** The worktree only the chat being deleted works in, and what is left of it to decide. */
  const [chatWorktree, setChatWorktree] = useState<{ chatId: string; folder: string; worktree: Worktree } | null>(null);
  const [removing, setRemoving] = useState<{ folder: string; worktree: Worktree } | null>(null);
  const askDelete = useCallback((chat: ChatRecord) => {
    setDeleting(chat);
    setChatWorktree(null);
    const folder = chat.cwd;
    if (!folder || !isOutside(folder)) return;
    void listWorktrees(call, { folder }).then((list) => {
      const worktree = list && worktreeAt(list, folder);
      const shared = chatsRef.current.some((c) => c.id !== chat.id && c.cwd && worktree && worktreeAt([worktree], c.cwd));
      if (worktree && madeByAgentChat(worktree) && !shared) setChatWorktree({ chatId: chat.id, folder, worktree });
    });
  }, [call]);
  const sideRef = useRef<{ key: string; of: string } | null>(null);
  const closeSideRef = useRef<() => void>(() => {});
  const leaveChat = useCallback(async (id: string) => {
    if (sideRef.current?.of === id) closeSideRef.current();
    if (selected === id) newChat();
    if (sessions.current.has(id)) await stopSession(id);
  }, [selected, newChat, stopSession]);
  const archive = useCallback(async (chat: ChatRecord, archived: boolean) => {
    try {
      const saved = (await call("archiveChat", { id: chat.id, archived })) as { chat: ChatRecord };
      setChats((prev) => prev.map((c) => (c.id === chat.id ? { ...c, archivedAt: saved.chat.archivedAt ?? null } : c)));
      if (archived) await leaveChat(chat.id);
    } catch (cause) {
      setError(String(cause));
    }
  }, [call, leaveChat]);
  const confirmDelete = useCallback(async () => {
    const chat = deleting;
    setDeleting(null);
    if (!chat) return;
    const left = chatWorktree?.chatId === chat.id ? chatWorktree : null;
    try {
      await leaveChat(chat.id);
      await call("deleteChat", { id: chat.id });
      void call("stopAgent", { key: chat.id }).catch(() => {}).then(() => forgetChat(host, chat.id));
      savedIds.current.delete(chat.id);
      forgetChapters(viewState, chat.id);
      setChats((prev) => prev.filter((c) => c.id !== chat.id).map((c) => (c.parentChatId === chat.id ? { ...c, parentChatId: null } : c)));
      void reloadCalls();
      if (left) {
        // No chat works there any more. A folder with uncommitted work stays, and Git lists it.
        await call("lockWorktree", { folder: left.folder, name: left.worktree.name });
        if (left.worktree.valid && left.worktree.changedFiles + left.worktree.untrackedFiles === 0) setRemoving(left);
      }
    } catch (cause) {
      setError(String(cause));
    }
  }, [deleting, chatWorktree, leaveChat, call, host, reloadCalls]);

  // A copy of a chat, made by its provider: a chat of its own (fork), or one
  // beside it for a question (side chat), which goes away when it is closed.
  const [copying, setCopying] = useState<"fork" | "side" | null>(null);
  const [side, setSide] = useState<{ key: string; of: string } | null>(null);
  const closeSide = useCallback(() => {
    const open = sideRef.current;
    if (!open) return;
    sideRef.current = null;
    setSide(null);
    void stopSession(open.key);
  }, [stopSession]);
  closeSideRef.current = closeSide;
  const saveCopy = useCallback(async (key: string, of: string) => {
    const source = chatsRef.current.find((c) => c.id === of);
    const session = sessions.current.get(key);
    if (!session) return;
    const cwd = relFolders.current.get(key) ?? "";
    const title = forkTitle(source?.title || "New chat", chatsRef.current.map((c) => c.title));
    // A person's title: the provider's own title for the copy is the first chat's.
    const saved = (await call("saveChat", { chat: { id: key, agentId: session.agent.id, title, titleBy: "person", agentSessionId: session.snapshot.sessionId, cwd: cwd || null } })) as { chat: ChatRecord };
    savedIds.current.add(key);
    draftSessionIds.current.delete(key);
    setChats((prev) => [saved.chat, ...prev.filter((c) => c.id !== key)]);
    touchedRef.current = true;
    setSelected(key);
  }, [call]);
  const copyChat = useCallback(async (of: string, as: "fork" | "side", at?: string) => {
    const source = sessions.current.get(of);
    const from = source?.snapshot.sessionId;
    if (!source || !from) return;
    const key = newId();
    const cwd = relFolders.current.get(of) ?? chatsRef.current.find((c) => c.id === of)?.cwd ?? "";
    relFolders.current.set(key, cwd);
    setError(null);
    if (as === "side") {
      closeSide();
      sideRef.current = { key, of };
      setSide(sideRef.current);
    }
    setCopying(as);
    try {
      await startSession(key, source.agent, null, cwd || null, { of: from, modeId: source.snapshot.transcript.currentModeId, at });
      if (as === "fork") await saveCopy(key, of);
    } catch (cause) {
      // A side chat closed while it was starting is not an error.
      if (as === "side" && sideRef.current?.key !== key) return;
      if (as === "side") closeSide(); else void stopSession(key);
      setError(`${source.agent.name} could not copy this chat: ${messageOf(cause)}`);
    } finally {
      setCopying((now) => (now === as ? null : now));
    }
  }, [startSession, saveCopy, closeSide, stopSession]);
  /** The prompt the person wants to go back to before, while they are asked. */
  const [rewinding, setRewinding] = useState<{ key: string; cursorId: string; prompt: string } | null>(null);
  const rewind = useCallback(async () => {
    const to = rewinding;
    setRewinding(null);
    if (!to) return;
    try {
      await sessions.current.get(to.key)?.rewind(to.cursorId);
      // The prompt comes back to the box, to be changed and sent again.
      setTexts((prev) => (prev[to.key]?.trim() ? prev : { ...prev, [to.key]: to.prompt }));
    } catch (cause) {
      setError(`The chat could not go back: ${messageOf(cause)}`);
    }
  }, [rewinding]);
  const keepSide = useCallback(() => {
    const open = sideRef.current;
    if (!open) return;
    void saveCopy(open.key, open.of).then(() => { sideRef.current = null; setSide(null); }).catch((cause) => setError(messageOf(cause)));
  }, [saveCopy]);

  const commitRename = useCallback(() => {
    const chat = renaming;
    const title = renameText.trim().slice(0, 80);
    setRenaming(null);
    if (chat && title && title !== chat.title) void saveTitle(chat, title, "person").catch((cause) => setError(String(cause)));
  }, [renaming, renameText, saveTitle]);

  // The chat list shows once the chats and the providers (their marks) are in.
  const listReady = chatsLoaded && agents !== null;
  const agentName = (id: string) => agentOf(id)?.name ?? providerName(id);
  const chatTitle = (c: ChatRecord) => c.title || states[c.id]?.transcript.title || "New chat";
  // The Archived section starts closed; whether it is open is kept per Resource.
  const [archivedOpen, setArchivedOpen] = useState(false);
  useEffect(() => {
    void viewState?.get<boolean>(ARCHIVED_OPEN_KEY).then((open) => { if (open) setArchivedOpen(true); }).catch(() => {});
  }, [viewState]);
  const toggleArchived = useCallback((open: boolean) => {
    setArchivedOpen(open);
    void viewState?.set(ARCHIVED_OPEN_KEY, open).catch(() => {});
  }, [viewState]);
  // The models and modes a provider lists, for choosing an agent's (Agents Applet).
  const knownOptions = useRef(new Map<string, string>());
  useEffect(() => {
    for (const [key, state] of Object.entries(states)) {
      const provider = sessions.current.get(key)?.agent.id;
      if (!provider || state.phase === "starting") continue;
      const selects = selectOptions(state.transcript);
      const choices = (category: string) => (selects.find((o) => o.category === category)?.options ?? []).map((o) => ({ id: o.value, name: o.name }));
      const options = { models: choices("model"), modes: state.modes.length ? state.modes.map((m) => ({ id: m.id, name: m.name })) : choices("mode") };
      const text = JSON.stringify(options);
      if ((!options.models.length && !options.modes.length) || knownOptions.current.get(provider) === text) continue;
      knownOptions.current.set(provider, text);
      void call("saveOptions", { agentId: provider, ...options }).catch(() => {});
    }
  }, [states, call]);

  // An agent's chat is listed under the chat that called it, while that one is there.
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    void viewState?.get<string[]>(FOLDED_KEY).then((ids) => { if (Array.isArray(ids)) setFolded(new Set(ids)); }).catch(() => {});
  }, [viewState]);
  const fold = useCallback((id: string, open: boolean) => {
    setFolded((prev) => {
      const next = new Set(prev);
      if (open) next.delete(id); else next.add(id);
      void viewState?.set(FOLDED_KEY, [...next]).catch(() => {});
      return next;
    });
  }, [viewState]);
  const childrenOf = useMemo(() => {
    const byParent = new Map<string, ChatRecord[]>();
    const ids = new Set(chats.map((c) => c.id));
    for (const c of [...chats].sort((a, b) => a.createdAt - b.createdAt)) {
      if (c.parentChatId && ids.has(c.parentChatId) && !c.archivedAt) byParent.set(c.parentChatId, [...(byParent.get(c.parentChatId) ?? []), c]);
    }
    return byParent;
  }, [chats]);
  const isChild = (c: ChatRecord) => !!c.parentChatId && (childrenOf.get(c.parentChatId)?.includes(c) ?? false);
  const activeChats = chats.filter((c) => !c.archivedAt && !isChild(c));
  const archivedChats = chats.filter((c) => c.archivedAt);
  const waitingIn = (c: ChatRecord) => queueViews[c.id]?.rows.length ?? c.waiting ?? 0;
  const looks = useMemo<ReadonlyMap<string, AgentLook>>(() => new Map(agentCalls.saved.map((a) => [a.id, { color: a.color, portrait: a.portrait ?? null }])), [agentCalls.saved]);
  const portraitIcons = usePortraitIcons(agentCalls.saved);
  const iconOf = (profile: AgentProfile) => {
    const portrait = portraitIcons.get(profile.id);
    return portrait ? { iconImage: portrait } : agentIcon({ name: profile.name, color: looks.get(profile.id)?.color ?? profile.color });
  };
  const askingIn = (c: ChatRecord): number => (states[c.id]?.permissions.length ?? 0) + (childrenOf.get(c.id) ?? []).reduce((sum, child) => sum + askingIn(child), 0);
  const row = (c: ChatRecord) => ({
    id: c.id, label: c.profile ? `${c.profile.name}: ${chatTitle(c)}` : chatTitle(c), trailing: waitingIn(c) ? `${waitingIn(c)} waiting` : ago(c.lastUsedAt), icon: "MessageSquare",
    ...(c.profile ? iconOf(c.profile) : { agentIcon: agentOf(c.agentId)?.icon ?? c.agentId }),
    working: states[c.id]?.phase === "turn" || undefined,
    unread: (c.id !== selected && isUnread(c)) || undefined,
    count: askingIn(c) || undefined,
  });
  /** A chat's row, and those of the agents called from it: below it, or beside the list while the pointer is on a folded one. */
  const rows = (c: ChatRecord) => {
    const children = childrenOf.get(c.id);
    if (!children) return [row(c)];
    if (folded.has(c.id)) return [{ ...row(c), toggle: "closed" as const, flyout: children.map(row) }];
    return [{ ...row(c), toggle: "open" as const }, ...children.map((child) => ({ ...row(child), indent: 1 }))];
  };
  // An agent's chat opened from the menu beside a folded chat has no row of its own: the folded one is marked too.
  const foldedParent = chats.find((c) => c.id === selected)?.parentChatId;
  const marked = selected ? [selected, ...(foldedParent && folded.has(foldedParent) ? [foldedParent] : [])] : [];
  const model: SidebarModel = useMemo(() => ({
    body: [
      {
        type: "section", id: "chats", label: "Chats", count: listReady ? activeChats.length : undefined, loading: !listReady,
        actions: [{ type: "button", id: "new-chat", icon: "Plus", label: "New chat" }],
        emptyText: listReady ? "No chats yet." : "Loading chats…",
        content: {
          type: "list", id: "chats-list", selected: marked,
          items: !listReady ? [] : activeChats.flatMap(rows),
        },
      },
      ...(listReady && archivedChats.length > 0 ? [{
        type: "section" as const, id: "archived", label: "Archived", count: archivedChats.length, collapsible: true, collapsed: !archivedOpen,
        content: { type: "list" as const, id: "archived-list", selected: selected ? [selected] : [], items: archivedChats.map(row) },
      }] : []),
    ],
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [agents, chats, listReady, selected, states, archivedOpen, queueViews, folded, looks, portraitIcons]);

  const onAction = useCallback((action: SidebarAction, host: SidebarHostMenuPresenter) => {
    if (action.type === "sectionAction" && action.id === "new-chat") newChat();
    if (action.type === "toggle" && action.blockId === "chats-list") fold(action.id, action.open);
    if (action.type === "sectionToggle" && action.id === "archived") toggleArchived(!action.collapsed);
    const chatList = action.type !== "sectionAction" && "blockId" in action && (action.blockId === "chats-list" || action.blockId === "archived-list");
    if (action.type === "contextMenu" && chatList && action.id) {
      const chat = chats.find((c) => c.id === action.id);
      if (chat) {
        host.presentMenu(action.token, [
          { label: "Rename", icon: Pencil, onAction: () => { setRenameText(chatTitle(chat)); setRenaming(chat); } },
          chat.archivedAt
            ? { label: "Unarchive", icon: ArchiveRestore, onAction: () => void archive(chat, false) }
            : { label: "Archive", icon: Archive, onAction: () => void archive(chat, true) },
          { separator: true },
          { label: "Delete", icon: Trash2, danger: true, onAction: () => askDelete(chat) },
        ]);
      }
    }
    if (action.type === "select" && chatList) {
      const chat = chats.find((c) => c.id === action.id);
      if (chat) {
        touchedRef.current = true;
        open(chat);
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chats, open, newChat, states, archive, toggleArchived, askDelete, fold]);
  const { hostSidebar } = useSidebarHost({ ctx, model, onAction });

  // In a narrow pane the page's own chat list (hosts without a sidebar) opens over the chat instead of beside it.
  const [listOpen, setListOpen] = useState(false);
  const [appearance] = useAppearance(ctx);
  const chat = selected ? chats.find((c) => c.id === selected) : undefined;

  // The tab shows the open chat: its title and its provider's mark; "New chat"
  // on the new-chat page. Sent again when the page becomes visible, since the
  // host ignores updates from a hidden page.
  const tabTitle = chat ? chatTitle(chat) : "New chat";
  // On the new-chat page the mark is the provider picked there; cleared only when none is.
  const tabMark = chat ? agentOf(chat.agentId)?.icon ?? chat.agentId : (draftAgentId ? agentOf(draftAgentId)?.icon ?? draftAgentId : "");
  useEffect(() => {
    // `agentIcon` is newer than the SDK build this repository links; older hosts ignore it.
    const meta = { title: tabTitle, agentIcon: tabMark } as { title: string };
    const update = () => { void ctx.sdk.workspaces?.updateTab?.(meta).catch(() => {}); };
    update();
    const onShow = () => { if (document.visibilityState === "visible") update(); };
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", onShow);
    return () => {
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("focus", onShow);
    };
  }, [ctx, tabTitle, tabMark]);
  // Links in a reply open through the host, in the default browser; nothing opens inside the page.
  const openLink = useCallback((href: string) => { void openWebLink(ctx, href); }, [ctx]);
  // Remote images in replies: Core fetches them (scope media:read) and returns an address the page may draw.
  const resolveImage = useMemo<ResolveImage | null>(() => {
    const media = ctx.sdk.remoteMedia;
    if (!media || !resourceId) return null;
    return async (url: string) => {
      const result = await media.acquire(resourceId, url);
      return result.status === "ok" && result.mime.startsWith("image/") && result.localUrl ? result.localUrl : null;
    };
  }, [ctx, resourceId]);
  const callsView = useMemo<CallsView>(() => ({
    profile: (id) => chats.find((c) => c.id === id)?.profile ?? undefined,
    open: (id) => { const target = chats.find((c) => c.id === id); return target ? () => { touchedRef.current = true; open(target); } : null; },
  }), [chats, open]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const run = (work: Promise<unknown>) => { void work.catch((cause) => setError(messageOf(cause))); };
  const composerAgents = useMemo<ComposerAgent[]>(() => [
    ...agentCalls.saved,
    ...agentCalls.teams.map((t) => ({ id: t.id, name: t.name, role: "Team", color: null, provider: null })),
  ], [agentCalls.saved, agentCalls.teams]);
  useEffect(() => {
    if (!calling) return;
    const agent = composerAgents.find((a) => a.id === calling);
    if (agent) {
      const token = `${mentionToken(agent.name)} `;
      const before = calledToken.current;
      calledToken.current = token;
      setCalling(null);
      // What was typed for a new chat before stays, after the name; the name of an earlier request goes.
      setTexts((prev) => {
        const text = prev.new ?? "";
        const typed = before && text.startsWith(before) ? text.slice(before.length) : text;
        return text.startsWith(token) ? prev : { ...prev, new: token + typed };
      });
      setNewChatTick((tick) => tick + 1);
      return;
    }
    // One made since the list was read.
    void findAgent(calling);
    const timer = window.setTimeout(() => { setCalling(null); setError("That agent was not found here. Write @ and choose one from the list."); }, CALLING_MS);
    return () => window.clearTimeout(timer);
  }, [calling, composerAgents, findAgent]);
  const mentioned = useMemo<MentionedAgent[]>(() => composerAgents.map((a) => ({ ...a, providerName: agents?.find((p) => p.id === a.provider)?.name ?? null })), [composerAgents, agents]);
  const chatAgents: ChatAgent[] = chat ? (childrenOf.get(chat.id) ?? []).filter((c) => c.profile).map((c) => ({
    chatId: c.id, profile: c.profile!, state: states[c.id], call: agentCalls.calls.filter((x) => x.chatId === c.id && isOpen(x)).pop(),
    used: agentCalls.used.find((u) => u.id === chat.id && u.chatId === c.id)?.used ?? 0,
  })) : [];
  const [viewing, setViewing] = useState<{ key: string; id: string } | null>(null);
  const usedHere = chat ? agentCalls.used.filter((u) => u.id === chat.id) : [];
  const pending = chat ? groupsOf(agentCalls.calls.filter((c) => c.parentChatId === chat.id)) : [];
  const parentChat = chat?.parentChatId ? chats.find((c) => c.id === chat.parentChatId) : undefined;
  const chapters = useChapters(viewState, chat ? chat.id : null);
  const current = selected ? states[selected] : undefined;
  const temporary = useMemo(() => (current ? agentsNow(current.transcript) : []), [current?.transcript]);
  const session = selected ? sessions.current.get(selected) : undefined;
  const sideSession = side && side.of === selected ? sessions.current.get(side.key) : undefined;
  const sideState = side && side.of === selected ? states[side.key] : undefined;
  // The provider says whether it copies a conversation; one with a turn running is not copied.
  const canCopy = !!session?.canFork && !!chat && (current?.phase === "ready" || current?.phase === "ended");
  const actions = useMemo<AnswerActions>(() => (canCopy && selected
    ? { onFork: (at) => void copyChat(selected, "fork", at), onSideChat: (at) => void copyChat(selected, "side", at), busy: copying,
      ...(current?.phase === "ready" ? { onRewind: (cursorId: string, prompt: string) => setRewinding({ key: selected, cursorId, prompt }) } : {}) } : {}), [canCopy, selected, copyChat, copying, current?.phase]);
  const draftState = draft?.started ? states[draft.key] : undefined;
  const draftAgent = agentOf(draftAgentId ?? undefined);
  // The repository of the chat on screen, read again when a turn ends (the provider may have changed files).
  const projectId = ctx.projectId ?? null;
  const draftFolder = isOutside(draftCwd) ? draftCwd : projectRoot ? [projectRoot, draftCwd].filter(Boolean).join("/") : null;
  const shownFolder = selected ? current?.cwd ?? null : draftFolder;
  const git = useGitState(call, { folder: shownFolder, projectId: selected || draftCwd ? null : projectId }, `${selected ?? "new"}:${current?.phase === "turn"}`);
  // Where a new chat can work besides its folder: the repository's worktrees.
  const [worktrees, setWorktrees] = useState<Worktree[] | null>(null);
  const repository = !selected ? git.state?.repository ?? null : null;
  useEffect(() => {
    if (repository === null) { setWorktrees(null); return; }
    let live = true;
    void listWorktrees(call, repository ? { folder: repository } : { projectId }).then((list) => { if (live) setWorktrees(list); });
    return () => { live = false; };
  }, [call, repository, projectId, newChatTick]);
  inRepositoryRef.current = !!git.state;
  makeWorktreeRef.current = async (name, title) => {
    if (!git.state) throw new Error("this folder is not in a repository");
    const made = (await call("createWorktree", {
      ...placeOf(git.state, projectId), name, newBranch: `chat/${name}`, reason: lockReason(title),
      ...(git.state.branch && !git.state.detached ? { base: git.state.branch } : {}),
    })) as { worktree: Worktree };
    return insideWorktree(made.worktree.path, git.state.repository, shownFolder);
  };
  const chosenWorktree = worktrees && draftFolder ? worktreeAt(worktrees, draftFolder)?.path ?? null : null;
  const chooseFresh = (fresh: boolean) => {
    freshRef.current = fresh;
    setFreshWorktree(fresh);
    if (fresh && draftRef.current?.started) warmDraft(draftRef.current.agentId);
  };
  const placeMenu = !selected && git.state && worktrees ? (
    <PlaceMenu git={git.state} worktrees={worktrees} fresh={freshWorktree} chosen={chosenWorktree}
      onThisFolder={() => { chooseFresh(false); if (chosenWorktree) pickDraftFolder(homeFolder.current); }}
      onFresh={() => chooseFresh(true)}
      onWorktree={(w) => { chooseFresh(false); if (!chosenWorktree) homeFolder.current = draftCwd; pickDraftFolder(w.path); }} />
  ) : undefined;
  const review = git.state ? () => {
    void openGit(ctx, git.state!.repository, projectId).then(git.refresh, (cause) => setError(`Git could not be opened: ${messageOf(cause)}`));
  } : undefined;

  return (
    <LooksContext.Provider value={looks}>
    <LocalModels.Provider value={ctx.sdk.models?.list}>
    <div className="comp-agent-chat-app @container relative flex h-full min-h-0 w-full min-w-0 overflow-hidden" style={APP_TEXT_SIZE}>
      {!hostSidebar && (
        <>
        {listOpen && <div className="comp-agent-chat-app__shade absolute inset-0 z-30 bg-background/70 @2xl:hidden" aria-hidden onClick={() => setListOpen(false)} />}
        <aside id="comp-agent-chat-list" className={`comp-agent-chat-app__aside w-60 max-w-[85%] shrink-0 overflow-auto border-r border-border/40 bg-background p-2 @2xl:static @2xl:block ${listOpen ? "comp-agent-chat-app__aside--open absolute inset-y-0 left-0 z-40" : "hidden"}`}>
          <Button size="sm" className="comp-agent-chat-app__new w-full" onClick={() => { setListOpen(false); newChat(); }}>New chat</Button>
          {[...activeChats.flatMap((c) => [c, ...(childrenOf.get(c.id) ?? [])]), ...archivedChats].map((c) => (
            <button key={c.id} type="button" className={`comp-agent-chat-app__chat ${isChild(c) ? "ml-4 max-w-[calc(100%-1rem)]" : ""} flex w-full items-center gap-2 truncate rounded px-2 py-1 text-left hover:bg-foreground/5 ${c.id === selected ? "bg-foreground/5" : ""}`}
              data-rp-id={c.id} data-rp-type="agent-chat.chat" data-rp-label={chatTitle(c)} onClick={() => { setListOpen(false); open(c); }}>
              {c.profile ? <AgentFace profile={c.profile} size={14} /> : <ProviderMark icon={agentOf(c.agentId)?.icon ?? c.agentId} size={14} />}
              <span className="truncate">{c.profile ? `${c.profile.name}: ` : ""}{chatTitle(c)}</span>
            </button>
          ))}
        </aside>
        </>
      )}
      <main className="comp-agent-chat-app__main flex min-w-0 flex-1 flex-col">
        <div className="comp-agent-chat-app__toolbar flex shrink-0 items-center gap-2 border-b border-border/40 px-3" style={{ height: "var(--toolbar-height)" }}>
          {!hostSidebar && (
            <button type="button" className="comp-agent-chat-app__list-toggle -ml-1 flex size-6 shrink-0 items-center justify-center rounded hover:bg-foreground/5 @2xl:hidden"
              aria-label="Chats" title="Chats" aria-expanded={listOpen} aria-controls="comp-agent-chat-list" onClick={() => setListOpen((v) => !v)}>
              <PanelLeft size={15} className="opacity-70" />
            </button>
          )}
          {parentChat && (
            <button type="button" className="comp-agent-chat-app__parent flex h-6 max-w-[40%] min-w-0 shrink items-center gap-1 rounded px-1 opacity-70 hover:bg-foreground/5 hover:opacity-100"
              title={`Called from ${chatTitle(parentChat)}`} onClick={() => open(parentChat)}>
              <ChevronLeft size={14} className="shrink-0" /><span className="truncate">{chatTitle(parentChat)}</span>
            </button>
          )}
          {chat?.profile && <AgentFace profile={chat.profile} size={16} />}
          <span className="comp-agent-chat-app__title min-w-0 truncate font-medium">{chat ? `${chat.profile ? `${chat.profile.name}: ` : ""}${chatTitle(chat)}` : "New chat"}</span>
          {session && (
            <span className="comp-agent-chat-app__provider ml-auto flex min-w-0 items-center gap-1.5 opacity-70 @max-xs:hidden">
              <ProviderMark icon={session.agent.icon} size={14} />
              <span className="truncate">{session.agent.name}{session.agent.version ? ` ${session.agent.version}` : ""}</span>
            </span>
          )}
          {session && (
            <Button variant="ghost" size="sm" className="comp-agent-chat-app__close h-6 shrink-0 @max-xs:ml-auto" onClick={() => void closeChat(session.key)}>Close</Button>
          )}
          {!hostSidebar && (
            <button type="button" className={`comp-agent-chat-app__new-chat -mr-1 flex size-6 shrink-0 items-center justify-center rounded hover:bg-foreground/5 @2xl:hidden ${session ? "" : "ml-auto"}`}
              aria-label="New chat" title="New chat" onClick={() => { setListOpen(false); newChat(); }}>
              <Plus size={15} className="opacity-70" />
            </button>
          )}
        </div>
        <AppearanceContext.Provider value={appearance}>
        <CallsContext.Provider value={callsView}>
        <MentionsContext.Provider value={mentioned}>
        <div ref={bodyRef} className="comp-agent-chat-app__body relative flex min-h-0 flex-1" style={chatStyle(appearance)}>
        <div className="comp-agent-chat-app__content flex min-h-0 min-w-0 flex-1 flex-col">
        {error && <p className="comp-agent-chat-app__error px-4 py-2 wrap-anywhere text-destructive" role="alert">{error}</p>}
        <AgentStrip agents={chatAgents} temporary={temporary} transcript={current?.transcript} onOpenTemporary={(id) => { if (selected) setViewing({ key: selected, id }); }} turn={current?.phase === "turn"}
          use={usedHere.length ? { used: usedHere.reduce((sum, u) => sum + u.used, 0), budget: usedHere[0]!.budget } : null}
          onMore={() => { if (chat) void agentCalls.allowMore(chat.id).catch((cause) => setError(messageOf(cause))); }}
          onAnswer={(id, ask, optionId) => sessions.current.get(id)?.answerPermission(ask.id, optionId)}
          onStop={() => { if (chat) void agentCalls.stopAll(chat.id).catch((cause) => setError(messageOf(cause))); }} />
        {selected && session && current ? (
          <ChatView takesFocus={!embedded || touchedRef.current}
            cachedOptions={models.get(session.agent.id)}
            viewing={viewing?.key === session.key ? viewing.id : null} onView={(id) => setViewing(id ? { key: session.key, id } : null)}
            session={session} state={current} dropContext={dropContext} nativeDrops={nativeDrops}
            text={texts[session.key] ?? ""} onText={(t) => setTexts((prev) => ({ ...prev, [session.key]: t }))}
            agents={agents ?? []}
            openLink={openLink}
            resolveImage={resolveImage}
            onSend={(t, mentions, attachments, typed) => { sendInChat(session.key, t, mentions, attachments, typed); touch(session.key, true, true); }}
            savedAgents={chat?.parentChatId ? undefined : composerAgents} dropAgent={chat?.parentChatId ? undefined : dropAgent}
            pending={pending.length > 0 ? pending.map((group) => group[0]!.team
              ? <TeamBlock key={group[0]!.groupId} group={group} states={states} onDismiss={() => agentCalls.dismiss(group[0]!.groupId)}
                  onChoose={(choice) => run(agentCalls.setRound(group[0]!.groupId, choice))} onStart={(plan, isNew) => run(agentCalls.startPlan(group, plan, isNew))} onNote={(note) => run(agentCalls.noteTeam(group, note))} />
              : <PendingCalls key={group[0]!.groupId} group={group} states={states} onDismiss={() => agentCalls.dismiss(group[0]!.groupId)}
              onChoose={(choice) => void agentCalls.setRound(group[0]!.groupId, choice).catch((cause) => setError(messageOf(cause)))} onGoOn={() => void agentCalls.goOnNow(group).catch((cause) => setError(messageOf(cause)))} />) : undefined}
            git={git.state} onReview={review}
            queue={queues.current.get(session.key)} queueView={queueViews[session.key]} onError={(cause) => setError(messageOf(cause))}
            listEntries={isOutside(chat?.cwd ?? relFolders.current.get(session.key)) ? undefined : (dir) => listEntriesIn(chat?.cwd ?? relFolders.current.get(session.key) ?? "", dir)}
            onNewChat={newChat} onSetUpProviders={openProviders}
            onRename={chat ? () => { setRenameText(chatTitle(chat)); setRenaming(chat); } : undefined}
            actions={actions} chapters={chapters}
          />
        ) : selected && chat ? (
          <SavedChat chatId={chat.id} provider={{ id: chat.agentId, name: agentName(chat.agentId), icon: chat.agentId }} call={call} openLink={openLink} resolveImage={resolveImage}>
            <p className="opacity-80">{agentsError ?? `This chat's provider, ${agentName(chat.agentId)}, is not turned on.${settingsHint ? " Open Settings, then choose Providers." : ""}`}</p>
            {!agentsError && <Button className="comp-agent-chat-app__setup" onClick={() => void openProviders()}>Set up providers</Button>}
          </SavedChat>
        ) : !listReady || !restored ? (
          <div className="comp-agent-chat-app__loading m-auto flex items-center gap-2 opacity-70" role="status">
            <Spinner size={16} className="comp-agent-chat-app__spinner" />
            Loading…
          </div>
        ) : agents && agents.length === 0 ? (
          agentsError ? (
            <div className="comp-agent-chat-app__empty m-auto max-w-md p-6 text-center opacity-70">{agentsError}</div>
          ) : <Onboarding onSetUp={() => void openProviders()} hint={settingsHint} />
        ) : !home ? (
          homeError
            ? <div className="comp-agent-chat-app__empty m-auto max-w-md p-6 text-center opacity-70" role="alert">{homeError}</div>
            : <div className="comp-agent-chat-app__loading m-auto flex items-center gap-2 opacity-70" role="status">
                <Spinner size={16} className="comp-agent-chat-app__spinner" />
                Loading…
              </div>
        ) : (
          <div className="comp-agent-chat-new flex min-h-0 flex-1 flex-col justify-center px-4 pb-[12vh]" {...fileDrop(draftAttachRef, !!nativeDrops)}>
            <div className="comp-agent-chat-new__column mx-auto w-full max-w-(--agent-chat-width)">
              {draftAgent && (
                <div className="comp-agent-chat-new__hello mb-6 flex flex-col items-center gap-2 text-center">
                  <span className="comp-agent-chat-new__mark flex size-10 items-center justify-center rounded-xl bg-foreground/5">
                    <ProviderMark icon={draftAgent.icon} size={24} />
                  </span>
                  <span className="comp-agent-chat-new__title max-w-full wrap-anywhere text-xl font-semibold tracking-tight">
                    {draftState?.phase === "starting" ? `Starting ${draftAgent.name}`
                      : draftState?.phase === "failed" ? `${draftAgent.name} could not start`
                      : `Chat with ${draftAgent.name}`}
                  </span>
                  {draftState?.phase === "failed" && draftState.error && (
                    <p className="comp-agent-chat-new__error max-w-[min(42rem,100%)] whitespace-pre-wrap wrap-anywhere text-left text-destructive" role="alert">{draftState.error}</p>
                  )}
                  {draftState?.phase === "auth" && draft && sessions.current.get(draft.key) && (
                    <SignIn session={sessions.current.get(draft.key)!} state={draftState} queue={queues.current.get(draft.key)} onError={(cause) => setError(messageOf(cause))} />
                  )}
                </div>
              )}
              <Composer
                agents={agents ?? []}
                agentId={draftAgentId}
                onPickProvider={pickDraftProvider}
                state={draftState}
                session={draft?.started ? sessions.current.get(draft.key) : undefined}
                cachedOptions={draftAgentId ? models.get(draftAgentId) : undefined}
                picks={draftAgentId && draftPicks?.agentId === draftAgentId ? draftPicks.picks : undefined}
                onPick={(pick) => pickForDraft(draftAgentId, pick)}
                text={texts.new ?? ""}
                onText={(t) => setTexts((prev) => ({ ...prev, new: t }))}
                onTyping={() => warmDraft(draftAgentId)}
                folder={draftCwd}
                onPickFolder={pickDraftFolder}
                listFolders={listFolders}
                pickOutside={pickOutside}
                folderMemory={folders}
                rootName={projectFolderName} rootFolder={home.folder}
                onSend={(t, mentions, attachments, typed) => void sendFromDraft(t, mentions, attachments, typed)}
                listEntries={isOutside(draftCwd) ? undefined : (dir) => listEntriesIn(draftCwd, dir)}
                savedAgents={composerAgents} dropAgent={dropAgent}
                git={git.state} onReview={review} place={placeMenu} startsOnSend={freshWorktree}
                onNewChat={newChat} onSetUpProviders={openProviders}
                attachRef={draftAttachRef}
                dropContext={dropContext} nativeDrops={nativeDrops}
                autoFocus={!embedded || newChatTick > 0}
                focusKey={newChatTick}
              />
            </div>
          </div>
        )}
        </div>
        {side && sideSession && sideState && (
          <SideChat onClose={closeSide} onKeep={sideState.phase === "ready" && sideItems(sideState.transcript.items, true).some((item) => item.kind === "user") ? keepSide : undefined}>
            <ChatView takesFocus
              cachedOptions={models.get(sideSession.agent.id)}
              session={sideSession} state={{ ...sideState, transcript: { ...sideState.transcript, items: sideItems(sideState.transcript.items, sideState.phase !== "starting") } }}
              text={texts[side.key] ?? ""} onText={(t) => setTexts((prev) => ({ ...prev, [side.key]: t }))}
              agents={agents ?? []} openLink={openLink} resolveImage={resolveImage} git={null}
              onSend={(t, mentions, attachments, typed) => { setTexts((prev) => ({ ...prev, [side.key]: "" })); void deliver(side.key, t, mentions, attachments, typed); }}
              queue={queues.current.get(side.key)} queueView={queueViews[side.key]} onError={(cause) => setError(messageOf(cause))}
              listEntries={isOutside(relFolders.current.get(side.key)) ? undefined : (dir) => listEntriesIn(relFolders.current.get(side.key) ?? "", dir)}
              onNewChat={newChat} onSetUpProviders={openProviders}
            />
          </SideChat>
        )}
        <AgentTip areaRef={bodyRef} />
        </div>
        </MentionsContext.Provider>
        </CallsContext.Provider>
        </AppearanceContext.Provider>
      </main>
      <ConfirmDialog
        open={deleting !== null}
        kind="agent-chat.delete-chat"
        variant="danger"
        title="Delete this chat?"
        description={deleting ? `"${chatTitle(deleting)}" is removed from Agent Chat on this device. ${agentName(deleting.agentId)} keeps its own history of the conversation.${chatWorktree?.chatId === deleting.id && chatWorktree.worktree.changedFiles + chatWorktree.worktree.untrackedFiles > 0 ? ` Its worktree ${chatWorktree.worktree.name} has ${chatWorktree.worktree.changedFiles + chatWorktree.worktree.untrackedFiles === 1 ? "1 file that is" : `${chatWorktree.worktree.changedFiles + chatWorktree.worktree.untrackedFiles} files that are`} not committed; that folder is kept.` : ""}` : ""}
        confirmLabel="Delete"
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(null)}
      />
      <ConfirmDialog
        open={rewinding !== null}
        kind="agent-chat.rewind"
        variant="danger"
        title="Rewind to here?"
        description="This message and everything after it leave the chat. Changed files stay as they are."
        confirmLabel="Rewind"
        onConfirm={() => void rewind()}
        onCancel={() => setRewinding(null)}
      />
      <ConfirmDialog
        open={removing !== null}
        kind="agent-chat.remove-worktree"
        variant="danger"
        title="Remove the chat's worktree too?"
        description={removing ? `The folder ${removing.worktree.path} is deleted, with any files git ignores in it. Everything in it is committed; the branch ${removing.worktree.branch ?? ""} and its commits stay.` : ""}
        confirmLabel="Remove"
        cancelLabel="Keep"
        onConfirm={() => {
          const { folder, worktree } = removing!;
          setRemoving(null);
          void call("removeWorktree", { folder, name: worktree.name }).catch((cause) => setError(messageOf(cause)));
        }}
        onCancel={() => setRemoving(null)}
      />
      <Modal open={renaming !== null} onClose={() => setRenaming(null)} aria-label="Rename chat" maxWidth={420}
        className="comp-agent-chat-rename p-4">
        <form className="comp-agent-chat-rename__form flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); commitRename(); }}>
          <span className="comp-agent-chat-rename__title font-medium">Rename chat</span>
          <Input className="comp-agent-chat-rename__input" value={renameText} maxLength={80} autoFocus
            onChange={(e) => setRenameText(e.target.value)} />
          <div className="comp-agent-chat-rename__actions flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setRenaming(null)}>Cancel</Button>
            <Button type="submit" size="sm" disabled={!renameText.trim()}>Rename</Button>
          </div>
        </form>
      </Modal>
    </div>
    </LocalModels.Provider>
    </LooksContext.Provider>
  );
}

function ChatView({ takesFocus, viewing, onView, session, state, git, onReview, queue, queueView, onError, dropContext, nativeDrops, text, onText, onSend, agents, openLink, resolveImage, listEntries, onNewChat, onSetUpProviders, onRename, actions, chapters, savedAgents, dropAgent, pending, cachedOptions }: {
  /** The message box takes the keyboard when the chat opens. */
  takesFocus: boolean;
  /** What the chat's provider listed last (modelCache.ts). */
  cachedOptions?: ConfigSelect[];
  savedAgents?: ComposerAgent[]; dropAgent?: AgentDrop; pending?: ReactNode;
  /** The provider's own sub-agent that is open over this chat; kept here when the page does not keep it. */
  viewing?: string | null; onView?: (toolCallId: string | null) => void;
  actions?: AnswerActions; chapters?: Chapters | null;
  git: GitState | null; onReview?: () => void;
  queue?: ChatQueue; queueView?: QueueView; onError: (cause: unknown) => void;
  dropContext?: ContextDropTarget; nativeDrops?: NativeDrops;
  session: AgentSession; state: SessionState; text: string; onText: (t: string) => void; onSend: (t: string, mentions: Mention[], attachments: PendingAttachment[], typed?: string) => void; agents: AgentInfo[];
  openLink: (href: string) => void; resolveImage: ResolveImage | null; listEntries?: (dir: string) => Promise<EntryList>; onNewChat: () => void; onSetUpProviders: () => Promise<boolean>; onRename?: () => void;
}) {
  const { transcript } = state;
  const items = transcript.items;
  const [ownView, setOwnView] = useState<string | null>(null);
  const view = onView ?? setOwnView;
  const viewed = onView ? viewing : ownView;
  const temp = viewed ? agentsOf(transcript).find((item) => item.toolCallId === viewed) : undefined;
  const viewRef = useRef(view);
  viewRef.current = view;
  const temps = useMemo(() => ({ transcript, open: (id: string) => viewRef.current(id) }), [transcript]);
  const attachRef = useRef<((files: File[]) => void) | null>(null);
  // An opened chat loads its conversation first: message skeletons, no input.
  // A new chat whose first message waits for the provider shows that message instead.
  const waiting = queueView?.rows.length ?? 0;
  const loading = state.phase === "starting" && items.length === 0 && waiting === 0 && !pending;
  const onEditing = useCallback((id: string | null) => queue?.hold(id), [queue]);
  if (loading) {
    return (
      <div className="comp-agent-chat-view comp-agent-chat-view--loading flex min-h-0 flex-1 flex-col" aria-busy="true" aria-label="Loading the conversation">
        <div className="comp-agent-chat-view__items min-h-0 flex-1 overflow-hidden px-4 pt-6">
          <div className="comp-agent-chat-view__column mx-auto w-full max-w-(--agent-chat-width) space-y-6">
            {[0, 1, 2].map((row) => (
              <div key={row} className="comp-agent-chat-view__skeleton space-y-3">
                <div className="flex justify-end"><span className="h-9 w-2/5 animate-pulse rounded-2xl bg-foreground/10" /></div>
                <span className="block h-4 w-11/12 animate-pulse rounded bg-foreground/10" />
                <span className="block h-4 w-4/5 animate-pulse rounded bg-foreground/10" />
                <span className="block h-4 w-3/5 animate-pulse rounded bg-foreground/10" />
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }
  const footer = (state.permissions.length > 0 || state.phase === "auth" || state.phase === "turn" || pending) ? (
    <>
      {pending}
      {state.permissions.map((ask) => (
        <PermissionCard key={ask.id} title={ask.title} options={ask.options} onAnswer={(optionId) => session.answerPermission(ask.id, optionId)} />
      ))}
      {state.phase === "auth" && <SignIn session={session} state={state} queue={queue} onError={onError} />}
      {state.phase === "turn" && state.permissions.length === 0 && (
        <div className="comp-agent-chat-view__working flex items-center gap-2 opacity-70" role="status">
          <span className="comp-agent-chat-view__pulse size-1.5 animate-pulse rounded-full bg-foreground" />
          Working · <Elapsed since={state.since} />
        </div>
      )}
    </>
  ) : null;
  return (
    <TempContext.Provider value={temps}>
    <div className="comp-agent-chat-view relative flex min-h-0 flex-1 flex-col" {...fileDrop(attachRef, !!nativeDrops)}>
      {temp && <TempAgentView item={temp} transcript={transcript} openLink={openLink} onBack={() => view(null)} />}
      <Thread key={session.key} items={items} agent={session.agent} live={state.phase === "turn"}
        followKey={`${state.phase}:${state.permissions.length}:${pending ? "called" : ""}`} footer={footer} openLink={openLink} resolveImage={resolveImage} actions={actions} chapters={chapters} cursors={state.transcript.cursors} findable={!temp} />
      <div className="comp-agent-chat-view__dock shrink-0 px-4 pt-2 pb-4">
        <div className="mx-auto w-full max-w-(--agent-chat-width)">
          {queue && queueView && (
            <QueueList view={queueView} turn={state.phase === "turn"}
              onResume={() => void queue.resume().catch(onError)}
              onSendNow={(id) => void queue.sendNow(id).catch(onError)}
              onRemove={(id) => void queue.remove(id).catch(onError)}
              onMove={(id, before) => void queue.move(id, before).catch(onError)}
              onEditing={onEditing}
              onEdit={(row, next) => {
                // The context lines before the text stay as they were.
                const { text: sent, typed = sent, mentions = [] } = row.message;
                const lead = sent.endsWith(typed) ? sent.slice(0, sent.length - typed.length) : "";
                void queue.edit(row.id, { text: lead && !typed ? `${lead}\n\n${next}` : lead + next, typed: next, mentions: mentionsInText(next, mentions) })
                  .then((edited) => { if (!edited) onError("That message was already sent, so your change was not used."); }).catch(onError);
              }} />
          )}
          <Composer
            agents={agents} agentId={session.agent.id} state={state} session={session} cachedOptions={cachedOptions}
            git={git} onReview={onReview}
            onStop={queue ? () => void queue.stop().catch(onError) : undefined}
            waitProblem={waiting >= MAX_QUEUED ? `${MAX_QUEUED} messages are waiting already. Send or remove one first.` : null}
            text={text} onText={onText} onSend={onSend} autoFocus={takesFocus} savedAgents={savedAgents} dropAgent={dropAgent}
            listEntries={listEntries} onNewChat={onNewChat} onSetUpProviders={onSetUpProviders} onRename={onRename} attachRef={attachRef} dropContext={dropContext} nativeDrops={nativeDrops}
          />
        </div>
      </div>
    </div>
    </TempContext.Provider>
  );
}

/** Files dropped anywhere on the chat area go to the composer's attachments; with `native`, the host brings them (nativeDrop.ts). */
function fileDrop(attach: { current: ((files: File[]) => void) | null }, native: boolean) {
  const hasFiles = (t: DataTransfer | null) => !!t && Array.from(t.types).includes("Files");
  return {
    onDragOver: (e: DragEvent) => { if (hasFiles(e.dataTransfer)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } },
    onDrop: (e: DragEvent) => { if (!hasFiles(e.dataTransfer)) return; e.preventDefault(); if (!native) attach.current?.(Array.from(e.dataTransfer.files)); },
  };
}

/** A chat's title from its first message: the first line, at most 60 characters. */
/** Activity after the person last looked at the chat. */
function isUnread(chat: ChatRecord): boolean {
  return chat.seenAt != null && chat.lastUsedAt > chat.seenAt;
}

function titleFrom(text: string): string {
  const line = text.split("\n").find((l) => l.trim())?.trim() ?? "";
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}…` : line;
}
