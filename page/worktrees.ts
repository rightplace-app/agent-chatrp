/**
 * Worktrees as Agent Chat uses them: a chat's folder can be a linked worktree
 * of the project's repository. git holds everything about it, also which chat
 * works there (the lock reason); Agent Chat keeps only the chat's folder.
 * Design: rightplace-project docs/proposals/2026-12-21-agent-chat-composer-queue-git-design.md, section 4.
 */
import type { GitState } from "./git.js";

export interface Worktree { name: string; path: string; branch: string | null; valid: boolean; locked: boolean; lockReason: string | null; changedFiles: number; untrackedFiles: number }

type Call = (verb: string, params: Record<string, unknown>) => Promise<unknown>;

const LOCK = "RightPlace Agent Chat: ";
export const lockReason = (title: string) => `${LOCK}${title.replace(/\s+/g, " ").trim().slice(0, 80) || "a chat"}`;
export const madeByAgentChat = (worktree: Worktree) => worktree.lockReason?.startsWith(LOCK) === true;

/** Where the repository is: its folder, or the project's own. */
export function placeOf(git: GitState, projectId: string | null): Record<string, unknown> {
  return git.repository ? { folder: git.repository } : { projectId };
}

/** The repository's worktrees; null when this RightPlace has no worktrees yet. */
export async function listWorktrees(call: Call, place: Record<string, unknown>): Promise<Worktree[] | null> {
  const result = (await call("listWorktrees", place).catch(() => null)) as { worktrees?: Worktree[] } | null;
  return result?.worktrees ?? null;
}

/** A folder name from the first message: "Fix the login" is `fix-the-login-k3f9`. */
export function worktreeName(message: string, random = Math.random().toString(36).slice(2, 6).padEnd(4, "0")): string {
  const words = message.split("\n").find((line) => line.trim()) ?? "";
  const slug = words.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28).replace(/-+$/, "");
  return `${slug || "chat"}-${random}`;
}

/** `folder` inside the repository `root`, moved to the worktree at `path`. */
export function insideWorktree(path: string, root: string, folder: string | null): string {
  const clean = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!root || !folder || !clean(folder).startsWith(`${clean(root)}/`)) return path;
  const separator = path.includes("\\") ? "\\" : "/";
  return [path, ...clean(folder).slice(clean(root).length + 1).split("/")].join(separator);
}

/** The worktree that holds a chat's folder. */
export function worktreeAt(worktrees: Worktree[], folder: string): Worktree | null {
  const clean = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "");
  return worktrees.find((w) => clean(folder) === clean(w.path) || clean(folder).startsWith(`${clean(w.path)}/`)) ?? null;
}
