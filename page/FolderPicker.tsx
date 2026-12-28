import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChevronRight, Folder, FolderOpen, History, Search, X } from "lucide-react";
import { Button, Modal } from "@rightplace/ui";
import { folderName, isOutside, joinFolder, listError, parentFolders, pickError, within, type FolderMemory, type RecentFolder } from "./folders.js";
import { Spinner } from "./Spinner.js";

export interface FolderPickerProps {
  open: boolean;
  onClose: () => void;
  /** The chosen folder, relative to the project folder ("" is the project folder), or an absolute path outside it. */
  value: string;
  onPick: (folder: string) => void;
  /** The folders inside `path` (relative to the project folder, or absolute outside it). */
  listFolders: (path: string) => Promise<string[]>;
  /** Name shown for the project folder itself. */
  rootName: string;
  /** The folder at the top of the inner tree, "" for the project folder. */
  rootFolder?: string;
  /** Opens the system's folder dialog (scope `fs:local:read`); null when cancelled. Absent on a host without it. */
  pickOutside?: () => Promise<string | null>;
  /** The folders outside the project that were opened before, and those the person trusts. */
  memory?: FolderMemory;
}

/** How many folders opened before are listed. */
const SHOWN_RECENT = 5;

interface Row { id: string; name: string; depth: number; top: boolean }
type Listing = { folders: string[] } | { error: string } | "loading";

/**
 * Chooses the folder a new chat's provider runs in, from two trees: the folder
 * opened from outside the project, when there is one, and the project folder.
 * One of the two is open at a time. A click chooses a folder and opens it. A
 * folder outside the project is used only after the person trusts it.
 */
export function FolderPicker({ open, onClose, value, onPick, listFolders, rootName, rootFolder = "", pickOutside, memory }: FolderPickerProps) {
  const [outsideRoot, setOutsideRoot] = useState<string | null>(isOutside(value) ? value : null);
  const [selected, setSelected] = useState(value);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [listings, setListings] = useState<Record<string, Listing>>({});
  const [query, setQuery] = useState("");
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ path: string; answer: (yes: boolean) => void } | null>(null);
  const [recent, setRecent] = useState<RecentFolder[]>([]);
  const listRef = useRef<HTMLDivElement>(null);

  const root = useCallback((folder: string) => (isOutside(folder) ? (outsideRoot && within(folder, outsideRoot) ? outsideRoot : folder) : rootFolder), [outsideRoot, rootFolder]);
  /** Shows `folder` chosen, with everything above it open and the other tree closed. */
  const show = useCallback((folder: string, top: string) => {
    setSelected(folder);
    setExpanded(new Set([...parentFolders(folder, top), folder]));
  }, []);

  useEffect(() => {
    if (!open) return;
    const top = root(value);
    if (isOutside(value)) setOutsideRoot(top);
    setQuery("");
    setError(null);
    setListings({});
    show(value, top);
    void memory?.recent().then(setRecent).catch(() => {});
    // Only when it opens or the choice changes: a new outside folder must not reset the trees.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, value]);

  useEffect(() => {
    if (!open) return;
    const missing = [...expanded].filter((id) => !(id in listings));
    if (!missing.length) return;
    setListings((prev) => ({ ...prev, ...Object.fromEntries(missing.map((id) => [id, "loading" as const])) }));
    for (const id of missing) {
      listFolders(id).then(
        (folders) => setListings((prev) => ({ ...prev, [id]: { folders } })),
        (cause) => setListings((prev) => ({ ...prev, [id]: { error: listError(cause, id) } })),
      );
    }
  }, [open, expanded, listings, listFolders]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const walk = (id: string, name: string, depth: number): Row[] => {
      const listing = listings[id];
      const inside = (q || expanded.has(id)) && listing && typeof listing === "object" && "folders" in listing
        ? listing.folders.flatMap((child) => walk(joinFolder(id, child), child, depth + 1)) : [];
      if (q && depth > 0 && !inside.length && !name.toLowerCase().includes(q)) return [];
      return [{ id, name, depth, top: depth === 0 }, ...inside];
    };
    return [...(outsideRoot ? [walk(outsideRoot, folderName(outsideRoot), 0)] : []), walk(rootFolder, rootName, 0)].flat();
  }, [query, listings, expanded, outsideRoot, rootName, rootFolder]);

  const toggle = (row: Row, to = !expanded.has(row.id)) => setExpanded((prev) => {
    if (!to) return new Set([...prev].filter((id) => id !== row.id));
    // Opening one tree closes the other.
    const top = root(row.id);
    return new Set([...[...prev].filter((id) => root(id) === top), row.id]);
  });
  const press = (row: Row) => {
    toggle(row, row.id === selected ? !expanded.has(row.id) : true);
    setSelected(row.id);
  };

  const trusted = async (folder: string): Promise<boolean> => {
    if (!isOutside(folder) || !memory || (await memory.has(folder))) return true;
    const yes = await new Promise<boolean>((answer) => setAsking({ path: folder, answer }));
    setAsking(null);
    if (yes) await memory.add(folder);
    return yes;
  };
  const choose = async (folder: string) => {
    if (!(await trusted(folder))) return;
    // The opened folder is what comes back in the list, not a folder inside it.
    if (isOutside(folder)) void memory?.opened(root(folder), true);
    onPick(folder);
    onClose();
  };
  /** Shows a folder chosen in the system's dialog or in the list of earlier ones, once it is trusted. */
  const showOpened = async (picked: string) => {
    if (!(await trusted(picked))) return;
    setQuery("");
    if (isOutside(picked)) {
      setOutsideRoot(picked);
      await memory?.opened(picked);
    }
    show(picked, isOutside(picked) ? picked : rootFolder);
  };
  const openFolder = async () => {
    if (!pickOutside || picking) return;
    setPicking(true);
    setError(null);
    try {
      const picked = await pickOutside();
      if (picked !== null) await showOpened(picked);
    } catch (cause) {
      setError(pickError(cause));
    } finally {
      setPicking(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const at = rows.findIndex((row) => row.id === selected);
    const row = rows[at];
    const move = (to: number) => {
      const next = rows[Math.max(0, Math.min(to, rows.length - 1))];
      if (next) setSelected(next.id);
    };
    if (e.key === "ArrowDown") { e.preventDefault(); move(at + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(at < 0 ? 0 : at - 1); }
    else if (e.key === "ArrowRight" && !query && row) { e.preventDefault(); toggle(row, true); }
    else if (e.key === "ArrowLeft" && !query && row) {
      e.preventDefault();
      if (expanded.has(row.id)) toggle(row, false);
      else for (let i = at - 1; i >= 0; i--) if (rows[i]!.depth < row.depth) { move(i); break; }
    }
    else if (e.key === "Enter" && row) { e.preventDefault(); void choose(row.id); }
  };
  useEffect(() => { listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" }); }, [selected]);

  const q = query.trim().toLowerCase();
  const earlier = recent.filter((f) => f.path !== outsideRoot && (!q || f.path.toLowerCase().includes(q))).slice(0, SHOWN_RECENT);
  const earlierList = earlier.length > 0 && (
    <div key="recent" className={`comp-agent-chat-folders__recent ${outsideRoot ? "mt-2 border-t border-border/60 pt-2" : ""}`} role="group" aria-label="Recent folders">
      <p className="comp-agent-chat-folders__recent-title flex items-center gap-1.5 px-2 py-1 opacity-70"><History size={14} />Recent</p>
      {earlier.map((f) => (
        <div key={f.path} className="comp-agent-chat-folders__recent-row group/recent flex items-center rounded-lg pr-1 hover:bg-foreground/5" title={f.path}
          data-rp-id={f.path} data-rp-type="folder" data-rp-label={folderName(f.path)}>
          <button type="button" className="comp-agent-chat-folders__recent-open flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pl-[34px] text-left" aria-label={`Open ${f.path}`} onClick={() => void showOpened(f.path)}>
            <Folder size={15} className="shrink-0 opacity-70" />
            <span className="min-w-0 truncate">{folderName(f.path)}</span>
            <span className="ml-auto min-w-0 shrink-[2] truncate pl-2 opacity-70">{folderName(f.path.slice(0, f.path.length - folderName(f.path).length))}</span>
          </button>
          <button type="button" className="comp-agent-chat-folders__recent-forget invisible flex size-6 shrink-0 items-center justify-center rounded hover:bg-foreground/10 group-focus-within/recent:visible group-hover/recent:visible"
            aria-label={`Remove ${folderName(f.path)} from the list`} title="Remove from the list"
            onClick={() => { setRecent((prev) => prev.filter((x) => x.path !== f.path)); void memory?.forget(f.path); }}>
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
  const visible = rows.some((row) => row.id === selected);
  return (
    <>
      <Modal open={open} onClose={() => { if (!asking) onClose(); }} aria-label="Choose a folder" maxWidth={560} height={460}
        className="comp-agent-chat-folders flex flex-col overflow-hidden">
        <div className="comp-agent-chat-folders__search flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-border py-2 pl-4 pr-2">
          <Search size={16} className="shrink-0 opacity-70" />
          <input
            className="comp-agent-chat-folders__input w-0 min-w-16 flex-1 bg-transparent outline-none placeholder:text-foreground/70"
            placeholder="Search folders" value={query} autoFocus
            onChange={(e) => setQuery(e.target.value)} onKeyDown={onKeyDown}
            autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
          />
          {pickOutside && (
            <Button variant="ghost" size="sm" className="comp-agent-chat-folders__open max-w-full min-w-0 gap-1.5" disabled={picking} onClick={() => void openFolder()}>
              {picking ? <Spinner size={14} /> : <FolderOpen size={16} className="shrink-0" />}<span className="truncate">Open folder</span>
            </Button>
          )}
        </div>
        {error && <p className="comp-agent-chat-folders__error shrink-0 wrap-anywhere border-b border-border px-4 py-2 text-destructive" role="alert">{error}</p>}
        <div ref={listRef} className="comp-agent-chat-folders__list min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-2" role="tree" aria-label="Folders">
          {rows.map((row) => {
            const isOpen = expanded.has(row.id);
            const listing = isOpen && !query ? listings[row.id] : undefined;
            const pad = { paddingLeft: 8 + row.depth * 16 };
            const own = row.top && row.id === rootFolder;
            const view = (
              <div key={row.id} className={own && (outsideRoot || earlierList) ? "comp-agent-chat-folders__project mt-2 border-t border-border/60 pt-2" : undefined}>
                <div role="treeitem" aria-selected={row.id === selected} aria-expanded={isOpen} aria-level={row.depth + 1} title={row.top && row.id ? row.id : undefined}
                  className={`comp-agent-chat-folders__row flex w-full min-w-0 cursor-default items-center gap-1.5 rounded-lg py-1.5 pr-2 ${row.id === selected ? "bg-foreground/10" : "hover:bg-foreground/5"}`}
                  style={pad} onClick={() => press(row)} onDoubleClick={() => void choose(row.id)}
                  data-rp-id={row.id || "."} data-rp-type="folder" data-rp-label={row.name}>
                  <button type="button" tabIndex={-1} aria-label={isOpen ? `Close ${row.name}` : `Open ${row.name}`}
                    className="comp-agent-chat-folders__toggle flex size-5 shrink-0 items-center justify-center rounded hover:bg-foreground/10"
                    onClick={(e) => { e.stopPropagation(); toggle(row); }} onDoubleClick={(e) => e.stopPropagation()}>
                    <ChevronRight size={14} className={isOpen ? "rotate-90" : ""} />
                  </button>
                  <Folder size={15} className="shrink-0 opacity-70" />
                  <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3">
                    <span className={`max-w-full min-w-0 truncate ${row.top ? "font-medium" : ""}`}>{row.name}</span>
                    {row.top && !own && <span className="comp-agent-chat-folders__outside opacity-70">Outside the project</span>}
                  </span>
                </div>
                {listing === "loading" ? (
                  <p className="flex py-1.5 opacity-70" style={{ paddingLeft: pad.paddingLeft + 26 }} role="status" aria-label="Loading folders"><Spinner size={14} /></p>
                ) : listing && "error" in listing ? (
                  <p className="comp-agent-chat-folders__list-error wrap-anywhere py-1.5 pr-2 opacity-80" style={{ paddingLeft: pad.paddingLeft + 26 }}>{listing.error}</p>
                ) : listing && !listing.folders.length && row.id === selected ? (
                  <p className="comp-agent-chat-folders__empty py-1.5 opacity-70" style={{ paddingLeft: pad.paddingLeft + 26 }}>No folders inside</p>
                ) : null}
              </div>
            );
            // Earlier folders come between the opened one and the project folder.
            return own && earlierList ? [earlierList, view] : view;
          })}
        </div>
        <div className="comp-agent-chat-folders__foot flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-2.5">
          <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" className="comp-agent-chat-folders__use" disabled={!visible} onClick={() => void choose(selected)}>Use this folder</Button>
        </div>
      </Modal>
      <Modal open={asking !== null} onClose={() => asking?.answer(false)} aria-label="Trust this folder?" maxWidth={420}
        className="comp-agent-chat-trust flex flex-col gap-3 p-4">
        <h2 className="comp-agent-chat-trust__title text-base font-semibold">Trust this folder?</h2>
        <p className="comp-agent-chat-trust__path wrap-anywhere font-medium">{asking?.path}</p>
        <p className="comp-agent-chat-trust__text opacity-80">Agents can read, change and run files here, and follow instructions they find in it.</p>
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Button variant="ghost" size="sm" onClick={() => asking?.answer(false)}>Cancel</Button>
          <Button size="sm" className="comp-agent-chat-trust__yes max-w-full min-w-0" autoFocus onClick={() => asking?.answer(true)}><span className="truncate">Trust folder</span></Button>
        </div>
      </Modal>
    </>
  );
}
