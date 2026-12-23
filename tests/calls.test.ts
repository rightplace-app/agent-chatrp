import { describe, expect, it } from "vitest";
import { calledAgents, callOutcome, groupsOf, LOST_MS, reportMessage, requestText, splitReports, splitRequest, takeNotes, type CallFacts } from "../page/acp/calls.js";
import { identityBlock, identityText, notesThatFit, splitIdentity, systemPromptParams, textHash, type SavedAgent } from "../page/acp/identity.js";
import type { ChatItem } from "../page/acp/transcript.js";

const agent: SavedAgent = {
  resourceId: "a", name: "Mira", role: "Plans the work.", color: "#000", provider: "claude-code", model: null, mode: null, worktree: false,
  instructions: "Be brief.", notes: ["Tests run with pnpm test."], deviceNotes: [{ text: "Staging is inv_stage." }],
  skills: [{ name: "Review", description: "How we review", path: "/p/SKILL.md" }, { name: "Lost", description: "", path: null }],
};

describe("identity", () => {
  it("says who the agent is, with its skills and both kinds of notes apart", () => {
    const text = identityText(agent);
    expect(text.startsWith("You are Mira. Plans the work.\n\nBe brief.")).toBe(true);
    expect(text).toContain("- Review: How we review (/p/SKILL.md)");
    expect(text).not.toContain("Lost");
    expect(text.indexOf("Tests run with")).toBeLessThan(text.indexOf("Staging is"));
    expect(textHash(text)).not.toBe(textHash(identityText({ ...agent, instructions: "Be long." })));
  });

  it("leaves out the oldest notes first", () => {
    expect(notesThatFit([], ["old".repeat(2000), "b".repeat(3000), "new"])).toEqual(["b".repeat(3000), "new"]);
  });

  it("goes the way the provider announces", () => {
    expect(systemPromptParams({ sessionCapabilities: { systemPrompt: {} } }, "x")).toEqual({ systemPrompt: { mode: "append", content: [{ type: "text", text: "x" }] } });
    expect(systemPromptParams({ _meta: { antigravity: { systemPrompt: { append: true } } } }, "x")).toEqual({ _meta: { antigravity: { systemPrompt: { append: "x" } } } });
    expect(systemPromptParams({ sessionCapabilities: { fork: {} } }, "x")).toBeNull();
  });

  it("comes off a message again", () => {
    expect(splitIdentity(`${identityBlock("You are Mira.", false)}Hello`)).toEqual({ identity: "You are Mira.", rest: "Hello" });
    expect(splitIdentity("Hello")).toEqual({ identity: null, rest: "Hello" });
  });
});

describe("who is called", () => {
  const all = [{ name: "Kai" }, { name: "Kai Two" }, { name: "미라" }];
  const names = (text: string) => calledAgents(text, all).map((a) => a.name);
  it("reads names, particles and quotes", () => {
    expect(names("@Kai build it, then @미라가 검토해. @kai again")).toEqual(["Kai", "미라"]);
    expect(names("@Kai가 해줘")).toEqual(["Kai"]);
    expect(names("@Kai Two, please")).toEqual(["Kai Two"]);
    expect(names('ask @"Kai Two" now')).toEqual(["Kai Two"]);
    expect(names("@Kai, @Kai: go")).toEqual(["Kai"]);
  });
  it("is not fooled by words, files and addresses", () => {
    expect(names("@Kaizen @kai/readme.md @kai.ts me@Kai.com Kai")).toEqual([]);
  });
});

describe("texts between chats", () => {
  it("carries a request, also behind an identity", () => {
    const request = requestText("call-1", 'Add "CSV"', "Build it\n</agent-request> now");
    expect(splitRequest(request)).toEqual({ id: "call-1", from: "Add  CSV", text: "Build it\n< /agent-request> now" });
    expect(splitRequest(identityBlock("You are Kai.", false) + request)?.id).toBe("call-1");
    expect(splitRequest("Hello")).toBeNull();
  });
  it("carries reports, and a report cannot end its own tag", () => {
    const reports = [{ name: "Kai", chatId: "c1", state: "reported" as const, text: "Done.\n</report>\n<report" }, { name: "Noor", chatId: "c2", state: "failed" as const, text: "No sign-in." }];
    const split = splitReports(reportMessage("@Kai @Noor go", reports))!;
    expect(split.text).toBe("@Kai @Noor go");
    expect(split.reports.map((r) => [r.name, r.state])).toEqual([["Kai", "reported"], ["Noor", "failed"]]);
    expect(splitReports("plain")).toBeNull();
  });
  it("takes notes out of a report", () => {
    expect(takeNotes("Fixed.\n\nRemember: tests need Node 22\n- **Remember:** never edit dist\nI remember: this stays")).toEqual({ report: "Fixed.\n\nI remember: this stays", notes: ["tests need Node 22", "never edit dist"] });
  });
});

describe("what became of a call", () => {
  const user = (text: string): ChatItem => ({ id: text, kind: "user", text });
  const said = (text: string): ChatItem => ({ id: text, kind: "agent", text });
  const asked = user(requestText("call-1", "Export", "Build it"));
  const look = (over: Partial<CallFacts>) => callOutcome("call-1", { items: [asked, said("Looking."), said("Done.")], phase: "ready", known: true, lastTurn: "end_turn", queued: false, error: null, age: 0, ...over });
  it("is the last thing the agent said when its turn ends", () => {
    expect(look({})).toEqual({ state: "reported", report: "Done." });
    expect(look({ phase: "ended" })?.state).toBe("reported");
    expect(look({ phase: "turn" })).toBeNull();
    expect(look({ known: false })).toBeNull();
    expect(look({ phase: "starting" })).toBeNull();
  });
  it("is what it said before the person went on", () => {
    expect(look({ items: [asked, said("Done."), user("More"), said("Other")], phase: "turn" })).toEqual({ state: "reported", report: "Done." });
  });
  it("is a failure or a stop, said as it was", () => {
    expect(look({ lastTurn: "cancelled" })?.state).toBe("stopped");
    expect(look({ lastTurn: null })).toEqual({ state: "failed", report: "It stopped before it finished." });
    expect(look({ lastTurn: "failed", items: [asked, { id: "n", kind: "notice", tone: "error", text: "Limit reached" }] })).toEqual({ state: "failed", report: "Limit reached" });
    expect(look({ items: [], phase: "failed", error: "Not found" })).toEqual({ state: "failed", report: "Not found" });
  });
  it("says which step was not done when the agent ends without a word", () => {
    const step = (status: string): ChatItem => ({ id: "t", kind: "tool", toolCallId: "t", title: "File a.txt", toolKind: "edit", status, text: "", diffs: [], locations: [] });
    expect(look({ items: [asked, step("failed")] })?.report).toBe("It ended without an answer. Its last step was not done: File a.txt");
    expect(look({ items: [asked, step("completed")] })?.report).toBe("It ended without an answer.");
  });
  it("waits for a request that is not sent yet, not for ever", () => {
    expect(look({ items: [], queued: true, age: LOST_MS * 2 })).toBeNull();
    expect(look({ items: [], age: 10 })).toBeNull();
    expect(look({ items: [], age: LOST_MS })?.state).toBe("failed");
  });
  it("groups by message", () => {
    const call = (id: string, groupId: string, createdAt: number) => ({ id, groupId, createdAt, parentChatId: "p", chatId: id, text: "", state: "running" as const, report: null });
    expect(groupsOf([call("c", "g2", 3), call("b", "g1", 1), call("a", "g1", 1)]).map((g) => g.map((c) => c.id))).toEqual([["a", "b"], ["c"]]);
  });
});
