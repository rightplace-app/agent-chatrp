import type { AppletStore } from "../folders.js";

/** A hidden copy of a chat that was asked something: its key here and its conversation at the provider. */
export interface AskCopy { key: string; sessionId: string | null; at: number }

/** An older one was left behind: its window closed before the copy was removed. Younger ones may still be asked by another window. */
export const LEFT_BEHIND_MS = 5 * 60_000;

/** The copies that exist now, remembered on this computer so that one left behind is removed the next time. */
export function askCopies(store: AppletStore | undefined, provider: string) {
  const scopeKey = `askCopies:${provider}`;
  const all = async (): Promise<AskCopy[]> => {
    try {
      const saved: unknown = JSON.parse((await store?.get({ scopeKey })) ?? "[]");
      return Array.isArray(saved) ? saved.filter((c): c is AskCopy => typeof c?.key === "string" && typeof c.at === "number") : [];
    } catch {
      return [];
    }
  };
  const save = async (copies: AskCopy[]) => { await store?.set({ scopeKey, valueJson: JSON.stringify(copies) }); };
  return {
    remember: async (copy: AskCopy) => save([...(await all()).filter((c) => c.key !== copy.key), copy]),
    forget: async (key: string) => save((await all()).filter((c) => c.key !== key)),
    leftBehind: async (now = Date.now()) => (await all()).filter((c) => now - c.at > LEFT_BEHIND_MS),
  };
}
