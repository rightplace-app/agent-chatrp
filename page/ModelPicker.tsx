import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Check, Search } from "lucide-react";
import { Button, Modal } from "@rightplace/ui";
import type { AgentInfo, SessionState } from "./acp/session.js";
import type { ConfigSelect, OptionPick } from "./acp/modelCache.js";
import { ProviderMark } from "./providerMarks.js";
import { Spinner } from "./Spinner.js";

/** "OpenCode API / DeepSeek V4.1" → group "OpenCode API", name "DeepSeek V4.1". */
export function splitModelName(name: string): { group: string | null; short: string } {
  const at = name.lastIndexOf(" / ");
  return at < 0 ? { group: null, short: name } : { group: name.slice(0, at), short: name.slice(at + 3) };
}

export interface ModelPickerProps {
  /** The provider starts only when the first message is sent (a chat that gets a new worktree). */
  startsOnSend?: boolean;
  open: boolean;
  onClose: () => void;
  agents: AgentInfo[];
  agentId: string | null;
  /** Set only while the chat has no message yet: the provider can still change. */
  onPickProvider?: (agentId: string) => void;
  /** Opens Settings > Providers; false when this RightPlace cannot, and then the way there is said in words. */
  onSetUp?: () => Promise<boolean>;
  /** Settings is open: the dialog goes away without taking the focus back. */
  onSettingsOpen?: () => void;
  state?: SessionState;
  /** The options to show: the provider's own, or the ones it listed last while it starts. */
  selects: ConfigSelect[];
  onPick: (pick: OptionPick) => void;
}

/**
 * Picks the provider and its model in one dialog: providers on the left, the
 * provider's models (searchable, grouped by their source) in the middle, and
 * its other session options (such as reasoning) on the right. While the
 * provider starts, the models are the ones it listed last (modelCache.ts).
 */
export function ModelPicker({ open, onClose, agents, agentId, onPickProvider, onSetUp, onSettingsOpen, state, selects, onPick, startsOnSend }: ModelPickerProps) {
  const [inWords, setInWords] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const agent = agents.find((a) => a.id === agentId);
  const modelOption = selects.find((o) => o.category === "model");
  const sideOptions = selects.filter((o) => o !== modelOption && o.category !== "mode");

  useEffect(() => { if (open) { setQuery(""); setActive(0); setInWords(false); } }, [open]);

  const models = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (modelOption?.options ?? [])
      .filter((o) => !q || o.name.toLowerCase().includes(q) || o.value.toLowerCase().includes(q))
      .map((o) => ({ ...o, ...splitModelName(o.name) }));
  }, [modelOption, query]);
  useEffect(() => { setActive((i) => Math.min(i, Math.max(0, models.length - 1))); }, [models.length]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const pickModel = (value: string) => {
    if (modelOption && value !== modelOption.currentValue) pick(modelOption, value);
    onClose();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(i + 1, models.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    else if (e.key === "Enter" && models[active]) { e.preventDefault(); pickModel(models[active].value); }
  };

  const pick = (option: ConfigSelect, value: string) => onPick({ option, value, label: option.options?.find((o) => o.value === value)?.name ?? value });

  const phase = state?.phase;
  let empty: string | null = null;
  if (modelOption) empty = models.length === 0 ? "No model matches." : null;
  else if (!state && startsOnSend && agent) empty = `${agent.name} starts with your first message, in the new worktree. Choose its model after that.`;
  else if (!state) empty = agent ? `Starting ${agent.name}. Its models show in a moment.` : "Choose a provider.";
  else if (phase === "starting") empty = `Starting ${agent?.name ?? "the provider"}. Its models show in a moment.`;
  else if (phase === "failed") empty = `${agent?.name ?? "The provider"} could not start.${state?.error ? ` ${state.error}` : ""}`;
  else if (phase === "auth") empty = `Sign in to ${agent?.name ?? "the provider"} to see its models.`;
  else empty = `${agent?.name ?? "This provider"} offers no model choice.`;

  let lastGroup: string | null = null;

  return (
    <Modal open={open} onClose={onClose} aria-label="Choose a provider and model" maxWidth={820} height={520}
      className="comp-agent-chat-picker flex overflow-hidden max-sm:flex-col">
      <nav className="comp-agent-chat-picker__providers w-52 shrink-0 overflow-y-auto border-r border-border p-2 max-sm:max-h-36 max-sm:w-full max-sm:border-r-0 max-sm:border-b" aria-label="Providers">
          <div className="px-2 pt-1 pb-1.5 opacity-70">Providers</div>
          {agents.map((a) => {
            const current = a.id === agent?.id;
            const locked = !onPickProvider && !current;
            return (
              <button key={a.id} type="button" disabled={locked}
                className={`comp-agent-chat-picker__provider flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left ${current ? "bg-foreground/10" : "hover:bg-foreground/5"} ${locked ? "cursor-default opacity-70" : ""}`}
                onClick={() => { if (!current) onPickProvider?.(a.id); }}
                data-rp-id={a.id} data-rp-type="agent-chat.provider" data-rp-label={a.name}>
                <ProviderMark icon={a.icon} size={18} />
                <span className="flex min-w-0 flex-col leading-tight">
                  <span className="truncate">{a.name}</span>
                  {a.version && <span className="truncate opacity-70">{a.version}</span>}
                </span>
              </button>
            );
          })}
          {!onPickProvider && (
            <p className="comp-agent-chat-picker__locked px-2 pt-2 opacity-70">A chat keeps its provider. Start a new chat for another one.</p>
          )}
        </nav>
      <div className="comp-agent-chat-picker__main flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="comp-agent-chat-picker__search flex shrink-0 items-center gap-2 border-b border-border px-4" style={{ height: 48 }}>
          <Search size={16} className="opacity-70" />
          <input
            className="comp-agent-chat-picker__input min-w-0 flex-1 bg-transparent outline-none placeholder:text-foreground/70"
            placeholder={agent ? `Search ${agent.name} models` : "Search models"}
            value={query} onChange={(e) => { setQuery(e.target.value); setActive(0); }} onKeyDown={onKeyDown}
            autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} autoFocus
          />
        </div>
        <div className="comp-agent-chat-picker__body flex min-h-0 flex-1 max-sm:flex-col">
        <div ref={listRef} className="comp-agent-chat-picker__models min-w-0 flex-1 overflow-y-auto p-2" role="listbox" aria-label="Models">
          {phase === "auth" && modelOption && (
            <p className="comp-agent-chat-picker__sign-in px-2 py-2 wrap-anywhere" role="status">
              {agent?.name ?? "The provider"} needs you to sign in. These are the models it listed last.
            </p>
          )}
          {empty ? (
            <p className="comp-agent-chat-picker__empty flex items-center gap-2 px-2 py-3 opacity-70">
              {phase === "starting" && !modelOption && <Spinner size={14} className="comp-agent-chat-picker__spinner" />}
              {empty}
            </p>
          ) : models.map((m, i) => {
            const header = m.group !== lastGroup ? m.group : null;
            lastGroup = m.group;
            const current = m.value === modelOption?.currentValue;
            return (
              <div key={m.value}>
                {header && <div className="comp-agent-chat-picker__group px-2 pt-3 pb-1 opacity-70">{header}</div>}
                <button type="button" role="option" aria-selected={current} data-index={i}
                  className={`comp-agent-chat-picker__model flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left ${i === active ? "bg-foreground/10" : "hover:bg-foreground/5"}`}
                  onMouseMove={() => setActive(i)} onClick={() => pickModel(m.value)}>
                  <span className="truncate">{m.short}</span>
                  {current && <Check size={15} className="ml-auto shrink-0" />}
                </button>
              </div>
            );
          })}
        </div>
        {sideOptions.length > 0 && (
          <div className="comp-agent-chat-picker__options w-48 shrink-0 overflow-y-auto border-l border-border p-2 max-sm:max-h-36 max-sm:w-full max-sm:border-t max-sm:border-l-0">
            {sideOptions.map((option) => (
              <div key={option.id} className="comp-agent-chat-picker__option mb-3">
                <div className="px-2 pt-1 pb-1.5 opacity-70">{option.name}</div>
                {option.options!.map((o) => (
                  <button key={o.value} type="button"
                    className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left ${o.value === option.currentValue ? "bg-foreground/10" : "hover:bg-foreground/5"}`}
                    onClick={() => pick(option, o.value)}>
                    <span className="truncate">{o.name}</span>
                    {o.value === option.currentValue && <Check size={15} className="ml-auto shrink-0" />}
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="comp-agent-chat-picker__foot flex shrink-0 items-center gap-3 border-t border-border px-4" style={{ height: 40 }}>
        <span className="min-w-0 truncate opacity-70 max-sm:hidden">↑↓ to move · Enter to choose · Esc to close</span>
        {inWords ? <span className="ml-auto min-w-0 truncate" role="status">Open Settings, then choose Providers.</span>
          : onSetUp && <Button variant="outline" size="lg" className="comp-agent-chat-picker__setup ml-auto min-w-0 shrink" onClick={() => void onSetUp().then((opened) => (opened ? onSettingsOpen?.() : setInWords(true)))}><span className="truncate">Set up providers</span></Button>}
      </div>
      </div>
    </Modal>
  );
}
