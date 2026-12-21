import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUp, Check, ChevronDown, Folder, Settings2, Square } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@rightplace/ui";
import type { AgentInfo, AgentSession, SessionState } from "./acp/session.js";
import { ProviderMark } from "./providerMarks.js";
import { Spinner } from "./Spinner.js";
import { FolderPicker } from "./FolderPicker.js";
import { ModelPicker, selectOptions, splitModelName } from "./ModelPicker.js";

interface Choice { value: string; name: string }

export interface ComposerProps {
  agents: AgentInfo[];
  agentId: string | null;
  /** Set only while the chat has no message yet: the provider can still change. */
  onPickProvider?: (agentId: string) => void;
  state?: SessionState;
  session?: AgentSession;
  text: string;
  onText: (text: string) => void;
  /** Called on the first keystroke of a new chat, to start its provider early. */
  onTyping?: () => void;
  onSend: (text: string) => void;
  autoFocus?: boolean;
  /** Focuses the input again whenever it changes (a new chat). */
  focusKey?: number;
  /** A new chat's folder, relative to the project folder ("" is the project folder). */
  folder?: string;
  /** Set only while the chat has no message yet: the folder can still change. */
  onPickFolder?: (folder: string) => void;
  listFolders?: (path: string) => Promise<string[]>;
  /** Name shown for the project folder itself. */
  rootName?: string;
}

/**
 * The message box (look: mockups/chat-composer.html). The provider, its mode
 * and its model are chips in the box. While the provider starts, its steps
 * show at the top of the box and typing stays open; a turn turns send into stop.
 */
export function Composer({ agents, agentId, onPickProvider, state, session, text, onText, onTyping, onSend, autoFocus, focusKey, folder = "", onPickFolder, listFolders, rootName = "Project folder" }: ComposerProps) {
  const [choosingFolder, setChoosingFolder] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const agent = agents.find((a) => a.id === agentId) ?? session?.agent;
  const phase = state?.phase;
  const turn = phase === "turn";
  const canSend = text.trim().length > 0 && (phase === undefined || phase === "ready" || phase === "starting");

  useEffect(() => { if (autoFocus) inputRef.current?.focus(); }, [autoFocus, agentId, focusKey]);
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);

  const send = () => {
    const value = text.trim();
    if (!value || !canSend) return;
    onSend(value);
  };

  const [picking, setPicking] = useState(false);
  const selects = selectOptions(state);
  const modelOption = selects.find((o) => o.category === "model");
  const modeOption = selects.find((o) => o.category === "mode");
  const sideOption = selects.find((o) => o !== modelOption && o !== modeOption);
  const sideValue = sideOption?.options?.find((o) => o.value === sideOption.currentValue)?.name;

  // Mode: the session's modes (session/set_mode), else a `mode` config option.
  const modes: Choice[] = state?.modes.length ? state.modes.map((m) => ({ value: m.id, name: m.name })) : modeOption?.options ?? [];
  const currentMode = state?.modes.length ? state.transcript.currentModeId : modeOption?.currentValue;
  const setMode = (value: string) => {
    if (!session) return;
    if (state?.modes.length) void session.setMode(value).catch(() => {});
    else if (modeOption) void session.setOption(modeOption.id, value).catch(() => {});
  };
  const modelFull = modelOption?.options?.find((o) => o.value === modelOption.currentValue)?.name;
  const modelShort = modelFull ? splitModelName(modelFull).short : undefined;

  return (
    <div className="comp-agent-chat-composer">
      <div className="comp-agent-chat-composer__box rounded-2xl border border-border bg-card px-3 pt-3 pb-2 shadow-sm">
        {phase === "starting" && agent && (
          <div className="comp-agent-chat-composer__start mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/60 px-1 pb-2" role="status">
            <Spinner size={14} className="comp-agent-chat-composer__spinner opacity-70" />
            <StartStep done={state?.startStep === "session"} now={state?.startStep === "process"}>Starting {agent.name}</StartStep>
            <span className="opacity-70">·</span>
            <StartStep done={false} now={state?.startStep === "session"}>Opening the conversation</StartStep>
            <span className="comp-agent-chat-composer__start-time ml-auto whitespace-nowrap opacity-70"><Elapsed since={state!.since} /></span>
          </div>
        )}
        <textarea
          ref={inputRef}
          className="comp-agent-chat-composer__input block max-h-60 min-h-12 w-full resize-none bg-transparent px-1 py-0.5 outline-none placeholder:text-foreground/70"
          rows={2}
          value={text}
          placeholder={agent ? `Ask ${agent.name} anything. / for commands` : "Ask anything. / for commands"}
          autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
          onChange={(e) => { onText(e.target.value); if (e.target.value) onTyping?.(); }}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
        />
        <div className="comp-agent-chat-composer__row mt-1.5 flex items-center gap-1">
          {modes.length > 0 && (
            <ChipMenu
              className="comp-agent-chat-composer__mode" label="Mode"
              trigger={<><Settings2 size={15} className="opacity-70" /><span>{modes.find((m) => m.value === currentMode)?.name ?? "Mode"}</span></>}
              choices={modes} current={currentMode ?? undefined} onPick={setMode}
            />
          )}
          <div className="flex-1" />
          <button type="button"
            className="comp-agent-chat-composer__provider flex h-8 min-w-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 hover:bg-foreground/5"
            aria-label="Provider and model" title={modelFull ? `${agent?.name ?? ""} · ${modelFull}` : agent?.name}
            onClick={() => { onTyping?.(); setPicking(true); }}>
            <ProviderMark icon={agent?.icon} size={16} />
            <span className="max-w-56 truncate">{modelShort ?? agent?.name ?? "Choose a provider"}</span>
            {sideValue && <span className="comp-agent-chat-composer__provider-sub hidden opacity-70 sm:inline">{sideValue}</span>}
            <ChevronDown size={14} className="shrink-0 opacity-70" />
          </button>
          {turn ? (
            <button type="button" className="comp-agent-chat-composer__stop ml-1 flex size-8 items-center justify-center rounded-full bg-destructive text-destructive-foreground"
              aria-label="Stop" title="Stop" onClick={() => void session?.cancel()}>
              <Square size={11} fill="currentColor" />
            </button>
          ) : (
            <button type="button"
              className={`comp-agent-chat-composer__send ml-1 flex size-8 items-center justify-center rounded-full ${canSend ? "bg-primary text-primary-foreground" : "bg-foreground/10"}`}
              aria-label="Send" title={phase === "starting" ? "Send when ready" : "Send"} disabled={!canSend} onClick={send}>
              <ArrowUp size={16} strokeWidth={2.4} />
            </button>
          )}
        </div>
      </div>
      <div className="comp-agent-chat-composer__foot flex flex-wrap items-center gap-x-3 gap-y-1 px-2 pt-2 opacity-70">
        {onPickFolder && listFolders ? (
          <button type="button" className="comp-agent-chat-composer__folder comp-agent-chat-composer__folder--pick -mx-1 flex h-6 items-center gap-1.5 whitespace-nowrap rounded-md px-1 hover:bg-foreground/5"
            title={`Folder the provider runs in: ${folder || rootName}`} onClick={() => setChoosingFolder(true)}>
            <Folder size={14} />{folder ? folderName(folder) : rootName}<ChevronDown size={13} />
          </button>
        ) : state?.cwd ? (
          <span className="comp-agent-chat-composer__folder flex items-center gap-1.5 whitespace-nowrap" title={`${state.cwd} (a chat keeps the folder it started in)`}>
            <Folder size={14} />{folderName(state.cwd)}
          </span>
        ) : null}
        <span className="comp-agent-chat-composer__status ml-auto flex items-center gap-1.5 whitespace-nowrap">{statusText(state)}</span>
      </div>
      {onPickFolder && listFolders && (
        <FolderPicker open={choosingFolder} onClose={() => { setChoosingFolder(false); inputRef.current?.focus(); }}
          value={folder} onPick={onPickFolder} listFolders={listFolders} rootName={rootName} />
      )}
      <ModelPicker open={picking} onClose={() => { setPicking(false); inputRef.current?.focus(); }}
        agents={agents} agentId={agentId} onPickProvider={onPickProvider} state={state} session={session} />
    </div>
  );
}

/** Seconds since `since`, counting while shown. */
export function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <>{Math.max(0, Math.round((now - since) / 1000))} s</>;
}

function StartStep({ done, now, children }: { done: boolean; now: boolean; children: ReactNode }) {
  return (
    <span className={`comp-agent-chat-composer__step flex items-center gap-1 ${now ? "font-medium" : "opacity-70"}`}>
      {done && <Check size={14} />}{children}
    </span>
  );
}

function ChipMenu({ className, label, trigger, choices, current, onPick }: {
  className: string; label: string; trigger: ReactNode; choices: Choice[]; current?: string; onPick: (value: string) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className={`${className} flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 hover:bg-foreground/5 data-[state=open]:bg-foreground/5`} aria-label={label}>
          {trigger}<ChevronDown size={14} className="opacity-70" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className={`${className}-menu min-w-44`}>
        {choices.map((c) => (
          <DropdownMenuItem key={c.value} onSelect={() => onPick(c.value)}>
            <span>{c.name}</span>{c.value === current && <Check className="ml-auto" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function statusText(state: SessionState | undefined): string {
  if (!state) return "New chat";
  return { starting: "Starting", ready: "Ready", turn: "Working", auth: "Sign-in needed", ended: "Stopped", failed: "Could not start" }[state.phase];
}
