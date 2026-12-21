import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUp, Check, ChevronDown, Folder, Settings2, Square } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@rightplace/ui";
import type { AgentInfo, AgentSession, SessionState } from "./acp/session.js";
import { ProviderMark } from "./providerMarks.js";

/** An ACP session config option of the `select` kind (session/new `configOptions`). */
interface ConfigSelect { id: string; name: string; category?: string | null; currentValue?: string; options?: { value: string; name: string }[] }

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
}

/**
 * The message box (look: mockups/chat-composer.html). The provider, its mode
 * and its model are chips in the box. While the provider starts, its steps
 * show at the top of the box and typing stays open; a turn turns send into stop.
 */
export function Composer({ agents, agentId, onPickProvider, state, session, text, onText, onTyping, onSend, autoFocus }: ComposerProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const agent = agents.find((a) => a.id === agentId) ?? session?.agent;
  const phase = state?.phase;
  const turn = phase === "turn";
  const canSend = text.trim().length > 0 && (phase === undefined || phase === "ready" || phase === "starting");

  useEffect(() => { if (autoFocus) inputRef.current?.focus(); }, [autoFocus, agentId]);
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

  const selects = ((state?.transcript.configOptions ?? []) as ConfigSelect[]).filter((o) => Array.isArray(o.options) && o.options.length > 0);
  const modelOption = selects.find((o) => o.category === "model");
  const modeOption = selects.find((o) => o.category === "mode");
  const otherOptions = selects.filter((o) => o !== modelOption && o !== modeOption);

  // Mode: the session's modes (session/set_mode), else a `mode` config option.
  const modes: Choice[] = state?.modes.length ? state.modes.map((m) => ({ value: m.id, name: m.name })) : modeOption?.options ?? [];
  const currentMode = state?.modes.length ? state.transcript.currentModeId : modeOption?.currentValue;
  const setMode = (value: string) => {
    if (!session) return;
    if (state?.modes.length) void session.setMode(value).catch(() => {});
    else if (modeOption) void session.setOption(modeOption.id, value).catch(() => {});
  };
  const modelName = modelOption?.options?.find((o) => o.value === modelOption.currentValue)?.name;

  return (
    <div className="comp-agent-chat-composer">
      <div className="comp-agent-chat-composer__box rounded-2xl border border-border bg-card px-3 pt-3 pb-2 shadow-sm">
        {phase === "starting" && agent && (
          <div className="comp-agent-chat-composer__start mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/60 px-1 pb-2" role="status">
            <span className="comp-agent-chat-composer__spinner size-3.5 shrink-0 animate-spin rounded-full border-2 border-foreground border-r-transparent opacity-70" />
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
          {otherOptions.map((option) => (
            <ChipMenu
              key={option.id} className="comp-agent-chat-composer__option" label={option.name}
              trigger={<span>{option.options!.find((o) => o.value === option.currentValue)?.name ?? option.name}</span>}
              choices={option.options!} current={option.currentValue}
              onPick={(value) => { if (session) void session.setOption(option.id, value).catch(() => {}); }}
            />
          ))}
          <div className="flex-1" />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="comp-agent-chat-composer__provider flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 hover:bg-foreground/5 data-[state=open]:bg-foreground/5" aria-label="Provider and model">
                <ProviderMark icon={agent?.icon} size={16} />
                <span>{modelName ?? agent?.name ?? "Choose a provider"}</span>
                {modelName && agent && <span className="comp-agent-chat-composer__provider-name hidden opacity-70 sm:inline">{agent.name}</span>}
                <ChevronDown size={14} className="opacity-70" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="end" className="comp-agent-chat-composer__menu min-w-60">
              <DropdownMenuLabel className="opacity-70">Provider</DropdownMenuLabel>
              {agents.map((a) => (
                <DropdownMenuItem
                  key={a.id} className="comp-agent-chat-composer__menu-provider"
                  disabled={!onPickProvider && a.id !== agent?.id}
                  onSelect={() => { if (onPickProvider && a.id !== agent?.id) onPickProvider(a.id); }}
                  data-rp-id={a.id} data-rp-type="agent-chat.provider" data-rp-label={a.name}
                >
                  <ProviderMark icon={a.icon} size={16} />
                  <span className="flex flex-col leading-tight">
                    <span>{a.name}</span>
                    {a.version && <span className="opacity-70">{a.version}</span>}
                  </span>
                  {a.id === agent?.id && <Check className="ml-auto" />}
                </DropdownMenuItem>
              ))}
              {!onPickProvider && (
                <div className="comp-agent-chat-composer__menu-note px-2 py-1 opacity-70">A chat keeps its provider. Start a new chat for another one.</div>
              )}
              {modelOption && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="opacity-70">{modelOption.name || "Model"}</DropdownMenuLabel>
                  {modelOption.options!.map((o) => (
                    <DropdownMenuItem key={o.value} className="comp-agent-chat-composer__menu-model"
                      onSelect={() => { if (session) void session.setOption(modelOption.id, o.value).catch(() => {}); }}>
                      <span>{o.name}</span>
                      {o.value === modelOption.currentValue && <Check className="ml-auto" />}
                    </DropdownMenuItem>
                  ))}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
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
        {state?.cwd && (
          <span className="comp-agent-chat-composer__folder flex items-center gap-1.5 whitespace-nowrap" title={state.cwd}>
            <Folder size={14} />{folderName(state.cwd)}
          </span>
        )}
        <span className="comp-agent-chat-composer__status ml-auto flex items-center gap-1.5 whitespace-nowrap">{statusText(state)}</span>
      </div>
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
        <DropdownMenuLabel className="opacity-70">{label}</DropdownMenuLabel>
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
