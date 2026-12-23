import { expect, it } from "vitest";
import { calledAgents } from "../page/acp/calls.js";
import { calledBy, unclearNames } from "../page/acp/names.js";

const rows = calledBy([{ id: "a/kai", name: "Kai", resourceName: "Agents" }, { id: "b/kai", name: "kai", resourceName: "Client work" }, { id: "a/mira", name: "Mira", resourceName: "Agents" }]);
const called = (text: string) => calledAgents(text, rows).map((a) => a.id);

it("a name says its Resource only when two agents have it", () => {
  expect(rows.map((a) => a.name)).toEqual(["Kai (Agents)", "kai (Client work)", "Mira"]);
  expect(called("@Kai (Client work) and @Mira, look")).toEqual(["b/kai", "a/mira"]);
  expect(unclearNames("@Kai (Client work) and @Mira, look", rows)).toBeNull();
  expect(unclearNames("tell @Mira about Kai", rows)).toBeNull();
});

it("the short name of two agents calls neither, and says so", () => {
  expect(called("@Kai is it ready?")).toEqual([]);
  expect(unclearNames("@Kai is it ready?", rows)).toBe("Two agents are named Kai. Write which one: @Kai (Agents) or @kai (Client work).");
});

it("two of one name in one Resource are told apart by a number", () => {
  expect(calledBy([{ name: "Kai", resourceName: "Agents" }, { name: "Kai", resourceName: "Agents" }]).map((a) => a.name)).toEqual(["Kai (Agents)", "Kai (Agents 2)"]);
});
