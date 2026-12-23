import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { ArrowUp, GripVertical, Paperclip, Pencil, X } from "lucide-react";
import { Button } from "@rightplace/ui";
import { pauseText, type QueueRow, type QueueView } from "./acp/queue.js";
import { plainPrompt, splitReports } from "./acp/calls.js";
import { Spinner } from "./Spinner.js";

export interface QueueListProps {
  view: QueueView;
  /** A turn runs: sending one now stops it first. */
  turn: boolean;
  onResume: () => void;
  onSendNow: (id: string) => void;
  onRemove: (id: string) => void;
  onMove: (id: string, before: string | null) => void;
  /** The person opened or left a message's text box. */
  onEditing: (id: string | null) => void;
  onEdit: (row: QueueRow, text: string) => void;
}

/** What the person wrote, without the context lines before it or the agents' reports after it. */
const written = (row: QueueRow) => plainPrompt(row.message.typed ?? row.message.text);
const labelOf = (row: QueueRow) =>
  written(row).split("\n").find((line) => line.trim())?.trim()
  || row.message.attachments?.map((a) => a.name).join(", ")
  || row.message.text.split("\n")[0]
  || "Message";

/** The messages waiting in the chat, above the message box. */
export function QueueList({ view, turn, onResume, onSendNow, onRemove, onMove, onEditing, onEdit }: QueueListProps) {
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [drag, setDrag] = useState<{ id: string; before: string | null } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { rows, paused } = view;

  // A message that went out from another window closes its text box here.
  useEffect(() => {
    if (editing && !rows.some((row) => row.id === editing.id && row.state === "queued")) { setEditing(null); onEditing(null); }
  }, [rows, editing, onEditing]);
  if (!rows.length) return null;

  const finish = (save: boolean) => {
    const row = editing && rows.find((r) => r.id === editing.id);
    if (save && row && editing.text.trim() && editing.text.trim() !== written(row)) onEdit(row, editing.text.trim());
    setEditing(null);
    onEditing(null);
  };
  const step = (row: QueueRow, by: -1 | 1) => {
    const at = rows.indexOf(row);
    if (by < 0 ? at === 0 || rows[at - 1].state === "sending" : at === rows.length - 1) return;
    onMove(row.id, by < 0 ? rows[at - 1].id : rows[at + 2]?.id ?? null);
  };
  const onRowKey = (e: KeyboardEvent, row: QueueRow) => {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    step(row, e.key === "ArrowUp" ? -1 : 1);
  };
  /** The row the pointer is above the middle of, or null below the last one. */
  const beforeAt = (y: number): string | null => {
    for (const el of listRef.current?.querySelectorAll<HTMLElement>("[data-queued='queued']") ?? []) {
      const box = el.getBoundingClientRect();
      if (y < box.top + box.height / 2) return el.dataset.rpId ?? null;
    }
    return null;
  };
  const grip = (row: QueueRow) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); setDrag({ id: row.id, before: row.id }); },
    onPointerMove: (e: PointerEvent<HTMLElement>) => { if (drag) setDrag({ id: row.id, before: beforeAt(e.clientY) }); },
    onPointerUp: () => {
      if (drag) {
        const next = rows[rows.findIndex((r) => r.id === drag.id) + 1]?.id ?? null;
        if (drag.before !== drag.id && drag.before !== next) onMove(drag.id, drag.before);
      }
      setDrag(null);
    },
    onPointerCancel: () => setDrag(null),
  });
  const icon = "flex size-6 shrink-0 items-center justify-center rounded hover:bg-foreground/10";

  return (
    <section className="comp-agent-chat-queue mb-2 rounded-xl border border-border bg-card" aria-label="Waiting messages">
      <div className="comp-agent-chat-queue__head flex min-h-8 flex-wrap items-center gap-x-2 px-3 py-1">
        <span className="comp-agent-chat-queue__count opacity-70">Waiting ({rows.length})</span>
        {paused !== null && (
          <span className="comp-agent-chat-queue__paused ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-2" role="status">
            <span className="min-w-0 basis-32 grow wrap-anywhere opacity-70">Paused: {pauseText(paused)}</span>
            <Button size="sm" variant="outline" className="comp-agent-chat-queue__resume h-6" onClick={onResume}>Resume</Button>
          </span>
        )}
      </div>
      <div ref={listRef} role="list" className="comp-agent-chat-queue__list max-h-36 overflow-auto pb-1">
        {rows.map((row) => {
          const sending = row.state === "sending";
          const label = labelOf(row);
          const files = row.message.attachments?.length ?? 0;
          return (
            <div key={row.id} role="listitem" tabIndex={0} onKeyDown={(e) => onRowKey(e, row)} data-queued={row.state}
              className={`comp-agent-chat-queue__row flex min-h-8 items-center gap-1.5 border-t px-1.5 ${sending ? "comp-agent-chat-queue__row--sending" : ""} ${drag?.id === row.id ? "comp-agent-chat-queue__row--drag bg-foreground/5" : ""} ${drag && drag.before === row.id && drag.id !== row.id ? "comp-agent-chat-queue__row--before border-primary" : "border-transparent"}`}
              data-rp-id={row.id} data-rp-type="agent-chat.queued" data-rp-label={label}>
              {sending ? <span className="flex size-6 shrink-0 items-center justify-center"><Spinner size={13} /></span> : (
                <span className={`comp-agent-chat-queue__grip ${icon} cursor-grab touch-none opacity-70`} title="Drag to reorder (Alt+Up, Alt+Down)" aria-hidden {...grip(row)}><GripVertical size={14} /></span>
              )}
              {editing?.id === row.id ? (
                <textarea className="comp-agent-chat-queue__edit my-1 min-h-8 min-w-0 flex-1 resize-none rounded border border-border bg-background px-2 py-1 outline-none"
                  value={editing.text} rows={Math.min(5, editing.text.split("\n").length)} autoFocus aria-label="Edit the message"
                  autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
                  onChange={(e) => setEditing({ id: row.id, text: e.target.value })}
                  onBlur={() => finish(true)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); finish(true); }
                    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); }
                  }} />
              ) : (
                <span className="comp-agent-chat-queue__text min-w-0 flex-1 truncate" title={written(row) || label}>{label}</span>
              )}
              {files > 0 && <span className="comp-agent-chat-queue__files flex shrink-0 items-center gap-0.5 opacity-70" title={`${files} attached`}><Paperclip size={12} />{files}</span>}
              {sending ? <span className="comp-agent-chat-queue__state shrink-0 px-1 opacity-70">Sending</span> : editing?.id !== row.id && (
                <>
                  {!splitReports(row.message.text) && <button type="button" className={`comp-agent-chat-queue__edit-button ${icon}`} aria-label="Edit" title="Edit"
                    onClick={() => { setEditing({ id: row.id, text: written(row) }); onEditing(row.id); }}><Pencil size={13} /></button>}
                  <button type="button" className={`comp-agent-chat-queue__send ${icon}`} aria-label={turn ? "Stop and send" : "Send now"} title={turn ? "Stop the running turn and send this now" : "Send now"}
                    onClick={() => onSendNow(row.id)}><ArrowUp size={14} /></button>
                  <button type="button" className={`comp-agent-chat-queue__remove ${icon}`} aria-label="Remove" title="Remove"
                    onClick={() => onRemove(row.id)}><X size={14} /></button>
                </>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
