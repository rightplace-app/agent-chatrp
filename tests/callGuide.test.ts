import { expect, it } from "vitest";
import { guideBlock, guideText, needsGuide, speaksOfAgents, splitGuide } from "../page/acp/callGuide.js";
import { goesOn, plainPrompt, reportMessage, requestText, splitReports, type AgentCall } from "../page/acp/calls.js";

const agents = [{ name: "Kai", role: "Builds", provider: "x" }, { name: "Mira", role: null, provider: null }];

it("agents are spoken of by name or as agents, not inside another word", () => {
  for (const text of ["Kai에게 맡겨", "ask kai, please", "에이전트들한테 나눠 줘", "use the agents"]) expect(speaksOfAgents(text, agents), text).toBe(true);
  for (const text of ["Kaizen", "an agency", "fix it", "user_agent_kaix"]) expect(speaksOfAgents(text, agents), text).toBe(false);
});

it("the guide stays apart from what the person wrote", () => {
  const text = guideText(agents, "res", "k1");
  expect(text).toContain('{"resourceId":"res","key":"k1","calls":[{"agent":"Kai","request":"What to do"}]}');
  expect(text).toContain("- Mira (not ready: it has no provider yet)");
  const message = guideBlock(text, false) + "ask Kai";
  expect(splitGuide(message)).toEqual({ guide: text, rest: "ask Kai" });
  expect(plainPrompt(message)).toBe("ask Kai");
});

it("only a person's message carries it, and a chat that was told is kept up to date", () => {
  expect(needsGuide("ask Kai", agents, [])).toBe(true);
  expect(needsGuide("ask Kai", [], [])).toBe(false);
  expect(needsGuide(requestText("c", "chat", "ask Kai"), agents, [])).toBe(false);
  expect(needsGuide(reportMessage("@Kai go", [{ name: "Kai", chatId: "k", state: "reported", text: "x" }]), agents, [])).toBe(false);
  expect(needsGuide("again", agents, [])).toBe(false);
  expect(needsGuide("again", agents, [{ kind: "user", id: "1", text: guideBlock("g", false) + "ask Kai" } as never])).toBe(true);
});

it("reports of calls the model made have no message of the person", () => {
  const message = reportMessage("", [{ name: "Kai", chatId: "k", state: "reported", text: "Done" }, { name: "Mira", chatId: "m", state: "failed", text: "No" }]);
  expect(splitReports(message)).toEqual({ text: "", reports: [{ name: "Kai", chatId: "k", state: "reported", text: "Done" }, { name: "Mira", chatId: "m", state: "failed", text: "No" }] });
  expect(plainPrompt(message)).toBe("Reports from Kai, Mira");
});

it("what goes on: all have ended, and one answered or the model asked; nothing after Stop all", () => {
  const call = (over: Partial<AgentCall>): AgentCall => ({ id: "1", groupId: "g", parentChatId: "p", chatId: "k", text: "", state: "reported", report: null, createdAt: 0, ...over });
  expect(goesOn([call({}), call({ state: "failed" })])).toBe(true);
  expect(goesOn([call({}), call({ state: "starting" })])).toBe(false);
  expect(goesOn([call({ state: "failed" })])).toBe(false);
  expect(goesOn([call({ state: "failed", madeBy: "chat" })])).toBe(true);
  expect(goesOn([call({ held: true })])).toBe(false);
});
