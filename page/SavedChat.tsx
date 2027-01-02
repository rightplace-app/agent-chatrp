import { useEffect, useState, type ReactNode } from "react";
import { ChatLog, type LogEntry } from "./acp/chatLog.js";
import type { AgentInfo } from "./acp/session.js";
import type { ChatItem } from "./acp/transcript.js";
import type { ResolveImage } from "./remoteImages.js";
import { Thread } from "./Thread.js";

type ReadChat = (method: "readChat", params: { id: string; after: number }) => Promise<unknown>;

/**
 * A saved chat whose provider is not offered: what was said, from Core's
 * journal, and `children` below it in place of the message box. It starts no
 * provider and sends nothing.
 */
export function SavedChat({ chatId, provider, call, openLink, resolveImage, children }: {
  chatId: string; provider: AgentInfo; call: ReadChat; openLink: (href: string) => void; resolveImage: ResolveImage | null; children: ReactNode;
}) {
  const [items, setItems] = useState<readonly ChatItem[]>([]);
  const { name } = provider;
  useEffect(() => {
    let live = true;
    setItems([]);
    void (async () => {
      const log = new ChatLog(name);
      for (let more = true; more && live;) {
        const before = log.seq;
        const page = (await call("readChat", { id: chatId, after: before })) as { entries?: LogEntry[]; more?: boolean } | null;
        for (const entry of page?.entries ?? []) log.apply(entry);
        more = page?.more === true && log.seq > before;
      }
      if (live) setItems(log.transcript.items);
    })().catch(() => {}); // What `children` says stands alone then.
    return () => { live = false; };
  }, [chatId, name, call]);
  if (!items.length) return <div className="comp-agent-chat-saved m-auto flex max-w-md flex-col items-center gap-4 p-6 text-center">{children}</div>;
  return (
    <div className="comp-agent-chat-saved comp-agent-chat-saved--read flex min-h-0 flex-1 flex-col">
      <Thread key={chatId} items={items as ChatItem[]} agent={provider} live={false} followKey="saved" openLink={openLink} resolveImage={resolveImage} />
      <div className="comp-agent-chat-saved__notice flex shrink-0 flex-wrap items-center justify-center gap-3 px-4 pt-2 pb-4 text-center">{children}</div>
    </div>
  );
}
