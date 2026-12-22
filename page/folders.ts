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

const TRUSTED_KEY = "agent-chat.trustedFolders";

/** Kept with the Resource's view state on this computer. Without a store every folder is asked about again. */
export function folderTrust(store: { get<T>(key: string): Promise<T | null | undefined>; set(key: string, value: unknown): Promise<unknown> } | undefined): FolderTrust {
  const read = async (): Promise<string[]> => {
    const saved = await store?.get<unknown>(TRUSTED_KEY).catch(() => null);
    return Array.isArray(saved) ? saved.filter((path): path is string => typeof path === "string") : [];
  };
  return {
    has: async (folder) => (await read()).some((top) => within(folder, top)),
    add: async (folder) => {
      const kept = (await read()).filter((top) => !within(top, folder));
      await store?.set(TRUSTED_KEY, [...kept, folder]).catch(() => {});
    },
  };
}
