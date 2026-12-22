/**
 * A chat's folder is either inside the project ("" for the project folder,
 * else relative to it) or, when the person chose it in the system's folder
 * dialog, an absolute path outside it. Core admits an absolute folder only
 * for an Applet granted `fs:local:read`.
 */
export function isOutside(folder: string | null | undefined): boolean {
  return !!folder && (/^[\\/]/.test(folder) || /^[A-Za-z]:[\\/]/.test(folder));
}

/** `picked` as a chat folder: relative when it is the project folder or inside it. */
export function chatFolder(picked: string, projectRoot: string | null): string {
  const clean = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!projectRoot) return picked;
  const [root, path] = [clean(projectRoot), clean(picked)];
  if (path === root) return "";
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : picked;
}

/** The project folder, from a provider's reported folder `cwd` and the chat folder it was started in. */
export function projectRootFrom(cwd: string, folder: string): string | null {
  if (isOutside(folder)) return null;
  const path = cwd.replace(/[\\/]+$/, "");
  if (!folder) return path;
  const tail = `/${folder}`;
  return path.replace(/\\/g, "/").endsWith(tail) ? path.slice(0, -tail.length) : null;
}

/** What to show when the folder dialog was refused or failed. */
export function pickError(cause: unknown): string {
  const text = String(cause instanceof Error ? cause.message : cause);
  return text.includes("fs:local:read")
    ? "Agent Chat has no permission for folders outside the project. Turn on \"read files on this computer\" in the Permissions of Agent Chat, in Applets."
    : text;
}

/** The start error to show. A Core from before folders outside the project refuses every absolute folder in its own words. */
export function startError(cause: unknown, folder: string | null): unknown {
  const text = String(cause instanceof Error ? cause.message : cause);
  if (!isOutside(folder)) return cause;
  if (text.includes("must be a relative path inside its root"))
    return new Error("This version of RightPlace can't run a provider in a folder outside the project. Update RightPlace, or choose a folder in the project.");
  return text.includes("fs:local:read") ? new Error(pickError(cause)) : cause;
}

/** The last part of a folder path, on any system. */
export function folderName(folder: string): string {
  return folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;
}

/** `child` inside `folder`, with the separator the path already uses. */
export function joinFolder(folder: string, child: string): string {
  if (!folder) return child;
  const separator = isOutside(folder) && folder.includes("\\") ? "\\" : "/";
  return /[\\/]$/.test(folder) ? folder + child : folder + separator + child;
}

/** Whether `folder` is `top` or inside it; both absolute. */
export function within(folder: string, top: string): boolean {
  const clean = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");
  return clean(folder) === clean(top) || clean(folder).startsWith(`${clean(top)}/`);
}

/** The folders above `folder` down from `top` ("" is the project folder), `top` included, `folder` not. */
export function parentFolders(folder: string, top: string): string[] {
  const parents: string[] = [];
  let at = folder;
  while (at !== top && at) {
    const cut = Math.max(at.lastIndexOf("/"), at.lastIndexOf("\\"));
    at = cut <= 0 ? top : at.slice(0, cut);
    if (at.length < top.length) at = top;
    parents.unshift(at);
  }
  return parents;
}

/** What to show in place of a folder's contents. A Core without `localFs.readDir` cannot list a folder outside the project. */
export function listError(cause: unknown, folder: string): string {
  const text = String(cause instanceof Error ? cause.message : cause);
  if (isOutside(folder) && text.includes("localFs.readDir")) return "Update RightPlace to see the folders in here.";
  return isOutside(folder) ? pickError(cause) : text;
}

/** The folders outside the project the person trusts; a folder in a trusted one is trusted too. */
export interface FolderTrust {
  has: (folder: string) => Promise<boolean>;
  add: (folder: string) => Promise<void>;
}

/** A folder outside the project that was opened here: how often, and when last (ms). */
export interface RecentFolder { path: string; count: number; at: number }

export interface FolderMemory extends FolderTrust {
  /** The folders opened most and latest, first ones first. */
  recent: () => Promise<RecentFolder[]>;
  /** A folder was opened (`used`: a chat was given it, which counts). */
  opened: (folder: string, used?: boolean) => Promise<void>;
  forget: (folder: string) => Promise<void>;
}

const TRUSTED_KEY = "trustedFolders";
const RECENT_KEY = "recentFolders";
const MAX_RECENT = 30;
const DAY = 86_400_000;

/** Often and lately: a folder's count is worth half after a week, a third after two. */
export function rankFolders(folders: readonly RecentFolder[], now = Date.now()): RecentFolder[] {
  const worth = (f: RecentFolder) => f.count / (1 + Math.max(0, now - f.at) / (7 * DAY));
  return [...folders].sort((a, b) => worth(b) - worth(a) || b.at - a.at);
}

/** Core's state of the whole Applet: every Agent Chat on this computer, in `appcache.db`, never synced. */
export interface AppletStore {
  get(args: { scopeKey: string }): Promise<string | null>;
  set(args: { scopeKey: string; valueJson: string }): Promise<unknown>;
}

/** What Agent Chat remembers about folders on this computer. Without a store nothing is remembered. */
export function folderMemory(store: AppletStore | undefined): FolderMemory {
  const read = async <T>(key: string, good: (value: unknown) => value is T): Promise<T[]> => {
    try {
      const saved: unknown = JSON.parse((await store?.get({ scopeKey: key })) ?? "[]");
      return Array.isArray(saved) ? saved.filter(good) : [];
    } catch {
      return [];
    }
  };
  const write = async (key: string, value: unknown) => { await store?.set({ scopeKey: key, valueJson: JSON.stringify(value) })?.catch(() => {}); };
  const trusted = () => read(TRUSTED_KEY, (path): path is string => typeof path === "string");
  const recents = () => read(RECENT_KEY, (f): f is RecentFolder => typeof (f as RecentFolder)?.path === "string" && typeof (f as RecentFolder).count === "number" && typeof (f as RecentFolder).at === "number");
  return {
    has: async (folder) => (await trusted()).some((top) => within(folder, top)),
    add: async (folder) => write(TRUSTED_KEY, [...(await trusted()).filter((top) => !within(top, folder)), folder]),
    recent: async () => rankFolders(await recents()),
    opened: async (folder, used = false) => {
      const all = await recents();
      const known = all.find((f) => f.path === folder);
      const next = { path: folder, count: (known?.count ?? 0) + (used || !known ? 1 : 0), at: Date.now() };
      await write(RECENT_KEY, rankFolders([next, ...all.filter((f) => f !== known)]).slice(0, MAX_RECENT));
    },
    forget: async (folder) => write(RECENT_KEY, (await recents()).filter((f) => f.path !== folder)),
  };
}
