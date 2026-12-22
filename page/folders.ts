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
