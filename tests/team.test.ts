import { expect, it } from "vitest";
import type { AgentCall } from "../page/acp/calls.js";
import { chooseText, judgeText, lastStep, readChoice, readJudgement, started, teamMove, usablePlans, type Plan, type TeamMove, type TeamRun } from "../page/acp/team.js";

const plan: Plan = { id: "p1", name: "Build", when: "New work", steps: [{ name: "Make", agents: [{ agent: "kai", part: "Build it" }], readings: 0 }, { name: "Check", agents: [{ agent: "noor", part: "Holes" }, { agent: "kai", part: "Gaps" }], readings: 1 }], runs: [{ for: "PDF", steps: [{ leader: "useful", good: true }, { leader: "", good: false }] }] };
const run = (over: Partial<TeamRun> = {}): TeamRun => ({ token: "t", team: "r/t", name: "Feature team", leader: "r/mira", members: [{ id: "mira", name: "Mira", role: null }, { id: "kai", name: "Kai", role: "Builds" }, { id: "noor", name: "Noor", role: null }], plans: [plan], phase: "choose", ...over });
let n = 0;
const call = (team: TeamRun, over: Partial<AgentCall>): AgentCall => ({ id: String(++n), groupId: "g", parentChatId: "p", chatId: "k", text: "Add a PDF export", state: "reported", report: "r", createdAt: n, stage: 1, readings: 0, step: 0, agent: "r/mira", team, ...over });
const move = (m: TeamMove) => { if (m.do !== "advance") throw new Error(m.do); return m; };
const json = (v: unknown) => `It fits.\n\`\`\`json\n${JSON.stringify(v)}\n\`\`\``;

it("the leader is told the team, its plans and how they went, and answers with a choice", () => {
  const text = chooseText("Add a PDF export", run());
  for (const part of ["kai: Kai, Builds", 'id "p1", "Build". When: New work', "Make: useful, the person found it good; Check: the person found it not good", "Add a PDF export"]) expect(text).toContain(part);
  expect(readChoice(json({ plan: "p1" }), run())).toMatchObject({ isNew: false, why: "It fits.", plan: { id: "p1" } });
  expect(readChoice('Because.\n{"plan":"p1"}', run())).toMatchObject({ why: "Because." });
  const made = readChoice(json({ new: { name: "Move data", steps: [{ name: "Copy", agents: [{ agent: "Kai", part: "Copy" }], readings: 2 }] } }), run());
  expect(made).toMatchObject({ isNew: true, plan: { name: "Move data", when: "", steps: [{ agents: [{ agent: "kai", part: "Copy" }], readings: 0 }] } });
  for (const bad of ["I like plan one.", json({ plan: "p9" }), json({ new: { steps: [] } }), json({ new: { steps: [{ agents: [{ agent: "sol" }] }] } }), json({ new: { steps: [{ agents: [{ agent: "kai" }, { agent: "Kai" }] }] } }), json({ new: { steps: Array(9).fill({ agents: [{ agent: "kai" }] }) } }), "```json\n{broken\n```"]) expect(readChoice(bad, run()), bad).toHaveProperty("problem");
});

it("a saved plan starts at once; a new one waits for the person; a bad answer is asked for once more", () => {
  const first = move(teamMove([call(run(), { report: json({ plan: "p1" }) })]));
  expect(first).toMatchObject({ step: 1, run: { phase: "steps", why: "It fits." } });
  expect(first.calls).toEqual([{ agent: "r/kai", readings: 0, request: expect.stringContaining("Your part: Build it") }]);
  expect(first.calls[0]!.request).not.toContain("step before");
  const made = move(teamMove([call(run(), { report: json({ new: { name: "Move", steps: [{ agents: [{ agent: "kai" }] }] } }) })]));
  expect(made).toMatchObject({ calls: [], run: { phase: "confirm", isNew: true } });
  const waits = [call({ ...run(), ...made.run }, { report: "x" })];
  expect(teamMove(waits).do).toBe("person");
  expect(move(started(waits, made.run.plan!, true)).calls).toHaveLength(1);
  const again = move(teamMove([call(run(), { report: "hm" })]));
  expect(again.calls[0]!.request).toContain("could not be used");
  const given = { ...run(), ...again.run };
  expect(move(teamMove([call(given, { report: "hm" }), call(given, { report: "hm" })]))).toMatchObject({ calls: [], run: { phase: "confirm" } });
  expect(move(teamMove([call(run(), { state: "failed", report: "no provider" })])).run).toMatchObject({ phase: "confirm", problem: "no provider" });
});

it("each step gets the answers before it, reads as asked, and the leader judges at the end", () => {
  const at = run({ phase: "steps", plan });
  const lead = call(at, {}), kai = call(at, { step: 1, agent: "r/kai", report: "Built." });
  const second = move(teamMove([lead, kai]));
  expect(second.calls.map((c) => [c.agent, c.readings])).toEqual([["r/noor", 1], ["r/kai", 1]]);
  expect(second.calls[0]!.request).toContain("--- Kai ---\nBuilt.\n--- end of Kai ---");
  expect(second.calls[0]!.request).toContain("At the same time, in the same folder: Kai (Gaps)");
  const check = [call(at, { step: 2, agent: "r/noor", readings: 1, chatId: "n" }), call(at, { step: 2, agent: "r/kai", readings: 1 })];
  expect(teamMove([lead, kai, ...check]).do).toBe("read");
  expect(move(teamMove([lead, kai, ...check], true)).run.phase).toBe("judge");
  const read = [call(at, { step: 2, stage: 2, agent: "r/noor", readings: 1, chatId: "n", report: "One hole." }), call(at, { step: 2, stage: 2, agent: "r/kai", readings: 1, state: "stopped" })];
  const judge = move(teamMove([lead, kai, ...check, ...read]));
  expect(judge).toMatchObject({ step: 3, calls: [{ agent: "r/mira" }] });
  expect(judge.calls[0]!.request).toContain("One hole.");
  // A step nobody answered ends the plan.
  expect(move(teamMove([lead, call(at, { step: 1, agent: "r/kai", state: "failed" })])).run.phase).toBe("judge");
  const last = { ...at, phase: "judge" as const };
  const done = move(teamMove([call(last, { step: 3, report: `The export works.\n${json({ steps: ["good", "late"] }).slice(9)}` })]));
  expect(done.run).toMatchObject({ phase: "done", result: "The export works.", judged: ["good", "late"], good: [null, null] });
  expect(teamMove([call({ ...run(), ...done.run }, {})]).do).toBe("send");
  expect(teamMove([call({ ...run(), ...done.run }, { decider: "person" })]).do).toBe("person");
  expect(teamMove([call(at, { held: true })]).do).toBe("over");
  expect(judgeText("x", at, [lead])).toContain("Nobody answered, or it was not reached.");
  expect(readJudgement("Just words", 2)).toEqual({ result: "Just words", judged: ["", ""] });
});

it("a step without agents is passed over, wherever it stands", () => {
  const nobody = { name: "Later", agents: [], readings: 0 }, [make, check] = plan.steps;
  const gaps: Plan = { ...plan, steps: [nobody, make!, nobody, check!, nobody] };
  const chosen = run({ plans: [gaps] });
  expect(move(teamMove([call(chosen, { report: json({ plan: "p1" }) })]))).toMatchObject({ step: 2, calls: [{ agent: "r/kai" }] });
  expect(move(started([call(chosen, {})], gaps, false))).toMatchObject({ step: 2, calls: [{ agent: "r/kai" }] });
  const at = run({ phase: "steps", plan: gaps }), kai = call(at, { step: 2, agent: "r/kai", report: "Built." });
  const next = move(teamMove([call(at, {}), kai]));
  expect(next).toMatchObject({ step: 4, calls: [{ agent: "r/noor" }, { agent: "r/kai" }] });
  expect(next.calls[0]!.request).toContain("Built.");
  const noor = call(at, { step: 4, agent: "r/noor", report: "One hole." });
  expect(move(teamMove([call(at, {}), kai, noor]))).toMatchObject({ step: 6, run: { phase: "judge" }, calls: [{ agent: "r/mira" }] });
  // What is thought of a step stays with it: the plan keeps its steps, and an agent that is gone takes no part.
  expect(usablePlans([gaps, { ...plan, steps: [nobody] }], run().members.filter((m) => m.id !== "noor"))).toMatchObject([{ steps: [{ agents: [] }, { name: "Make" }, { agents: [] }, { agents: [{ agent: "kai" }] }, { agents: [] }] }]);
  expect(lastStep(gaps)).toBe(4);
  expect(lastStep(undefined)).toBe(0);
});
