/**
 * Where the new chats of this Agent Chat start. In one the person added it is
 * the project folder (""). RightPlace also keeps one Agent Chat of its own
 * (`applet.json` `appResource`), which belongs to no project of the person:
 * its chats start in its own folder, never in the folder around it.
 * Design: rightplace-project docs/superpowers/specs/2026-12-28-app-owned-agent-chat-and-widget-design.md.
 */
export interface Home {
  /** Relative to the project folder; "" is the project folder. */
  folder: string;
  /** RightPlace's own Agent Chat. */
  own: boolean;
}

export const PROJECT_HOME: Home = { folder: "", own: false };

/** RightPlace's mark on an item that it made and keeps. */
const OWN_ORIGIN = "core/app-resource";
const AGENTS_TYPE = "rightplace.agent.agents";

interface Resources {
  get?(id: string): Promise<unknown>;
  listByType?(type: string): Promise<unknown>;
}

/** Throws when it cannot be told: a chat must not start in a folder that nobody chose. */
export async function readHome(resources: Resources | undefined, resourceId: string | undefined): Promise<Home> {
  if (!resourceId || !resources?.get) return PROJECT_HOME;
  const resource = (await resources.get(resourceId)) as { origin?: unknown; configJson?: unknown } | null;
  if (resource?.origin !== OWN_ORIGIN) return PROJECT_HOME;
  let folder: unknown;
  try { folder = (JSON.parse(String(resource.configJson)) as { folderPath?: unknown }).folderPath; } catch { /* said below */ }
  if (typeof folder !== "string" || !folder) throw new Error("The folder of this Agent Chat could not be read.");
  return { folder, own: true };
}

/** RightPlace refuses what a page asks before it has read the page's permissions, so a refusal is tried again. */
const TRIES_MS = [500, 1000, 2000];

export async function homeOf(resources: Resources | undefined, resourceId: string | undefined, wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))): Promise<Home> {
  for (const ms of TRIES_MS) {
    try { return await readHome(resources, resourceId); } catch { await wait(ms); }
  }
  return readHome(resources, resourceId);
}

/** Every project that has agents, for RightPlace's own Agent Chat. */
export async function projectsWithAgents(resources: Resources | undefined): Promise<string[]> {
  const listed = (await resources?.listByType?.(AGENTS_TYPE)) as { projectId?: unknown }[] | undefined;
  return [...new Set((listed ?? []).flatMap(({ projectId }) => (typeof projectId === "string" ? [projectId] : [])))];
}
