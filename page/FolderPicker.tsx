import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { Check, ChevronRight, Folder, FolderOpen, Search } from "lucide-react";
import { Button, Modal } from "@rightplace/ui";
import { isOutside, pickError } from "./folders.js";
import { Spinner } from "./Spinner.js";

export interface FolderPickerProps {
  open: boolean;
  onClose: () => void;
  /** The chosen folder, relative to the project folder ("" is the project folder), or an absolute path outside it. */
  value: string;
  onPick: (folder: string) => void;
  /** The folders inside `path` (relative to the project folder). */
  listFolders: (path: string) => Promise<string[]>;
  /** Name shown for the project folder itself. */
  rootName: string;
  /** Opens the system's folder dialog (scope `fs:local:read`); null when cancelled. Absent on a host without it. */
  pickOutside?: () => Promise<string | null>;
}

/**
 * Chooses the folder a new chat's provider runs in. The list stays inside the
 * Resource's project folder: click a folder to open it, "Use this folder"
 * chooses the folder shown. The folder button opens the system's dialog for a
 * folder outside the project, which Core allows only with `fs:local:read`.
 */
export function FolderPicker({ open, onClose, value, onPick, listFolders, rootName, pickOutside }: FolderPickerProps) {
  const outside = isOutside(value);
  const inside = outside ? "" : value;
  const [path, setPath] = useState(inside);
  const [picking, setPicking] = useState(false);
  const [outsideError, setOutsideError] = useState<string | null>(null);
  const [folders, setFolders] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  useEffect(() => { if (open) { setPath(inside); setQuery(""); setOutsideError(null); } }, [open, inside]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setFolders(null);
    setError(null);
    setActive(0);
    listFolders(path)
      .then((list) => { if (live) setFolders(list); })
      .catch((cause) => { if (live) { setFolders([]); setError(String(cause instanceof Error ? cause.message : cause)); } });
    return () => { live = false; };
  }, [open, path, listFolders]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (folders ?? []).filter((name) => !q || name.toLowerCase().includes(q));
  }, [folders, query]);
  const parts = path ? path.split("/") : [];
  const enter = (name: string) => { setPath(path ? `${path}/${name}` : name); setQuery(""); };
  const choose = (folder: string) => { onPick(folder); onClose(); };

  const chooseOutside = async () => {
    if (!pickOutside || picking) return;
    setPicking(true);
    setOutsideError(null);
    try {
      const picked = await pickOutside();
      if (picked !== null) choose(picked);
    } catch (cause) {
      setOutsideError(pickError(cause));
    } finally {
      setPicking(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(i + 1, shown.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); choose(path); }
    else if (e.key === "Enter" && shown[active]) { e.preventDefault(); enter(shown[active]); }
    else if (e.key === "Backspace" && !query && parts.length) { e.preventDefault(); setPath(parts.slice(0, -1).join("/")); }
  };

  return (
    <Modal open={open} onClose={onClose} aria-label="Choose a folder" maxWidth={560} height={460}
      className="comp-agent-chat-folders flex flex-col overflow-hidden">
      <div className="comp-agent-chat-folders__search flex shrink-0 items-center gap-2 border-b border-border px-4" style={{ height: 48 }}>
        <Search size={16} className="opacity-70" />
        <input
          className="comp-agent-chat-folders__input min-w-0 flex-1 bg-transparent outline-none placeholder:text-foreground/70"
          placeholder="Search folders" value={query} autoFocus
          onChange={(e) => { setQuery(e.target.value); setActive(0); }} onKeyDown={onKeyDown}
          autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
        />
        {pickOutside && (
          <button type="button" className="comp-agent-chat-folders__outside flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-foreground/5"
            aria-label="Choose a folder outside the project" title="Choose a folder outside the project" disabled={picking} onClick={() => void chooseOutside()}>
            {picking ? <Spinner size={14} /> : <FolderOpen size={16} />}
          </button>
        )}
      </div>
      {(outsideError || outside) && (
        <p className={`comp-agent-chat-folders__outside-note shrink-0 wrap-anywhere border-b border-border px-4 py-2 ${outsideError ? "text-destructive" : ""}`} role={outsideError ? "alert" : undefined}>
          {outsideError ?? <>Now using <span className="font-medium">{value}</span>, outside the project.</>}
        </p>
      )}
      <nav className="comp-agent-chat-folders__crumbs flex shrink-0 flex-wrap items-center gap-0.5 border-b border-border px-3 py-1.5" aria-label="Folder path">
        {[rootName, ...parts].map((name, i) => (
          <span key={i} className="flex max-w-full min-w-0 items-center gap-0.5">
            {i > 0 && <ChevronRight size={13} className="opacity-70" />}
            <button type="button" className={`comp-agent-chat-folders__crumb min-w-0 truncate rounded-md px-1.5 py-0.5 hover:bg-foreground/5 ${i === parts.length ? "font-medium" : "opacity-70"}`}
              onClick={() => setPath(parts.slice(0, i).join("/"))}>
              {name}
            </button>
          </span>
        ))}
      </nav>
      <div className="comp-agent-chat-folders__list min-h-0 flex-1 overflow-y-auto p-2" role="listbox" aria-label="Folders">
        {folders === null ? (
          <p className="flex items-center gap-2 px-2 py-3 opacity-70"><Spinner size={14} />Loading folders…</p>
        ) : error ? (
          <p className="comp-agent-chat-folders__error px-2 py-3 text-destructive">{error}</p>
        ) : shown.length === 0 ? (
          <p className="px-2 py-3 opacity-70">{query ? "No folder matches." : "No folders inside."}</p>
        ) : shown.map((name, i) => {
          const full = path ? `${path}/${name}` : name;
          return (
            <button key={name} type="button" role="option" aria-selected={full === value}
              className={`comp-agent-chat-folders__row flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left ${i === active ? "bg-foreground/10" : "hover:bg-foreground/5"}`}
              onMouseMove={() => setActive(i)} onClick={() => enter(name)}
              data-rp-id={full} data-rp-type="folder" data-rp-label={name}>
              <Folder size={15} className="shrink-0 opacity-70" />
              <span className="truncate">{name}</span>
              {full === value && <Check size={15} className="ml-auto shrink-0" />}
            </button>
          );
        })}
      </div>
      <div className="comp-agent-chat-folders__foot flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-2.5">
        <span className="mr-auto max-w-full min-w-0 truncate opacity-70">{path ? path : rootName}</span>
        <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
        <Button size="sm" className="comp-agent-chat-folders__use" onClick={() => choose(path)}>Use this folder</Button>
      </div>
    </Modal>
  );
}
