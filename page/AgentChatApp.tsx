import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSidebarHost, type AppletCtx, type SidebarAction, type SidebarModel } from "@rightplace/applet-sdk/v2";
import { Button, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Textarea } from "@rightplace/ui";
import { AgentSession, type AgentInfo, type SessionHost, type SessionState } from "./acp/session.js";
import type { ChatItem } from "./acp/transcript.js";

const A = "@rightplace/agent-chat";
const AGENT_RELOAD_MS = 5000;

interface ChatRecord { id: string; agentId: string; agentSessionId: string | null; title: string; createdAt: number; lastUsedAt: number }

type Methods = Record<string, (params: Record<string, unknown>) => Promise<unknown>>;

function methodsOf(ctx: AppletCtx): Methods {
  return ctx.methods as unknown as Methods;
}

function newId(): string {
  return `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Agent Chat: the agents come from Core (Settings > AI tools); the sidebar
 * lists them and this Resource's chats; a new chat asks which agent to use.
 * Design: rightplace-project docs/proposals/2026-12-19-acp-client-design.md §4.1.
 */
export default function AgentChatApp({ ctx }: { ctx: AppletCtx }) {
  const resourceId = ctx.resourceId ?? undefined;
  const methods = methodsOf(ctx);
  const call = useCallback(
    (verb: string, params: Record<string, unknown> = {}) => methods[`${A}.${verb}`]({ resourceId, ...params }),
    [methods, resourceId],
  );

  const [agents, setAgents] = useState<AgentInfo[] | null>(null);
  const [chats, setChats] = useState<ChatRecord[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sessions = useRef(new Map<string, AgentSession>());
  const [states, setStates] = useState<Record<string, SessionState>>({});

  const refresh = useCallback(async () => {
    try {
      const [agentList, chatList] = await Promise.all([call("listAgents"), call("listChats")]);
      setAgents(((agentList as { agents?: AgentInfo[] })?.agents ?? []) as AgentInfo[]);
      setChats(((chatList as { chats?: ChatRecord[] })?.chats ?? []) as ChatRecord[]);
    } catch (cause) {
      setError(String(cause));
      setAgents([]);
    }
  }, [call]);
  useEffect(() => { void refresh(); }, [refresh]);

  // Core sends no event when an agent is turned on or off in Settings > AI
  // tools, so the agent list is read again when the window regains focus or
  // becomes visible, and every few seconds while the page is shown.
  const reloadAgents = useCallback(async () => {
    try {
      const agentList = await call("listAgents");
      const next = ((agentList as { agents?: AgentInfo[] })?.agents ?? []) as AgentInfo[];
      setAgents((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    } catch {
      // keep the last list; the next reload tries again
    }
  }, [call]);
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === "visible") void reloadAgents(); };
    window.addEventListener("focus", onShow);
    document.addEventListener("visibilitychange", onShow);
    const timer = window.setInterval(onShow, AGENT_RELOAD_MS);
    return () => {
      window.removeEventListener("focus", onShow);
      document.removeEventListener("visibilitychange", onShow);
      window.clearInterval(timer);
    };
  }, [reloadAgents]);

  const host: SessionHost = useMemo(() => ({
    call: (method, params) => call(method, params),
    listen: (event, handler) => ctx.sdk.events.listen(event, handler),
  }), [call, ctx]);

  const open = useCallback((chat: ChatRecord) => {
    setSelected(chat.id);
    if (sessions.current.has(chat.id)) return;
    const agent = agents?.find((a) => a.id === chat.agentId);
    if (!agent) {
      setError("This chat's agent is not turned on in Settings > AI tools.");
      return;
    }
    const session = new AgentSession(
      host, chat.id, agent,
      (state) => setStates((prev) => ({ ...prev, [chat.id]: state })),
      (sessionId) => { void call("saveChat", { chat: { id: chat.id, agentId: chat.agentId, agentSessionId: sessionId } }).then(() => refresh()); },
    );
    sessions.current.set(chat.id, session);
    setStates((prev) => ({ ...prev, [chat.id]: session.snapshot }));
    void session.start(chat.agentSessionId);
  }, [agents, host, call, refresh]);

  const startNew = useCallback(async (agentId: string) => {
    setChoosing(false);
    const id = newId();
    const saved = (await call("saveChat", { chat: { id, agentId, title: "" } })) as { chat: ChatRecord };
    setChats((prev) => [saved.chat, ...prev]);
    open(saved.chat);
  }, [call, open]);

  const closeChat = useCallback(async (id: string) => {
    const session = sessions.current.get(id);
    sessions.current.delete(id);
    await session?.stop();
  }, []);

  // Stop every agent when the page goes away; hold the page during a turn.
  useEffect(() => {
    const guard = ctx.viewActivity?.registerExitGuard(async () => {
      const busy = [...sessions.current.values()].some((s) => s.busy);
      return busy ? { safe: false, reason: "pending-write" as const } : { safe: true };
    });
    const live = sessions.current;
    return () => {
      guard?.();
      for (const session of live.values()) void session.stop();
      live.clear();
    };
  }, [ctx]);

  const agentName = (id: string) => agents?.find((a) => a.id === id)?.name ?? id;
  const model: SidebarModel = useMemo(() => ({
    body: [
      {
        type: "section", id: "agents", label: "Agents", count: agents?.length ?? 0,
        emptyText: "Turn on an agent in Settings > AI tools.",
        content: { type: "list", id: "agents-list", items: (agents ?? []).map((a) => ({ id: a.id, label: a.name, description: a.version ?? undefined, icon: "Bot", agentIcon: a.icon })) },
      },
      {
        type: "section", id: "chats", label: "Chats", count: chats.length,
        actions: [{ type: "button", id: "new-chat", icon: "Plus", label: "New chat" }],
        emptyText: "No chats yet.",
        content: {
          type: "list", id: "chats-list", selected: selected ? [selected] : [],
          items: chats.map((c) => ({ id: c.id, label: c.title || states[c.id]?.transcript.title || "New chat", description: agentName(c.agentId), icon: "MessageSquare", agentIcon: agents?.find((a) => a.id === c.agentId)?.icon })),
        },
      },
    ],
  }), [agents, chats, selected, states]);

  const onAction = useCallback((action: SidebarAction) => {
    if (action.type === "sectionAction" && action.id === "new-chat") setChoosing(true);
    if (action.type === "select" && action.blockId === "chats-list") {
      const chat = chats.find((c) => c.id === action.id);
      if (chat) open(chat);
    }
    if (action.type === "select" && action.blockId === "agents-list") void startNew(action.id);
  }, [chats, open, startNew]);
  const { hostSidebar } = useSidebarHost({ ctx, model, onAction });

  const current = selected ? states[selected] : undefined;
  const session = selected ? sessions.current.get(selected) : undefined;

  return (
    <div className="comp-agent-chat-app flex h-full min-h-0">
      {!hostSidebar && (
        <aside className="comp-agent-chat-app__aside w-60 shrink-0 overflow-auto border-r border-border/40 p-2">
          <Button size="sm" className="comp-agent-chat-app__new w-full" onClick={() => setChoosing(true)}>New chat</Button>
          {chats.map((c) => (
            <button key={c.id} type="button" className="comp-agent-chat-app__chat block w-full truncate rounded px-2 py-1 text-left hover:bg-foreground/5"
              data-rp-id={c.id} data-rp-type="agent-chat.chat" data-rp-label={c.title || agentName(c.agentId)} onClick={() => open(c)}>
              {c.title || states[c.id]?.transcript.title || "New chat"} · {agentName(c.agentId)}
            </button>
          ))}
        </aside>
      )}
      <main className="comp-agent-chat-app__main flex min-w-0 flex-1 flex-col">
        {error && <p className="comp-agent-chat-app__error px-4 py-2 text-destructive" role="alert">{error}</p>}
        {choosing && (
          <AgentPicker agents={agents ?? []} onPick={(id) => void startNew(id)} onCancel={() => setChoosing(false)} />
        )}
        {!choosing && session && current ? (
          <ChatView session={session} state={current} onClose={() => { void closeChat(session.key); setSelected(null); }} />
        ) : (
          !choosing && (
            <div className="comp-agent-chat-app__empty m-auto max-w-md p-6 text-center text-muted-foreground">
              {agents && agents.length === 0
                ? "No agent is turned on. Turn one on in Settings > AI tools under Chat in RightPlace."
                : "Start a new chat and pick an agent."}
            </div>
          )
        )}
      </main>
    </div>
  );
}

function AgentPicker({ agents, onPick, onCancel }: { agents: AgentInfo[]; onPick: (id: string) => void; onCancel: () => void }) {
  return (
    <div className="comp-agent-chat-picker m-auto w-full max-w-md space-y-2 p-6" role="dialog" aria-label="Choose an agent">
      <p className="comp-agent-chat-picker__title font-medium">Which agent should this chat use?</p>
      {agents.length === 0 && <p className="comp-agent-chat-picker__empty text-muted-foreground">Turn an agent on in Settings &gt; AI tools first.</p>}
      {agents.map((agent) => (
        <Button key={agent.id} variant="outline" className="comp-agent-chat-picker__agent w-full justify-between" onClick={() => onPick(agent.id)}
          data-rp-id={agent.id} data-rp-type="agent-chat.agent" data-rp-label={agent.name}>
          <span>{agent.name}</span>
          {agent.version && <span className="text-muted-foreground">{agent.version}</span>}
        </Button>
      ))}
      <Button variant="ghost" className="comp-agent-chat-picker__cancel w-full" onClick={onCancel}>Cancel</Button>
    </div>
  );
}

interface ConfigSelect { id: string; name: string; category?: string; type?: string; currentValue?: string; options?: { value: string; name: string }[] }

function ChatView({ session, state, onClose }: { session: AgentSession; state: SessionState; onClose: () => void }) {
  const [draft, setDraft] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [state.transcript.items.length, state.permissions.length]);
  const send = () => {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    void session.prompt(text);
  };
  const selects = ((state.transcript.configOptions ?? []) as ConfigSelect[]).filter((o) => Array.isArray(o.options));
  const turn = state.phase === "turn";
  return (
    <div className="comp-agent-chat-view flex min-h-0 flex-1 flex-col">
      <div className="comp-agent-chat-view__bar flex items-center gap-2 border-b border-border/40 px-3" style={{ height: "var(--toolbar-height)" }}>
        <span className="comp-agent-chat-view__agent font-medium">{session.agent.name}</span>
        <span className="comp-agent-chat-view__phase text-muted-foreground">{phaseText(state.phase)}</span>
        <div className="ml-auto flex items-center gap-2">
          {state.modes.length > 0 && (
            <Select value={state.transcript.currentModeId ?? undefined} onValueChange={(v) => void session.setMode(v)}>
              <SelectTrigger className="comp-agent-chat-view__mode h-7 w-40" aria-label="Mode"><SelectValue placeholder="Mode" /></SelectTrigger>
              <SelectContent>{state.modes.map((m) => <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>)}</SelectContent>
            </Select>
          )}
          {selects.map((option) => (
            <Select key={option.id} value={option.currentValue} onValueChange={(v) => void session.setOption(option.id, v)}>
              <SelectTrigger className="comp-agent-chat-view__option h-7 w-48" aria-label={option.name}><SelectValue placeholder={option.name} /></SelectTrigger>
              <SelectContent>{option.options!.map((o) => <SelectItem key={o.value} value={o.value}>{o.name}</SelectItem>)}</SelectContent>
            </Select>
          ))}
          <Button variant="ghost" size="sm" className="comp-agent-chat-view__close h-7" onClick={onClose}>Close</Button>
        </div>
      </div>
      <div className="comp-agent-chat-view__items min-h-0 flex-1 space-y-3 overflow-auto p-4">
        {state.transcript.items.map((item) => <Item key={item.id} item={item} />)}
        {state.permissions.map((ask) => (
          <div key={ask.id} className="comp-agent-chat-view__permission rounded border border-border p-3" role="group" aria-label="Permission request">
            <p className="comp-agent-chat-view__permission-title mb-2 font-medium">{ask.title}</p>
            <div className="flex flex-wrap gap-2">
              {ask.options.map((option) => (
                <Button key={option.optionId} size="sm" variant={option.kind.startsWith("allow") ? "default" : "outline"}
                  className="comp-agent-chat-view__permission-option" onClick={() => session.answerPermission(ask.id, option.optionId)}>
                  {option.name}
                </Button>
              ))}
            </div>
          </div>
        ))}
        {state.authMethods.length > 0 && state.phase === "auth" && (
          <div className="comp-agent-chat-view__auth flex flex-wrap gap-2">
            {state.authMethods.filter((m) => m.type !== "terminal").map((m) => (
              <Button key={m.id} size="sm" variant="outline" onClick={() => void session.authenticate(m.id)}>{m.name}</Button>
            ))}
          </div>
        )}
        <div ref={endRef} />
      </div>
      <div className="comp-agent-chat-view__composer flex items-end gap-2 border-t border-border/40 p-3">
        <Textarea className="comp-agent-chat-view__input min-h-[2.5rem] flex-1" value={draft} placeholder={`Message ${session.agent.name}`}
          disabled={state.phase === "starting" || state.phase === "ended" || state.phase === "failed"}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
        {turn ? (
          <Button className="comp-agent-chat-view__stop" variant="outline" onClick={() => void session.cancel()}>Stop</Button>
        ) : (
          <Button className="comp-agent-chat-view__send" onClick={send} disabled={!draft.trim() || state.phase !== "ready"}>Send</Button>
        )}
      </div>
    </div>
  );
}

function phaseText(phase: SessionState["phase"]): string {
  return { starting: "Starting…", ready: "", turn: "Working…", auth: "Sign-in needed", ended: "Stopped", failed: "Could not start" }[phase];
}

function Item({ item }: { item: ChatItem }) {
  switch (item.kind) {
    case "user":
      return <div className="comp-agent-chat-item comp-agent-chat-item--user ml-auto max-w-[80%] whitespace-pre-wrap rounded bg-foreground/5 px-3 py-2">{item.text}</div>;
    case "agent":
      return <div className="comp-agent-chat-item comp-agent-chat-item--agent whitespace-pre-wrap">{item.text}</div>;
    case "thought":
      return <details className="comp-agent-chat-item comp-agent-chat-item--thought text-muted-foreground"><summary>Thinking</summary><div className="whitespace-pre-wrap">{item.text}</div></details>;
    case "tool":
      return (
        <div className="comp-agent-chat-item comp-agent-chat-item--tool rounded border border-border/60 px-3 py-2" data-rp-id={item.toolCallId} data-rp-type="agent-chat.tool-call" data-rp-label={item.title}>
          <div className="flex items-center justify-between gap-2"><span className="font-medium">{item.title}</span><span className="text-muted-foreground">{item.status}</span></div>
          {item.locations.length > 0 && <div className="text-muted-foreground">{item.locations.join(", ")}</div>}
          {item.text && <div className="mt-1 whitespace-pre-wrap text-muted-foreground">{item.text}</div>}
          {item.diffs.map((diff) => (
            <div key={diff.path} className="comp-agent-chat-item__diff mt-2">
              <div className="text-muted-foreground">{diff.path}</div>
              {diff.oldText && <div className="comp-agent-chat-item__old overflow-auto whitespace-pre-wrap bg-red-500/10 p-2">{diff.oldText}</div>}
              <div className="comp-agent-chat-item__new overflow-auto whitespace-pre-wrap bg-green-500/10 p-2">{diff.newText}</div>
            </div>
          ))}
        </div>
      );
    case "plan":
      return (
        <ol className="comp-agent-chat-item comp-agent-chat-item--plan list-decimal pl-6">
          {item.entries.map((entry, i) => <li key={i} className={entry.status === "completed" ? "line-through opacity-70" : ""}>{entry.content}</li>)}
        </ol>
      );
    case "notice":
      return <div className={`comp-agent-chat-item comp-agent-chat-item--notice ${item.tone === "error" ? "text-destructive" : "text-muted-foreground"}`} role={item.tone === "error" ? "alert" : "status"}>{item.text}</div>;
  }
}
