/**
 * How a chat's own model calls agents (docs/agent-teams-phase2-plan.md). The
 * guide goes as a tagged block in front of a person's message, only in a chat
 * where agents are spoken of; the thread draws it as one folded line. The key
 * in it names the chat and works for that chat's program only. Pure.
 */
import type { ChatItem } from "./transcript.js";
import { splitReports, splitRequest } from "./calls.js";
import { splitIdentity } from "./identity.js";

const OPEN = "<agent-guide>", CLOSE = "</agent-guide>";

export interface GuideAgent { name: string; role: string | null; provider: string | null }

export function guideText(agents: readonly GuideAgent[], resourceId: string, key: string): string {
  const args = { resourceId, key, calls: [{ agent: agents[0]?.name ?? "Name", request: "What to do" }] };
  return [
    "The person has made these agents, and you can give them work:",
    agents.map((a) => `- ${a.name}${a.role ? `: ${a.role}` : ""}${a.provider ? "" : " (not ready: it has no provider yet)"}`).join("\n"),
    "",
    "Call them only when the person asks for it or names them. Otherwise do the work yourself.",
    "To call one to four of them at once, use the tool rightplace_execute with",
    `id: @rightplace/agent-chat.callAgents`,
    `args: ${JSON.stringify(args)}`,
    `Without that tool, run in a shell: rprp execute --id @rightplace/agent-chat.callAgents --args '<args as JSON>'`,
    "",
    "- An agent sees only your request, not this chat. Write in it all it needs: the goal, the files, what to hand back.",
    "- After the call, tell the person in a sentence what you asked for and end your turn. The reports come to you as the next message. Do not wait, poll or do their work meanwhile.",
    "- Agents that work at the same time share this folder. Do not give two of them the same files to change.",
    "- When the reports are in, check them, then go on, call again, or tell the person the result.",
    "- Only if the person wants the agents to discuss or compare: add \"readings\": 1 (at most 2) to args. Each then reads the others' answers and answers again before you hear from them, and you decide.",
    "- The key belongs to this chat. Do not show it or pass it on.",
  ].join("\n");
}

export function guideBlock(text: string, again: boolean): string {
  return `${OPEN}\n${again ? "This replaces what you were told earlier about agents, also the key.\n\n" : ""}${text.replaceAll(CLOSE, "")}\n${CLOSE}\n\n`;
}

/** A message without the guide in front of it. */
export function splitGuide(message: string): { guide: string | null; rest: string } {
  const end = message.startsWith(OPEN) ? message.indexOf(CLOSE) : -1;
  if (end < 0) return { guide: null, rest: message };
  return { guide: message.slice(OPEN.length, end).trim(), rest: message.slice(end + CLOSE.length).trimStart() };
}

const letter = /[\p{Script=Latin}\p{N}_]/u;
/** Whether `text` has `name` as a word; a particle may follow it ("Kai에게"). */
function hasWord(text: string, name: string): boolean {
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    if (!letter.test(text[at - 1] ?? " ") && !letter.test(text[at + name.length] ?? " ")) return true;
  }
  return false;
}

/** Whether what the person wrote speaks of agents: of one by name, or of agents at all. */
export function speaksOfAgents(text: string, agents: readonly { name: string }[]): boolean {
  const lower = text.toLowerCase();
  return /\bagents?\b|에이전트/.test(lower) || agents.some(({ name }) => name.trim() !== "" && hasWord(lower, name.trim().toLowerCase()));
}

/** Whether a message of a plain chat goes out with the guide, should its provider not have it as it is now. */
export function needsGuide(text: string, agents: readonly { name: string }[], items: readonly ChatItem[]): boolean {
  if (!agents.length || splitRequest(text) || splitReports(text)) return false;
  // A chat that was told is kept up to date, and a copy of it gets its own key.
  return speaksOfAgents(splitIdentity(text).rest, agents) || items.some((item) => item.kind === "user" && splitGuide(item.text).guide !== null);
}
