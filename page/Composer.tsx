import { useCallback, useEffect, useMemo, useRef, useState, type ForwardRefExoticComponent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefAttributes } from "react";
import { ArrowUp, Check, ChevronDown, File, Folder, GitBranch, Link2, Paperclip, Settings2, Square, X } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@rightplace/ui";
import * as markdownEditor from "@rightplace/markdown-editor";
import type { MarkdownInputProps, MarkdownInputRef } from "@rightplace/markdown-editor";
import type { AgentInfo, AgentSession, SessionState } from "./acp/session.js";
import { ProviderMark } from "./providerMarks.js";
import { Spinner } from "./Spinner.js";
import { FolderPicker } from "./FolderPicker.js";
import { ImageModal, type ShownImage } from "./ImageModal.js";
import { folderName, type FolderMemory } from "./folders.js";
import { ModelPicker, splitModelName } from "./ModelPicker.js";
import { useMentionHighlight, type MentionedAgent } from "./AgentMentions.js";
import { mentionsInText, mentionToken, type Mention } from "./acp/prompt.js";
import { AgentFace } from "./AgentCallCards.js";
import { ContextGauge } from "./ContextGauge.js";
import { useLocalUse } from "./localUse.js";
import { selectOptions, shownSelects, type ConfigSelect, type OptionPick } from "./acp/modelCache.js";
import type { AgentDrop } from "./agentDrop.js";
import type { NativeDrops } from "./nativeDrop.js";
import { gitText, type GitState } from "./git.js";
import { shrinkImage } from "./shrinkImage.js";
import { kindOf, MAX_ATTACHMENTS, messageProblem, mimeOf, refusal, sizeProblem, type PendingAttachment } from "./acp/attachments.js";
import { addChip, withContext, type ContextChip, type ContextDropTarget } from "./acp/contextChips.js";
import { agentList, commandList, commandPrompt, entryList, triggerAt, type AgentItem, type CommandItem, type EntryItem, type EntryList, type OwnCommandId } from "./commands.js";

interface Choice { value: string; name: string }

type MarkdownInputComponent = ForwardRefExoticComponent<MarkdownInputProps & RefAttributes<MarkdownInputRef>>;
/** The Markdown message box, when the installed Core UI serves it; otherwise the plain textarea below. */
export const MarkdownInputBox: MarkdownInputComponent | null = Reflect.get(markdownEditor, "MARKDOWN_INPUT")
  ? (Reflect.get(markdownEditor, "MarkdownInput") as MarkdownInputComponent | undefined) ?? null
  : null;

const NO_AGENTS: readonly MentionedAgent[] = [];
const LOCAL_USE = "What this model takes of this computer now: the share of the whole processor, and memory. Work of the graphics chip is not counted.";

export interface ComposerProps {
  agents: AgentInfo[];
  agentId: string | null;
  /** Set only while the chat has no message yet: the provider can still change. */
  onPickProvider?: (agentId: string) => void;
  /** Opens Settings > Providers; false when this RightPlace cannot. */
  onSetUpProviders?: () => Promise<boolean>;
  state?: SessionState;
  session?: AgentSession;
  /** The options the provider listed last; they show until it has answered. */
  cachedOptions?: ConfigSelect[];
  /** A new chat's choices, made before or while its provider starts. */
  picks?: readonly OptionPick[];
  /** Takes a choice for a new chat; else it goes to the session. */
  onPick?: (pick: OptionPick) => void;
  text: string;
  onText: (text: string) => void;
  /** Called on the first keystroke of a new chat, to start its provider early. */
  onTyping?: () => void;
  /** Sends the text with the files and folders mentioned in it (paths relative to the chat's folder) and the attached files. */
  /** `typed` is what the person wrote, without the context lines put before it (for a title). */
  onSend: (text: string, mentions: Mention[], attachments: PendingAttachment[], typed?: string) => void;
  /** Set by the composer: attaches files dropped elsewhere on the page (the chat area). */
  /** The repository the chat works in, and how to look at its changes. */
  git?: GitState | null;
  onReview?: () => void;
  /** Set only while the chat has no message yet: chooses where it works (a worktree). */
  place?: ReactNode;
  /** The provider starts only when the first message is sent. */
  startsOnSend?: boolean;
  /** Stops the running turn (default: the session's own cancel). */
  onStop?: () => void;
  /** Why a message cannot wait for the running turn, or null (the queue is full). */
  waitProblem?: string | null;
  attachRef?: { current: ((files: File[]) => void) | null };
  /** Makes the box a drop target for contexts dragged inside RightPlace (absent on older Core UI). */
  dropContext?: ContextDropTarget;
  /** Files dropped from the desktop, when RightPlace's window takes the drop (see nativeDrop.ts). */
  nativeDrops?: NativeDrops;
  /** The folders and files in a folder of the chat's folder (relative path, "" for the chat's folder), for "@". */
  listEntries?: (dir: string) => Promise<EntryList>;
  /** The agents that can be called from here with "@". */
  savedAgents?: { id: string; name: string; role: string | null; color: string | null }[];
  /** Makes the box a drop target for an agent; it is written into the message as "@Name". */
  dropAgent?: AgentDrop;
  /** "/new": a new chat. */
  onNewChat?: () => void;
  /** "/rename": rename the chat (a saved chat only). */
  onRename?: () => void;
  autoFocus?: boolean;
  /** Focuses the input again whenever it changes (a new chat). */
  focusKey?: number;
  /** A new chat's folder, relative to the project folder ("" is the project folder), or an absolute path outside it. */
  folder?: string;
  /** Set only while the chat has no message yet: the folder can still change. */
  onPickFolder?: (folder: string) => void;
  listFolders?: (path: string) => Promise<string[]>;
  /** Asks for a folder outside the project in the system's dialog. */
  pickOutside?: () => Promise<string | null>;
  /** What this computer remembers about folders outside the project. */
  folderMemory?: FolderMemory;
  /** Name shown for the project folder itself. */
  rootName?: string;
  /** The folder at the top of the tree when it is not the project folder itself (`home.ts`). */
  rootFolder?: string;
}

/**
 * The message box (look: mockups/chat-composer.html). The provider, its mode
 * and its model are chips in the box. While the provider starts, its steps
 * show at the top of the box and typing stays open; a turn turns send into stop.
 */
export function Composer({ agents, agentId, onPickProvider, onSetUpProviders, state, session, cachedOptions, picks, onPick, text, onText, onTyping, onSend, onStop, waitProblem, git, onReview, place, startsOnSend, attachRef, dropContext, nativeDrops, listEntries, savedAgents, dropAgent, onNewChat, onRename, autoFocus, focusKey, folder = "", onPickFolder, listFolders, pickOutside, folderMemory, rootName = "Project folder", rootFolder = "" }: ComposerProps) {
  const [choosingFolder, setChoosingFolder] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const mdRef = useRef<MarkdownInputRef>(null);
  const focusInput = () => { if (MarkdownInputBox) mdRef.current?.focus(); else inputRef.current?.focus(); };
  // Files and folders picked with "@"; one is sent while its token is still in the text.
  const picked = useRef(new Map<string, Mention>());
  const [caret, setCaret] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [entries, setEntries] = useState<Record<string, EntryList>>({});
  const [hint, setHint] = useState<{ name: string; hint: string } | null>(null);
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [shownImage, setShownImage] = useState<ShownImage | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [contexts, setContexts] = useState<ContextChip[]>([]);
  const [contextOver, setContextOver] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const markStyleRef = useRef<HTMLStyleElement>(null);
  useMentionHighlight(boxRef, markStyleRef, savedAgents ?? NO_AGENTS);
  useEffect(() => {
    const el = boxRef.current;
    if (!dropContext || !el) return;
    const remove = dropContext(el, {
      onOver: (over) => setContextOver(over),
      onDrop: (item) => { setContextOver(false); setContexts((prev) => addChip(prev, item)); focusInput(); },
    });
    return () => { remove(); setContextOver(false); };
  }, [dropContext]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  /** Reads picked, dropped or pasted files into attachments (base64), within the size and count limits. */
  const addFiles = useCallback((files: File[], alreadyRefused: string[] = []) => {
    if (!files.length) { if (alreadyRefused.length) setAttachError(alreadyRefused.join(" · ")); return; }
    onTyping?.();
    const problems: string[] = [...alreadyRefused];
    const reads = files.map(async (picked) => {
      const problem = sizeProblem(picked.name, picked.size, mimeOf(picked.name, picked.type));
      if (problem) { problems.push(problem); return null; }
      const file = await shrinkImage(picked, mimeOf(picked.name, picked.type));
      const mimeType = mimeOf(file.name, file.type);
      return new Promise<PendingAttachment | null>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => {
          const url = String(reader.result ?? "");
          resolve({ id: `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, name: file.name || "pasted image", mimeType, size: file.size, kind: kindOf(mimeType), data: url.slice(url.indexOf(",") + 1) });
        };
        reader.onerror = () => { problems.push(`${file.name} could not be read`); resolve(null); };
        reader.readAsDataURL(file);
      });
    });
    void Promise.all(reads).then((read) => {
      const added = read.filter((a): a is PendingAttachment => a !== null);
      setAttachments((prev) => {
        const room = Math.max(0, MAX_ATTACHMENTS - prev.length);
        if (added.length > room) problems.push(`At most ${MAX_ATTACHMENTS} attachments`);
        return [...prev, ...added.slice(0, room)];
      });
      setAttachError(problems.length ? problems.join(" · ") : null);
      focusInput();
    });
  }, [onTyping]);
  if (attachRef) attachRef.current = addFiles;
  const addFilesRef = useRef(addFiles);
  addFilesRef.current = addFiles;
  useEffect(() => nativeDrops?.(({ files, problems }) => { setDragging(false); addFilesRef.current(files, problems); }), [nativeDrops]);
  const agent = agents.find((a) => a.id === agentId) ?? session?.agent;
  const phase = state?.phase;
  const turn = phase === "turn";
  const caps = session ? session.promptCapabilities : { image: false, embeddedContext: false, known: false };
  const providerName = (agents.find((a) => a.id === agentId) ?? session?.agent)?.name ?? "This provider";
  const refusals = attachments.map((a) => refusal(a, caps, providerName));
  const refused = refusals.find((r) => r !== null);
  const hasMessage = text.trim().length > 0 || attachments.length > 0 || contexts.length > 0;
  const blocked = refused ? `${refused}. Remove it to send.` : messageProblem(attachments) ?? (turn && hasMessage ? waitProblem : null);
  // During a turn the message waits for its end. An ended or failed provider
  // starts again for the message; after a sign-in in the provider's own
  // program, sending again is how the chat goes on.
  const canSend = hasMessage && !blocked;

  useEffect(() => { if (autoFocus) focusInput(); }, [autoFocus, agentId, focusKey]);
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);

  const send = () => {
    const value = text.trim();
    if ((!value && !attachments.length && !contexts.length) || !canSend) return;
    onSend(withContext(value, contexts), mentionsInText(value, picked.current.values()), attachments, value);
    setAttachments([]);
    setContexts([]);
    setAttachError(null);
    setHint(null);
  };

  // The "/" menu or "@" picker at the caret, unless Esc closed it for this query.
  const trigger = triggerAt(text, caret);
  const triggerKey = trigger ? (trigger.kind === "command" ? `c:${trigger.query}` : `m:${trigger.start}:${trigger.dir}${trigger.filter}`) : null;
  const shown = trigger && triggerKey !== dismissed && (trigger.kind === "command" || listEntries || savedAgents?.length) ? trigger : null;
  const mentionDir = shown?.kind === "mention" ? shown.dir : null;
  const listRef = useRef(listEntries);
  listRef.current = listEntries;
  useEffect(() => {
    const list = listRef.current;
    if (mentionDir === null || !list || entries[mentionDir]) return;
    let live = true;
    list(mentionDir).then(
      (list) => { if (live) setEntries((prev) => ({ ...prev, [mentionDir]: list })); },
      () => { if (live) setEntries((prev) => ({ ...prev, [mentionDir]: { folders: [], files: [] } })); },
    );
    return () => { live = false; };
  }, [mentionDir, entries]);
  // A new chat folder lists other entries.
  useEffect(() => { setEntries({}); }, [folder, state?.cwd]);

  const ownAvailable = useMemo(() => {
    const ids = new Set<OwnCommandId>(["model"]);
    if (onNewChat) ids.add("new");
    if (onRename) ids.add("rename");
    if (onPickFolder && listFolders) ids.add("folder");
    return ids;
  }, [onNewChat, onRename, onPickFolder, listFolders]);
  const providerCommands = state?.transcript.commands ?? [];
  const commandRows: CommandItem[] = shown?.kind === "command" ? commandList(shown.query, providerCommands, ownAvailable) : [];
  const entryRows: (AgentItem | EntryItem)[] = shown?.kind !== "mention" ? [] : [
    ...agentList(shown.dir, shown.filter, savedAgents ?? []),
    ...(entries[shown.dir] ? entryList(shown.dir, shown.filter, entries[shown.dir]) : []),
  ];
  const rowCount = shown?.kind === "command" ? commandRows.length : entryRows.length;
  useEffect(() => { setActive(0); }, [triggerKey]);

  /** Replaces text[from, caret) with `insert` and puts the caret after it. */
  const replaceAtCaret = useCallback((from: number, insert: string) => {
    if (MarkdownInputBox && mdRef.current) {
      // The box reports the new text and caret through onChange and onCaret.
      mdRef.current.replaceRange(from, caret, insert);
      if (text.slice(0, from) + insert + text.slice(caret)) onTyping?.();
      return;
    }
    const next = text.slice(0, from) + insert + text.slice(caret);
    const at = from + insert.length;
    onText(next);
    if (next) onTyping?.();
    setCaret(at);
    requestAnimationFrame(() => { inputRef.current?.focus(); inputRef.current?.setSelectionRange(at, at); });
  }, [text, caret, onText, onTyping]);

  const mentionRef = useRef<(name: string) => void>(() => {});
  mentionRef.current = (name) => {
    const at = Math.min(caret, text.length);
    replaceAtCaret(at, `${at > 0 && !/\s$/.test(text.slice(0, at)) ? " " : ""}${mentionToken(name)} `);
    focusInput();
  };
  useEffect(() => {
    const el = boxRef.current;
    if (!dropAgent || !el) return;
    const remove = dropAgent(el, { onOver: setContextOver, onAgent: (name) => mentionRef.current(name) });
    return () => { remove(); setContextOver(false); };
  }, [dropAgent]);

  const runCommand = (item: CommandItem) => {
    if (item.source === "provider") {
      if (item.hint) {
        // A command that takes input: written into the box for the input, sent with Enter.
        replaceAtCaret(0, `/${item.name} `);
        setHint({ name: item.name, hint: item.hint });
      } else {
        if (turn && waitProblem) { replaceAtCaret(0, `/${item.name}`); return; }
        onText("");
        onSend(commandPrompt(item.name), [], []);
      }
      return;
    }
    onText("");
    setCaret(0);
    if (item.id === "new") onNewChat?.();
    else if (item.id === "rename") onRename?.();
    else if (item.id === "model") { onTyping?.(); setPicking(true); }
    else if (item.id === "folder") setChoosingFolder(true);
  };

  const pickEntry = (item: AgentItem | EntryItem) => {
    if (!shown || shown.kind !== "mention") return;
    if (item.kind === "agent") { replaceAtCaret(shown.start, `${mentionToken(item.name)} `); return; }
    if (item.kind === "folder" && !item.self) {
      // Into the folder: keep the picker open there; its own first row mentions the folder.
      replaceAtCaret(shown.start, `@${item.path}`);
      return;
    }
    picked.current.set(item.path, { path: item.path, kind: item.kind });
    replaceAtCaret(shown.start, `${mentionToken(item.path)} `);
  };

  const choose = (index: number) => {
    if (shown?.kind === "command") { const row = commandRows[index]; if (row) runCommand(row); }
    else if (shown?.kind === "mention") { const row = entryRows[index]; if (row) pickEntry(row); }
  };

  /** The "@" and "/" menu keys, for both boxes. True when the key was taken. */
  const menuKey = (e: { key: string; preventDefault(): void; stopPropagation(): void }): boolean => {
    if (shown && rowCount > 0) {
      if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => (i + 1) % rowCount); return true; }
      if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => (i - 1 + rowCount) % rowCount); return true; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); choose(Math.min(active, rowCount - 1)); return true; }
    }
    if (shown && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setDismissed(triggerKey); return true; }
    return false;
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (menuKey(e)) return;
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  };

  const mentioned = mentionsInText(text, picked.current.values());
  const removeMention = (mention: Mention) => {
    const token = mentionToken(mention.path);
    const next = text.split(token).join("").replace(/ {2,}/g, " ");
    onText(next);
    picked.current.delete(mention.path);
  };
  const hintShown = hint && text.startsWith(`/${hint.name} `) && !text.slice(hint.name.length + 2).trim() ? hint : null;

  const [picking, setPicking] = useState(false);
  // The provider's own options, and until it has answered the ones it listed last.
  const answered = !!state && phase !== "starting" && phase !== "failed" && (phase !== "auth" || session?.opened === true);
  const waitingPicks = state?.picked ?? picks;
  const selects = shownSelects({ live: selectOptions(state?.transcript), cached: cachedOptions, answered, fresh: !!onPickProvider || !!session?.isNew, picks: waitingPicks });
  const modelOption = selects.find((o) => o.category === "model");
  const modeOption = selects.find((o) => o.category === "mode");
  const sideOption = selects.find((o) => o !== modelOption && o !== modeOption);
  const sideValue = sideOption?.options?.find((o) => o.value === sideOption.currentValue)?.name;

  // Mode: the session's modes (session/set_mode), else a `mode` config option.
  const modes: Choice[] = state?.modes.length ? state.modes.map((m) => ({ value: m.id, name: m.name })) : modeOption?.options ?? [];
  const currentMode = state?.modes.length ? state.transcript.currentModeId : modeOption?.currentValue;
  const setMode = (value: string) => {
    if (!session) return;
    void session.chooseMode(value).catch(() => {});
  };
  const modelFull = modelOption?.options?.find((o) => o.value === modelOption.currentValue)?.name;
  const modelShort = modelFull ? splitModelName(modelFull).short : undefined;
  // The name shown would be the old model's, or the provider's while its models are not known yet.
  // A model picked during the start shows at once, also while it is being set.
  const modelPicked = !!waitingPicks?.some((p) => p.option.category === "model");
  const modelLoading = (!!modelOption && state?.changing === modelOption.id && !modelPicked) || (phase === "starting" && !modelFull);
  // Beside the model where there is room; in a narrow chat in the line below the box.
  const localUse = useLocalUse(agent?.id, modelOption?.currentValue, turn, boxRef);
  const localUseView = localUse && !modelLoading ? (className: string) => (
    <span className={`comp-agent-chat-composer__local-use tabular-nums ${className}`} title={LOCAL_USE}>{localUse}</span>
  ) : null;

  return (
    <div className="comp-agent-chat-composer @container relative min-w-0">
      {shown && (
        <ComposerMenu
          rows={shown.kind === "command" ? commandRows : entryRows}
          kind={shown.kind} active={Math.min(active, Math.max(0, rowCount - 1))}
          providerName={agent?.name ?? "Provider"}
          loading={shown.kind === "mention" && !!listEntries && !entries[shown.dir] && entryRows.length === 0}
          emptyText={shown.kind === "command" ? "No command matches" : shown.filter ? "Nothing matches" : "This folder is empty"}
          onHover={setActive} onChoose={choose}
        />
      )}
      <div ref={boxRef} className={`comp-agent-chat-composer__box rounded-2xl border bg-card px-3 pt-3 pb-2 shadow-sm ${dragging || contextOver ? "comp-agent-chat-composer__box--drop border-primary" : "border-border"}`}
        onDragOver={(e) => { if (hasFiles(e.dataTransfer)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; setDragging(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }}
        onDrop={(e) => { if (!hasFiles(e.dataTransfer)) return; e.preventDefault(); e.stopPropagation(); setDragging(false); if (!nativeDrops) addFiles(Array.from(e.dataTransfer.files)); }}>
        <style ref={markStyleRef} />
        {phase === "starting" && agent && (
          <div className="comp-agent-chat-composer__start mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/60 px-1 pb-2" role="status">
            <Spinner size={14} className="comp-agent-chat-composer__spinner opacity-70" />
            <StartStep done={state?.startStep === "session"} now={state?.startStep === "process"}>Starting {agent.name}</StartStep>
            <span className="opacity-70">·</span>
            <StartStep done={false} now={state?.startStep === "session"}>Opening the conversation</StartStep>
            <span className="comp-agent-chat-composer__start-time ml-auto whitespace-nowrap opacity-70"><Elapsed since={state!.since} /></span>
          </div>
        )}
        {(attachments.length > 0 || contexts.length > 0) && (
          <div className="comp-agent-chat-composer__attachments mb-2 flex flex-wrap items-start gap-2">
            {contexts.map((c) => (
              <span key={c.rpid} className="comp-agent-chat-composer__context-chip flex h-10 max-w-[min(16rem,100%)] min-w-0 items-center gap-1.5 rounded-lg border border-border pr-1 pl-2"
                data-rp-id={c.rpid} data-rp-type="agent-chat.context" data-rp-label={c.title} title={c.line}>
                <Link2 size={14} className="comp-agent-chat-composer__context-kind shrink-0 opacity-70" aria-hidden />
                <span className="comp-agent-chat-composer__context-title truncate">{c.title}</span>
                {c.kind && <span className="comp-agent-chat-composer__context-kind-label shrink-0 opacity-70">{c.kind}</span>}
                <button type="button" className="comp-agent-chat-composer__context-remove flex size-6 shrink-0 items-center justify-center rounded hover:bg-foreground/10"
                  aria-label={`Remove ${c.title}`} onClick={() => setContexts((prev) => prev.filter((x) => x.rpid !== c.rpid))}><X size={12} /></button>
              </span>
            ))}
            {attachments.map((a, i) => (
              <span key={a.id} className={`comp-agent-chat-composer__attachment relative flex items-center gap-1.5 rounded-lg border ${refusals[i] ? "comp-agent-chat-composer__attachment--refused border-destructive" : "border-border"} ${a.kind === "image" ? "p-0.5" : "h-10 max-w-[min(14rem,100%)] min-w-0 pr-7 pl-2"}`}
                data-rp-id={a.id} data-rp-type="agent-chat.attachment" data-rp-label={a.name} title={refusals[i] ?? a.name}>
                {a.kind === "image" ? (
                  <button type="button" className="comp-agent-chat-composer__thumb-button block rounded-md" aria-label={`Enlarge ${a.name}`}
                    onClick={() => setShownImage({ src: `data:${a.mimeType};base64,${a.data}`, name: a.name })}>
                    <img className="comp-agent-chat-composer__thumb size-14 rounded-md object-cover" src={`data:${a.mimeType};base64,${a.data}`} alt={a.name} />
                  </button>
                ) : (
                  <><File size={14} className="shrink-0 opacity-70" /><span className="truncate">{a.name}</span></>
                )}
                <button type="button" className="comp-agent-chat-composer__attachment-remove absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border border-border bg-card hover:bg-muted"
                  aria-label={`Remove ${a.name}`} onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== a.id))}><X size={11} /></button>
              </span>
            ))}
          </div>
        )}
        {(blocked || attachError) && (
          <div className="comp-agent-chat-composer__attach-note mb-1.5 px-1 wrap-anywhere text-destructive" role="alert">
            {blocked ?? attachError}
          </div>
        )}
        {mentioned.length > 0 && (
          <div className="comp-agent-chat-composer__mentions mb-1.5 flex flex-wrap gap-1.5">
            {mentioned.map((m) => (
              <span key={m.path} className="comp-agent-chat-composer__mention flex h-6 max-w-[min(18rem,100%)] min-w-0 items-center gap-1 rounded-md bg-foreground/5 pr-0.5 pl-1.5"
                data-rp-id={m.path} data-rp-type={m.kind === "folder" ? "folder" : "file"} data-rp-label={m.path} title={m.path}>
                {m.kind === "folder" ? <Folder size={13} className="shrink-0 opacity-70" /> : <File size={13} className="shrink-0 opacity-70" />}
                <span className="truncate">{m.path}</span>
                <button type="button" className="comp-agent-chat-composer__mention-remove flex size-5 items-center justify-center rounded hover:bg-foreground/10"
                  aria-label={`Remove ${m.path}`} onClick={() => removeMention(m)}><X size={12} /></button>
              </span>
            ))}
          </div>
        )}
        {MarkdownInputBox ? (
          <MarkdownInputBox
            ref={mdRef}
            className="comp-agent-chat-composer__input comp-agent-chat-composer__input--markdown block w-full px-1 py-0.5"
            value={text}
            placeholder={agent ? `Ask ${agent.name} anything. ${savedAgents?.length ? "@ agents and files" : "@ files"}, / commands` : "Ask anything. @ files, / commands"}
            maxHeight={240}
            autoFocus={autoFocus}
            ariaProps={{
              role: "combobox",
              "aria-expanded": String(!!shown && rowCount > 0),
              "aria-controls": "comp-agent-chat-composer-menu",
              "aria-activedescendant": shown && rowCount > 0 ? `comp-agent-chat-composer-row-${Math.min(active, rowCount - 1)}` : undefined,
            }}
            onChange={(value) => { onText(value); if (value) onTyping?.(); }}
            onCaret={setCaret}
            onKeyDownFirst={menuKey}
            onSubmit={send}
            onPasteFiles={addFiles}
          />
        ) : (
        <textarea
          ref={inputRef}
          className="comp-agent-chat-composer__input block max-h-60 min-h-12 w-full resize-none bg-transparent px-1 py-0.5 outline-none placeholder:text-foreground/70"
          rows={2}
          value={text}
          placeholder={agent ? `Ask ${agent.name} anything. ${savedAgents?.length ? "@ agents and files" : "@ files"}, / commands` : "Ask anything. @ files, / commands"}
          autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
          role="combobox" aria-expanded={!!shown && rowCount > 0} aria-controls="comp-agent-chat-composer-menu"
          aria-activedescendant={shown && rowCount > 0 ? `comp-agent-chat-composer-row-${Math.min(active, rowCount - 1)}` : undefined}
          onChange={(e) => { onText(e.target.value); setCaret(e.target.selectionStart ?? e.target.value.length); if (e.target.value) onTyping?.(); }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onKeyDown={onKeyDown}
          onPaste={(e) => { const files = Array.from(e.clipboardData.files); if (files.length) { e.preventDefault(); addFiles(files); } }}
        />
        )}
        {hintShown && (
          <div className="comp-agent-chat-composer__hint px-1 opacity-70">/{hintShown.name} {hintShown.hint}</div>
        )}
        <div className="comp-agent-chat-composer__row mt-1.5 flex items-center gap-1 @max-[15rem]:flex-wrap">
          <button type="button" className="comp-agent-chat-composer__attach flex size-8 shrink-0 items-center justify-center rounded-lg hover:bg-foreground/5"
            aria-label="Attach images or files" title="Attach images or files" onClick={() => fileInputRef.current?.click()}>
            <Paperclip size={16} className="opacity-70" />
          </button>
          <input ref={fileInputRef} type="file" multiple hidden className="comp-agent-chat-composer__file-input"
            autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
            onChange={(e) => { addFiles(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
          {modes.length > 0 && (
            <ChipMenu
              className="comp-agent-chat-composer__mode" label="Mode" title={modes.find((m) => m.value === currentMode)?.name}
              trigger={<><Settings2 size={15} className="shrink-0 opacity-70" /><span className="truncate @max-[340px]:sr-only">{modes.find((m) => m.value === currentMode)?.name ?? "Mode"}</span></>}
              choices={modes} current={currentMode ?? undefined} onPick={setMode}
            />
          )}
          <div className="min-w-0 flex-1" />
          {localUseView?.("mr-1 shrink-0 whitespace-nowrap opacity-70 @max-xl:hidden")}
          <button type="button"
            className="comp-agent-chat-composer__provider flex h-8 max-w-full min-w-0 items-center @max-[15rem]:flex-1 @max-[15rem]:basis-20 gap-1.5 whitespace-nowrap rounded-lg px-2 hover:bg-foreground/5"
            aria-label="Provider and model" title={modelFull ? `${agent?.name ?? ""} · ${modelFull}` : agent?.name}
            onClick={() => { onTyping?.(); setPicking(true); }}>
            <ProviderMark icon={agent?.icon} size={16} />
            {modelLoading
              ? <span className="comp-agent-chat-composer__model-loading h-3.5 w-28 animate-pulse rounded bg-foreground/15" role="status" aria-label="Loading the model" />
              : <span className="max-w-56 truncate">{modelShort ?? agent?.name ?? "Choose a provider"}</span>}
            {sideValue && !modelLoading && <span className="comp-agent-chat-composer__provider-sub hidden opacity-70 @xl:inline">{sideValue}</span>}
            <ChevronDown size={14} className="shrink-0 opacity-70" />
          </button>
          <ContextGauge key={session?.key} state={state} session={session} agentId={agent?.id} model={modelOption?.currentValue} waitProblem={waitProblem}
            onCommand={(name) => onSend(commandPrompt(name), [], [])} />
          {turn && (
            <button type="button" className="comp-agent-chat-composer__stop ml-1 flex size-8 shrink-0 items-center justify-center rounded-full bg-destructive text-destructive-foreground"
              aria-label="Stop" title="Stop" onClick={() => (onStop ? onStop() : void session?.cancel())}>
              <Square size={11} fill="currentColor" />
            </button>
          )}
          {(!turn || hasMessage) && (
            <button type="button"
              className={`comp-agent-chat-composer__send ml-1 flex size-8 shrink-0 items-center justify-center rounded-full ${canSend ? "bg-primary text-primary-foreground" : "bg-foreground/10"}`}
              aria-label="Send" title={phase === "starting" ? "Send when ready" : turn ? "Send after this turn" : "Send"} disabled={!canSend} onClick={send}>
              <ArrowUp size={16} strokeWidth={2.4} />
            </button>
          )}
        </div>
      </div>
      <div className="comp-agent-chat-composer__foot flex flex-wrap items-center gap-x-3 gap-y-1 px-2 pt-2 opacity-70">
        {onPickFolder && listFolders ? (
          <button type="button" className="comp-agent-chat-composer__folder comp-agent-chat-composer__folder--pick -mx-1 flex h-6 max-w-full min-w-0 items-center gap-1.5 whitespace-nowrap rounded-md px-1 hover:bg-foreground/5"
            title={`Folder the provider runs in: ${folder === rootFolder ? rootName : folder}`} onClick={() => setChoosingFolder(true)}>
            <Folder size={14} className="shrink-0" /><span className="truncate">{folder === rootFolder ? rootName : folderName(folder)}</span><ChevronDown size={13} className="shrink-0" />
          </button>
        ) : state?.cwd ? (
          <span className="comp-agent-chat-composer__folder flex max-w-full min-w-0 items-center gap-1.5 whitespace-nowrap" title={`${state.cwd} (a chat keeps the folder it started in)`}>
            <Folder size={14} className="shrink-0" /><span className="truncate">{folderName(state.cwd)}</span>
          </span>
        ) : null}
        {git && (
          <span className="comp-agent-chat-composer__git flex max-w-full min-w-0 items-center gap-1.5 whitespace-nowrap" title={`${gitText(git)}${git.ahead ? ` · ${git.ahead} to push` : ""}${git.behind ? ` · ${git.behind} to pull` : ""}`}>
            {place ?? <><GitBranch size={14} className="shrink-0" /><span className="truncate">{gitText(git)}</span></>}
            {onReview && (
              <button type="button" className="comp-agent-chat-composer__review shrink-0 rounded-md px-1.5 underline-offset-2 hover:bg-foreground/5 hover:underline"
                title="Look at the changes in Git" onClick={onReview}>Review</button>
            )}
          </span>
        )}
        {localUseView?.("min-w-0 @xl:hidden")}
        <span className="comp-agent-chat-composer__status ml-auto flex max-w-full min-w-0 items-center gap-1.5 wrap-anywhere">{statusText(state)}</span>
      </div>
      {onPickFolder && listFolders && (
        <FolderPicker open={choosingFolder} onClose={() => { setChoosingFolder(false); focusInput(); }}
          value={folder} onPick={onPickFolder} listFolders={listFolders} rootName={rootName} rootFolder={rootFolder} pickOutside={pickOutside} memory={folderMemory} />
      )}
      <ImageModal image={shownImage} onClose={() => { setShownImage(null); focusInput(); }} />
      <ModelPicker open={picking} onClose={() => { setPicking(false); focusInput(); }}
        agents={agents} agentId={agentId} onPickProvider={onPickProvider} onSetUp={onSetUpProviders} onSettingsOpen={() => setPicking(false)} state={state} startsOnSend={startsOnSend}
        selects={selects} onPick={(pick) => (onPick ? onPick(pick) : void session?.pick(pick))} />
    </div>
  );
}

/** The "/" menu or "@" picker over the box: one look for every provider. */
function ComposerMenu({ rows, kind, active, providerName, loading, emptyText, onHover, onChoose }: {
  rows: (CommandItem | AgentItem | EntryItem)[]; kind: "command" | "mention"; active: number; providerName: string;
  loading: boolean; emptyText: string; onHover: (index: number) => void; onChoose: (index: number) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector(`#comp-agent-chat-composer-row-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  let lastSection: string | null = null;
  return (
    <div ref={listRef} id="comp-agent-chat-composer-menu" role="listbox"
      aria-label={kind === "command" ? "Commands" : "Agents, files and folders"}
      className={`comp-agent-chat-composer__menu comp-agent-chat-composer__menu--${kind} absolute right-0 bottom-full left-0 z-20 mb-2 max-h-72 overflow-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-lg`}
      onMouseDown={(e) => e.preventDefault()}>
      {loading ? (
        <div className="comp-agent-chat-composer__menu-empty flex items-center gap-2 px-2 py-1.5 opacity-70"><Spinner size={14} />Loading…</div>
      ) : rows.length === 0 ? (
        <div className="comp-agent-chat-composer__menu-empty px-2 py-1.5 opacity-70">{emptyText}</div>
      ) : rows.map((row, index) => {
        if (!("source" in row) && row.kind === "agent") {
          return (
            <div key={row.key}>
              {index === 0 && <div className="comp-agent-chat-composer__menu-section px-2 pt-1.5 pb-0.5 font-medium opacity-70">Agents</div>}
              <div id={`comp-agent-chat-composer-row-${index}`} role="option" aria-selected={index === active}
                className={`comp-agent-chat-composer__menu-row flex cursor-default items-center gap-2 rounded-lg px-2 py-1.5 ${index === active ? "comp-agent-chat-composer__menu-row--active bg-foreground/10" : ""}`}
                data-rp-id={row.key} data-rp-type="agent" data-rp-label={row.name}
                onMouseMove={() => { if (index !== active) onHover(index); }} onClick={() => onChoose(index)}>
                <AgentFace profile={{ id: row.id, name: row.name, color: row.color }} size={18} />
                <span className="comp-agent-chat-composer__menu-name max-w-full min-w-0 shrink-0 truncate font-medium">{row.name}</span>
                <span className="comp-agent-chat-composer__menu-desc min-w-0 truncate opacity-70">{row.role}</span>
              </div>
            </div>
          );
        }
        const before = rows[index - 1];
        const afterAgents = !!before && !("source" in before) && before.kind === "agent";
        const section = "source" in row ? (row.source === "own" ? "Chat" : providerName) : afterAgents ? "Files" : null;
        const heading = section && section !== lastSection ? section : null;
        lastSection = section;
        const label = "source" in row ? `/${row.name}` : row.self ? `${row.name} (this folder)` : row.name;
        const type = "source" in row ? `agent-chat.command.${row.source}` : row.kind === "folder" ? "folder" : "file";
        const id = "source" in row ? row.key : row.path;
        return (
          <div key={row.key}>
            {heading && <div className="comp-agent-chat-composer__menu-section px-2 pt-1.5 pb-0.5 font-medium opacity-70">{heading}</div>}
            <div id={`comp-agent-chat-composer-row-${index}`} role="option" aria-selected={index === active}
              className={`comp-agent-chat-composer__menu-row flex cursor-default items-center gap-2 rounded-lg px-2 py-1.5 ${index === active ? "comp-agent-chat-composer__menu-row--active bg-foreground/10" : ""}`}
              data-rp-id={id} data-rp-type={type} data-rp-label={label}
              onMouseMove={() => { if (index !== active) onHover(index); }} onClick={() => onChoose(index)}>
              {"source" in row ? null : row.kind === "folder" ? <Folder size={14} className="shrink-0 opacity-70" /> : <File size={14} className="shrink-0 opacity-70" />}
              <span className="comp-agent-chat-composer__menu-name max-w-full min-w-0 shrink-0 truncate font-medium">{label}</span>
              {"source" in row && <span className="comp-agent-chat-composer__menu-desc min-w-0 truncate opacity-70">{row.description}</span>}
              {"source" in row || !row.path.includes("/") || row.self ? null : (
                <span className="comp-agent-chat-composer__menu-desc ml-auto min-w-0 truncate opacity-70">{row.path.slice(0, row.path.lastIndexOf("/", row.path.length - 2) + 1)}</span>
              )}
            </div>
          </div>
        );
      })}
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
    <span className={`comp-agent-chat-composer__step flex min-w-0 items-center gap-1 wrap-anywhere ${now ? "font-medium" : "opacity-70"}`}>
      {done && <Check size={14} />}{children}
    </span>
  );
}

function ChipMenu({ className, label, title, trigger, choices, current, onPick }: {
  className: string; label: string; title?: string; trigger: ReactNode; choices: Choice[]; current?: string; onPick: (value: string) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className={`${className} flex h-8 max-w-full min-w-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 hover:bg-foreground/5 data-[state=open]:bg-foreground/5`} aria-label={label} title={title}>
          {trigger}<ChevronDown size={14} className="shrink-0 opacity-70" />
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

function hasFiles(transfer: DataTransfer | null): boolean {
  return !!transfer && Array.from(transfer.types).includes("Files");
}


function statusText(state: SessionState | undefined): string {
  if (!state) return "New chat";
  return { starting: "Starting", ready: "Ready", turn: "Working", auth: "Sign-in needed", ended: "Stopped", failed: "Could not start" }[state.phase];
}
