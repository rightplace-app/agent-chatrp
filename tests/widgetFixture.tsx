import { vi } from "vitest";

const A = "@rightplace/agent-chat";
export const CHATS = [
  { id: "c1", name: "Agent Chat", projectId: "p1" },
  { id: "c2", name: "Menu", projectId: "p1" },
  { id: "own", name: "RightPlace Chat", projectId: "default", appOwned: true },
];

/** What RightPlace gives a global widget: no Resource, and everything kept in `kept`. */
export function widgetCtx({ chats = CHATS, agents = [{ id: "claude-code", name: "Claude Code", kind: "agent" }], kept = new Map<string, unknown>() }: { chats?: typeof CHATS; agents?: unknown[]; kept?: Map<string, unknown> } = {}) {
  const asked: { verb: string; resourceId?: string }[] = [];
  const answers: Record<string, unknown> = { listAgents: { agents }, listChats: { chats: [] }, listCalls: { calls: [], used: [] }, gitState: { state: null }, listSavedAgents: { available: true, agents: [], teams: [] } };
  const methods = new Proxy({}, { get: (_t, name) => typeof name !== "string" ? undefined : async (params: { resourceId?: string }) => {
    const verb = name.replace(`${A}.`, "");
    asked.push({ verb, resourceId: params.resourceId });
    return answers[verb] ?? {};
  } });
  const state = new Map<string, string>();
  const updateTab = vi.fn(async () => {}), openExternal = vi.fn(async () => {});
  const list = { now: chats };
  const ctx = {
    resourceId: "", projectId: "", tabPath: "panel/agent-chat-widget", methods,
    events: { on: async () => () => {} },
    sdk: {
      events: { listen: async () => () => {}, emit: async () => {} },
      appletState: { get: async ({ scopeKey }: { scopeKey: string }) => state.get(scopeKey) ?? null, set: async ({ scopeKey, valueJson }: { scopeKey: string; valueJson: string }) => { state.set(scopeKey, valueJson); } },
      viewState: { get: async (key: string) => kept.get(key) ?? null, set: async (key: string, value: unknown) => { kept.set(key, value); }, delete: async (key: string) => { kept.delete(key); } },
      workspaces: { updateTab, setSidebar: async () => false },
      openExternal,
      resources: { listByType: async (type: string) => (type === "rightplace.agent-chat.chats" ? list.now : []), get: async (id: string) => ({ id, origin: id === "own" ? "core/app-resource" : null, configJson: JSON.stringify({ folderPath: `rightplace/agent-chats/${id}` }) }) },
      projects: { list: async () => [{ id: "p1", name: "Bakery" }, { id: "default", name: "My Defaults" }] },
    },
  };
  return { ctx: ctx as never, asked, state, updateTab, openExternal, list };
}
