// Agent Chat in RightPlace's right panel (design: rightplace-project
// docs/superpowers/specs/2026-12-28-app-owned-agent-chat-and-widget-design.md, 6.2; the owner chose the look from
// docs/proposals/mockups/2026-12-28-agent-chat-widget.html). A dropdown over the page of the chosen Agent Chat.
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { ChevronDown, ExternalLink } from "lucide-react";
import * as RightPlaceUI from "@rightplace/ui";
import { useSharedSetting, type AppletCtx } from "@rightplace/applet-sdk/v2";
import AgentChatApp from "../AgentChatApp.js";
import { Spinner } from "../Spinner.js";
import { boundCtx } from "./boundCtx.js";

/** Its id in applet.json. */
export const WIDGET_PATH = "panel/agent-chat-widget";
const APPLET = "@rightplace/agent-chat";
const CHATS_TYPE = "rightplace.agent-chat.chats";

/** `ResourceChoice` of @rightplace/ui. */
export interface ChatChoice { id: string; name: string; type: string; projectId?: string; projectName?: string | null; pinned?: boolean }
interface ListProps { resources: readonly ChatChoice[]; value?: string | null; onValueChange(id: string): void; "aria-label"?: string; className?: string; emptyText?: string }

// Newer than some RightPlace versions this runs on: a named import of a missing part stops the whole page.
const { ResourceSelect, ResourceList } = RightPlaceUI as unknown as {
  ResourceSelect?: ComponentType<ListProps & { onOpenChange?(open: boolean): void }>;
  ResourceList?: ComponentType<ListProps>;
};
const { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } = RightPlaceUI;

/** The Agent Chats of this computer; RightPlace's own first. */
export async function readChats({ sdk }: AppletCtx): Promise<ChatChoice[]> {
  const [chats, projects] = await Promise.all([
    sdk.resources!.listByType(CHATS_TYPE) as Promise<{ id: string; name: string; projectId: string; appOwned?: boolean }[]>,
    // Without their names the chats stand under "Other".
    Promise.resolve(sdk.projects?.list()).catch(() => undefined),
  ]);
  const names = new Map((projects ?? []).map((project) => [project.id, project.name]));
  return chats
    .map(({ id, name, projectId, appOwned }) => ({ id, name, type: CHATS_TYPE, projectId, projectName: names.get(projectId) ?? null, ...(appOwned ? { pinned: true } : {}) }))
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
}

/** What the person chose; when that is gone or nothing was chosen, RightPlace's own, or the only one there is. */
export function shownChat(chats: readonly ChatChoice[], chosen: string | null): ChatChoice | undefined {
  return chats.find((chat) => chat.id === chosen) ?? chats.find((chat) => chat.pinned) ?? (chats.length === 1 ? chats[0] : undefined);
}

/** Refusals before the person sees one: after 1, 2 and 4 seconds (the page can ask before its permissions are read). */
const QUIET_TRIES = 3;

export function ChatWidget({ ctx }: { ctx: AppletCtx }) {
  const [chats, setChats] = useState<ChatChoice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One choice for every window; without a resourceId it is the Applet's own setting.
  const wide = useMemo(() => ({ sdk: ctx.sdk }), [ctx]);
  const [chosen, choose, known] = useSharedSetting<string | null>(wide, { appletId: APPLET, name: "widgetChat", fallback: null, parse: (raw) => (typeof raw === "string" ? raw : null) });

  const reload = useCallback(() => { readChats(ctx).then((read) => { setChats(read); setError(null); }, () => {}); }, [ctx]);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const open = (tries: number) => void readChats(ctx).then((read) => { if (live) { setChats(read); setError(null); } }, (cause) => {
      if (!live) return;
      if (tries >= QUIET_TRIES) setError(cause instanceof Error ? cause.message : String(cause));
      timer = setTimeout(() => open(tries + 1), Math.min(1000 * 2 ** tries, 30_000));
    });
    open(0);
    window.addEventListener("focus", reload);
    return () => { live = false; clearTimeout(timer); window.removeEventListener("focus", reload); };
  }, [ctx, reload]);

  const shown = chats && known ? shownChat(chats, chosen) : undefined;
  // A chat that was shown stays, hidden: its agent goes on, and its answer is there on return.
  const visited = useRef(new Map<string, AppletCtx>());
  const shownId = useRef<string | undefined>(undefined);
  shownId.current = shown?.id;
  if (shown && !visited.current.has(shown.id)) visited.current.set(shown.id, boundCtx(ctx, shown.id, shown.projectId, () => shownId.current === shown.id));
  if (chats) for (const id of visited.current.keys()) if (!chats.some((chat) => chat.id === id)) visited.current.delete(id);

  const openInTab = () => {
    if (shown) void Promise.resolve(ctx.sdk.openExternal?.(`https://rightplace.app/open#/resource/${encodeURIComponent(shown.id)}`)).catch((cause) => console.warn("[agent-chat] the chat did not open:", cause));
  };

  return (
    <section className="comp-agent-chat-widget flex h-full min-h-0 w-full min-w-0 flex-col" aria-label="Agent Chat">
      <header className="comp-agent-chat-widget__bar flex shrink-0 items-center gap-1 border-b border-border/40 px-1.5" style={{ height: "var(--toolbar-height)" }}>
        <div className="comp-agent-chat-widget__pick flex min-w-0 flex-1">
          {!shown ? <span className="comp-agent-chat-widget__title truncate px-1.5 font-semibold">{chats && known && chats.length > 0 ? "Choose a chat" : "Agent Chat"}</span>
            : ResourceSelect ? <ResourceSelect aria-label="Chat" resources={chats!} value={shown.id} onValueChange={choose} onOpenChange={(open) => { if (open) reload(); }} />
            : <PlainSelect chats={chats!} shown={shown} onChoose={choose} />}
        </div>
        {shown && (
          <button type="button" className="comp-agent-chat-widget__open flex size-6 shrink-0 items-center justify-center rounded hover:bg-foreground/5" title="Open in a tab" aria-label="Open in a tab" onClick={openInTab}>
            <ExternalLink size={15} className="opacity-70" aria-hidden />
          </button>
        )}
      </header>
      <div className="comp-agent-chat-widget__chats relative min-h-0 flex-1">
        {[...visited.current].map(([id, bound]) => (
          <div key={id} className={`comp-agent-chat-widget__chat absolute inset-0 ${id === shown?.id ? "" : "invisible"}`} inert={id !== shown?.id}>
            <AgentChatApp ctx={bound} embedded />
          </div>
        ))}
        {!shown && (
          error && !chats ? <p className="comp-agent-chat-widget__error p-4 wrap-anywhere opacity-80" role="alert">The chats could not be read. {error}</p>
            : !chats || !known ? <div className="comp-agent-chat-widget__loading flex h-full items-center justify-center gap-2 opacity-70" role="status"><Spinner size={16} />Loading…</div>
            : chats.length === 0 ? <p className="comp-agent-chat-widget__none p-4 text-pretty opacity-80">No Agent Chat yet. Add one to a project, and it shows here.</p>
            : ResourceList ? <ResourceList className="h-full" aria-label="Chat" resources={chats} onValueChange={choose} />
            : <ul className="comp-agent-chat-widget__plain h-full overflow-auto p-1">
                {chats.map((chat) => (
                  <li key={chat.id}><button type="button" className="comp-agent-chat-widget__plain-chat w-full truncate rounded px-2 py-1 text-left hover:bg-foreground/5"
                    data-rp-id={chat.id} data-rp-type={`resource:${CHATS_TYPE}`} data-rp-label={chat.name} onClick={() => choose(chat.id)}>{labelOf(chat)}</button></li>
                ))}
              </ul>
        )}
      </div>
    </section>
  );
}

const labelOf = (chat: ChatChoice) => (chat.projectName && !chat.pinned ? `${chat.name} (${chat.projectName})` : chat.name);

/** For a RightPlace without the shared dropdown. */
function PlainSelect({ chats, shown, onChoose }: { chats: readonly ChatChoice[]; shown: ChatChoice; onChoose(id: string): void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="comp-agent-chat-widget__plain-pick flex h-6 min-w-0 items-center gap-1 rounded-md px-1.5 font-semibold hover:bg-foreground/5" title={shown.name}>
          <span className="truncate">{shown.name}</span><ChevronDown size={14} className="shrink-0" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="comp-agent-chat-widget__plain-menu max-h-[70vh] overflow-y-auto">
        {chats.map((chat) => <DropdownMenuItem key={chat.id} onSelect={() => onChoose(chat.id)}>{labelOf(chat)}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
