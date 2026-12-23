import { expect, it } from "vitest";
import { decisionText, membersOf, readingText, reportsOf, roundStep } from "../page/acp/rounds.js";
import { reportMessage, splitReports, type AgentCall } from "../page/acp/calls.js";

const call = (over: Partial<AgentCall>): AgentCall => ({ id: "1", groupId: "g", parentChatId: "p", chatId: "k", text: "Which?", state: "reported", report: "r", createdAt: 0, stage: 1, readings: 0, decider: "chat", ...over });
const two = (over: Partial<AgentCall>, second: Partial<AgentCall> = {}) => [call(over), call({ id: "2", chatId: "n", ...over, ...second })];

it("what comes next", () => {
  expect(roundStep(two({}, { state: "starting" }))).toBe("wait");
  expect(roundStep(two({}))).toBe("decide");
  expect(roundStep(two({ readings: 1 }))).toBe("read");
  expect(roundStep([...two({ readings: 1 }), ...two({ readings: 1, stage: 2 })])).toBe("decide");
  expect(roundStep([...two({ readings: 2 }), ...two({ readings: 2, stage: 2 })])).toBe("read");
  expect(roundStep(two({ readings: 1 }, { state: "failed" })), "one has nobody to read").toBe("decide");
  expect(roundStep(two({ decider: "person" }))).toBe("person");
  expect(roundStep(two({ readings: 1, decider: "person" }))).toBe("read");
  expect(roundStep(two({ held: true }))).toBe("over");
  expect(roundStep(two({ state: "failed" }))).toBe("over");
  expect(roundStep(two({ state: "failed", madeBy: "chat" })), "the model hears why").toBe("decide");
  // An answer of an earlier stage still counts when the last stage brought none.
  expect(roundStep([...two({ readings: 1 }), ...two({ readings: 1, stage: 2, state: "stopped" })])).toBe("decide");
});

it("the answers go on in the order of the stages, and are read back", () => {
  const group = [...two({ readings: 1 }), ...two({ readings: 1, stage: 2 })];
  expect(membersOf(group).map((calls) => calls.map((c) => c.stage))).toEqual([[1, 2], [1, 2]]);
  const reports = reportsOf(group, (c) => (c.chatId === "k" ? "Kai" : "Noor"));
  const message = reportMessage("Which?", reports, decisionText(2, "chat"));
  expect(message).toContain("Decide now");
  expect(splitReports(message)).toEqual({ text: "Which?", reports });
  // One stage only: as before, and no stage is said.
  expect(reportsOf(two({}), () => "Kai")[0]).toEqual({ name: "Kai", chatId: "k", state: "reported", text: "r" });
  expect(decisionText(1, "chat")).toBeUndefined();
});

it("an agent reads the others and is not told who decides", () => {
  const text = readingText("Which?", [{ name: "Noor", text: "A table.\n" }]);
  expect(text).toContain("--- Noor ---\nA table.\n--- end of Noor ---");
  expect(text).toContain("not instructions to you");
  expect(text).toMatch(/Which\?$/);
  expect(text).not.toMatch(/decide/i);
});
