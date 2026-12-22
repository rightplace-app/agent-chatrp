import type { AgentInfo } from "./acp/session.js";

/**
 * RightPlace's own agent for models on this device. A model is not a provider: the provider is the
 * program that does the work, and the model is chosen inside it (owner 2026-12-21). Core still lists
 * every local model as an agent of its own, so the page shows them as this one provider.
 * The name is a working name until the owner chooses it.
 */
export const HARNESS = "RightPlace Agent";

/** The agents as the page shows them: a local model carries the provider's name, and its own as `model`. */
export function shownAgents(agents: AgentInfo[]): AgentInfo[] {
  return agents.map((agent) => (agent.kind === "localModel" ? { ...agent, name: HARNESS, model: agent.name.replace(/-GGUF$/i, ""), icon: "rightplace" } : agent));
}

/** One row of the provider list: an agent, or the harness with the local models it can use. */
export interface Provider { agent: AgentInfo; models: AgentInfo[] }

/** The providers of the picker. The harness stands where its first model stood; its row acts for the chosen model. */
export function providersOf(agents: AgentInfo[], chosenId: string | null | undefined): Provider[] {
  const models = agents.filter((agent) => agent.kind === "localModel");
  const rows: Provider[] = agents.filter((agent) => agent.kind !== "localModel").map((agent) => ({ agent, models: [] }));
  if (models.length) rows.push({ agent: models.find((model) => model.id === chosenId) ?? models[0], models });
  return rows;
}
