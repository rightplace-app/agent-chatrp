import type { AppletCtx } from "@rightplace/applet-sdk/v2";

/** The Agents Applet's data type: an agent's address, never what it is (that is read when it is called). */
export const AGENT_TYPE = "@rightplace/agent:agent";

/** Makes an element take agents; answers what undoes it. */
export type AgentDrop = (el: HTMLElement, handlers: { onOver(over: boolean): void; onAgent(name: string): void }) => () => void;

/**
 * Agents handed over by data type (`ctx.sdk.dataTypes`). RightPlace has checked
 * the item; which agent it is comes from this project's own list, by its address.
 */
export function agentDrop(ctx: AppletCtx, find: (address: string) => Promise<{ name: string } | null>, onProblem: (text: string) => void): AgentDrop | undefined {
  const types = ctx.sdk.dataTypes;
  if (!types) return undefined;
  return (el, { onOver, onAgent }) => {
    let live = true;
    let remove = () => {};
    try {
      remove = types.dropTarget(el, {
        types: [AGENT_TYPE],
        onOver,
        onDrop: ({ items }) => {
          onOver(false);
          void (async () => {
            for (const { value } of items) {
              const { resourceId, agentId, name } = (value ?? {}) as { resourceId?: unknown; agentId?: unknown; name?: unknown };
              const agent = typeof resourceId === "string" && typeof agentId === "string" ? await find(`${resourceId}/${agentId}`) : null;
              if (!live) return;
              if (agent) onAgent(agent.name);
              else onProblem(`${typeof name === "string" && name ? name.slice(0, 60) : "This agent"} is not in this chat's project.`);
            }
          })();
        },
      });
    } catch {
      // "Receive items" is not allowed for Agent Chat: the box takes no agents.
    }
    return () => { live = false; remove(); };
  };
}
