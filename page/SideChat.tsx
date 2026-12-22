import type { ReactNode } from "react";
import { MessageSquarePlus, X } from "lucide-react";
import { Button } from "@rightplace/ui";
import type { ChatItem } from "./acp/transcript.js";

/** What was said in the side chat itself: the copied conversation before it is not shown again. */
export function sideItems(items: ChatItem[], ready: boolean): ChatItem[] {
  if (!ready) return [];
  // A replayed message has no time; one sent here has.
  const from = items.findIndex((item) => item.kind === "user" && item.at !== undefined);
  return from < 0 ? items.filter((item) => item.kind === "notice") : items.slice(from);
}

/** A copy of the chat beside it: questions there leave the chat as it is. */
export function SideChat({ onKeep, onClose, children }: { onKeep?: () => void; onClose: () => void; children: ReactNode }) {
  return (
    <aside className="comp-agent-chat-side absolute inset-0 z-20 flex min-w-0 flex-col bg-background @4xl:static @4xl:w-[26rem] @4xl:max-w-[45%] @4xl:shrink-0 @4xl:border-l @4xl:border-border" aria-label="Side chat">
      <div className="comp-agent-chat-side__bar flex shrink-0 items-center gap-1 border-b border-border/40 pr-2 pl-4" style={{ height: "var(--toolbar-height)" }}>
        <span className="comp-agent-chat-side__title mr-auto min-w-0 truncate font-medium">Side chat</span>
        {onKeep && (
          <Button variant="ghost" size="sm" className="comp-agent-chat-side__keep h-6 min-w-0 gap-1.5" title="Keep as a chat of its own" onClick={onKeep}>
            <MessageSquarePlus size={14} className="shrink-0" /><span className="truncate">Keep</span>
          </Button>
        )}
        <button type="button" className="comp-agent-chat-side__close flex size-6 shrink-0 items-center justify-center rounded hover:bg-foreground/5" aria-label="Close side chat" title="Close side chat" onClick={onClose}>
          <X size={15} />
        </button>
      </div>
      {children}
    </aside>
  );
}
