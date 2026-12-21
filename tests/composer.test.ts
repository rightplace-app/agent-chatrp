import { describe, expect, it } from "vitest";
import { buildPrompt, fileUri, mentionsInText, mentionToken, mentionTokens } from "../page/acp/prompt.js";
import { commandList, commandPrompt, entryList, triggerAt } from "../page/commands.js";
import { applyUpdate, emptyTranscript } from "../page/acp/transcript.js";

describe("prompt content blocks", () => {
  const picked = [{ path: "src/app.ts", kind: "file" as const }, { path: "docs/", kind: "folder" as const }, { path: "my notes.md", kind: "file" as const }];

  it("keeps only picked mentions still in the text, once, in text order", () => {
    const text = `look at ${mentionToken("docs/")} and @src/app.ts, @src/app.ts again, ${mentionToken("my notes.md")} not @other.ts`;
    expect(mentionTokens(text)).toEqual(["docs/", "src/app.ts,", "src/app.ts", "my notes.md", "other.ts"]);
    expect(mentionsInText(text, picked).map((m) => m.path)).toEqual(["docs/", "src/app.ts", "my notes.md"]);
    expect(mentionsInText("mail a@src/app.ts", picked)).toEqual([]);
  });

  it("builds file URIs for POSIX and Windows folders", () => {
    expect(fileUri("/Users/me/proj", "src/a b.ts")).toBe("file:///Users/me/proj/src/a%20b.ts");
    expect(fileUri("/Users/me/proj/", "docs/")).toBe("file:///Users/me/proj/docs");
    expect(fileUri("C:\\work\\proj", "src/a.ts")).toBe("file:///C:/work/proj/src/a.ts");
  });

  it("sends text first and a resource_link per mention when the agent takes no embedded context", async () => {
    const blocks = await buildPrompt("hi @src/app.ts", picked.slice(0, 2), { cwd: "/p", embeddedContext: false, read: async () => "x" });
    expect(blocks).toEqual([
      { type: "text", text: "hi @src/app.ts" },
      { type: "resource_link", uri: "file:///p/src/app.ts", name: "app.ts", mimeType: "text/x-typescript" },
      { type: "resource_link", uri: "file:///p/docs", name: "docs" },
    ]);
  });

  it("embeds small files when the agent reports embeddedContext; large or unreadable ones stay links; folders stay links", async () => {
    const reads: string[] = [];
    const read = async (path: string) => { reads.push(path); return path === "big.log" ? "y".repeat(20) : path === "gone.md" ? null : "const a = 1;"; };
    const mentions = [{ path: "src/app.ts", kind: "file" as const }, { path: "big.log", kind: "file" as const }, { path: "gone.md", kind: "file" as const }, { path: "docs/", kind: "folder" as const }];
    const blocks = await buildPrompt("t", mentions, { cwd: "/p", embeddedContext: true, read, maxEmbedBytes: 16 });
    expect(blocks[1]).toEqual({ type: "resource", resource: { uri: "file:///p/src/app.ts", text: "const a = 1;", mimeType: "text/x-typescript" } });
    expect(blocks[2]).toEqual({ type: "resource_link", uri: "file:///p/big.log", name: "big.log" });
    expect(blocks[3]).toEqual({ type: "resource_link", uri: "file:///p/gone.md", name: "gone.md", mimeType: "text/markdown" });
    expect(blocks[4]).toEqual({ type: "resource_link", uri: "file:///p/docs", name: "docs" });
    expect(reads).toEqual(["src/app.ts", "big.log", "gone.md"]);
  });
});

describe("composer triggers", () => {
  it("opens the command menu only for a leading / with no space yet", () => {
    expect(triggerAt("/mo", 3)).toEqual({ kind: "command", query: "mo" });
    expect(triggerAt("/model x", 8)).toBeNull();
    expect(triggerAt("a /b", 4)).toBeNull();
  });

  it("reads an @ path into folder and filter", () => {
    expect(triggerAt("see @src/co", 11)).toEqual({ kind: "mention", start: 4, dir: "src/", filter: "co" });
    expect(triggerAt("@", 1)).toEqual({ kind: "mention", start: 0, dir: "", filter: "" });
    expect(triggerAt("a@b", 3)).toBeNull();
    expect(triggerAt("@src/a.ts done", 14)).toBeNull();
  });
});

describe("command list", () => {
  const provider = [{ name: "init", description: "Create AGENTS.md" }, { name: "review", description: "Review changes", hint: "what to review" }, { name: "init", description: "dup" }];
  const all = new Set(["new", "rename", "model", "folder"] as const);

  it("lists our commands first, then the provider's, without duplicates", () => {
    const rows = commandList("", provider, all);
    expect(rows.map((r) => `${r.source}:${r.name}`)).toEqual(["own:new", "own:rename", "own:model", "own:folder", "provider:init", "provider:review"]);
    expect(rows[5]).toMatchObject({ hint: "what to review" });
  });

  it("filters by name prefix, then name, then description, and hides our commands not available here", () => {
    expect(commandList("re", provider, all).map((r) => r.name)).toEqual(["rename", "review", "init"]);
    expect(commandList("agents", provider, all).map((r) => r.name)).toEqual(["init"]);
    expect(commandList("", provider, new Set(["new", "model"] as const)).filter((r) => r.source === "own").map((r) => r.name)).toEqual(["new", "model"]);
  });

  it("sends a provider command as /name plus its input", () => {
    expect(commandPrompt("init")).toBe("/init");
    expect(commandPrompt("review", "  the diff ")).toBe("/review the diff");
  });

  it("parses the input hint from available_commands_update", () => {
    const t = applyUpdate(emptyTranscript(), { sessionUpdate: "available_commands_update", availableCommands: [{ name: "web", description: "Search", input: { hint: "query" } }, { name: "init", description: "Init" }] });
    expect(t.commands).toEqual([{ name: "web", description: "Search", hint: "query" }, { name: "init", description: "Init", hint: null }]);
  });
});

describe("@ picker rows", () => {
  const entries = { folders: ["components", "lib"], files: [{ name: "App.tsx", size: 10 }, { name: "main.ts", size: 2 }] };
  it("lists this folder, folders, then files, filtered by prefix first", () => {
    expect(entryList("src/", "", entries).map((r) => r.path)).toEqual(["src/", "src/components/", "src/lib/", "src/App.tsx", "src/main.ts"]);
    expect(entryList("", "a", entries).map((r) => r.path)).toEqual(["App.tsx", "main.ts"]);
    expect(entryList("", "", entries)[0]).toMatchObject({ path: "components/", kind: "folder" });
  });
});
