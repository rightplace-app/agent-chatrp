// A provider session with fixed content (long names, unbroken words) for the pane width check.
export * from "../../page/acp/session.js";
import { emptyTranscript } from "../../page/acp/transcript.js";
import { newAgent } from "../../page/acp/tempAgents.js";
const q = new URLSearchParams(location.search);
const long = q.get("mode") !== "short";
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const W = "averyveryveryverylongunbrokenidentifierwithoutanyspacesinitatallthatneverends_0123456789";
export class AgentSession {
  constructor(public host: any, public key: string, public agent: any, public onState: any) {
    const p = q.get("phase") ?? "ready";
    const t: any = emptyTranscript();
    t.currentModeId = "m1";
    t.commands = [{ name: "a-very-long-command-name-from-a-provider-plugin", description: "Does something long to describe in words", hint: "hint" }];
    t.configOptions = [
      { id: "model", name: "Model", category: "model", currentValue: "x", options: [{ value: "x", name: q.get("use") ? "granite-4.0-h-micro" : long ? "OpenCode API / DeepSeek V4.1 Terminus Extended Thinking" : "Opus" }] },
      { id: "effort", name: "Reasoning", category: "thought_level", currentValue: "h", options: [{ value: "h", name: "Extra high" }] }];
    // usage=1: the context gauge has numbers, and Claude Code's answer to /context.
    if (q.get("usage")) { t.usage = { used: 497900, size: 1000000 }; t.commands.push({ name: "compact", description: "" }, { name: "context", description: "" }); }
    if (q.get("chat") === "1") t.items = [
      { id: "u1", kind: "user", text: "Look at " + W + " please", attachments: [{ id: "f", name: W + ".txt", mimeType: "text/plain", size: 3, kind: "file" }, { id: "g", name: "a.png", mimeType: "image/png", size: 3, kind: "image", dataUrl: "data:image/png;base64," + png }] },
      { id: "th", kind: "thought", text: "Thinking about " + W },
      { id: "t1", kind: "tool", toolCallId: "t1", title: "Run " + W, toolKind: "execute", status: "completed", text: W, diffs: [], locations: ["/Users/x/" + W] },
      { id: "t2", kind: "tool", toolCallId: "t2", title: "Edit file", toolKind: "edit", status: "failed", text: "no", diffs: [{ path: "/a/" + W + ".ts", oldText: "a", newText: "b" }], locations: [] },
      { id: "a1", kind: "agent", text: "# Heading " + W + "\n\nText with `" + W + "` and https://example.com/" + W + "\n\n- item " + W + "\n\n| a | b | c | d |\n|---|---|---|---|\n| one two | " + W + " | three | four |\n\n```html\n<!doctype html><h1>Hello</h1><script>1</script><img src=\"https://example.com/a.png\">\n```\n\n```ts\nconst " + W + " = 1;\n```\n" },
      { id: "p1", kind: "plan", entries: [{ content: "Step " + W, status: "pending" }] },
      { id: "u2", kind: "user", text: "second" },
      { id: "n1", kind: "notice", text: "Error: " + W, tone: "error" },
    ];
    if (q.get("usage")) t.items.push({ id: "u9", kind: "user", text: "/context" }, { id: "a9", kind: "agent", at: Date.now() - 300000, text: "## Context Usage\n\n**Tokens:** 497.9k / 1m (50%)\n\n| Category | Tokens | Percentage |\n|---|---|---|\n| Messages | 440k | 44% |\n| MCP server instructions with a long name | 30k | 3% |\n| System tools | 27.9k | 2.8% |\n| Free space | 469.1k | 46.9% |\n| Autocompact buffer | 33k | 3.3% |\n" });
    // temp=1: the provider's own sub-agents, one of them with a step.
    if (q.get("temp")) t.items.push(...(["working", "done", "failed"] as const).map((state, i) => ({ id: "s" + i, kind: "tool", toolCallId: "s" + i, title: "Agent", toolKind: "think", status: "completed", text: "", diffs: [], locations: [],
      agent: { ...newAgent("Look for every use of " + W, state), task: "Look at " + W + " and say what is wrong", type: "general-purpose", model: "a-model-with-a-rather-long-name", tokens: 123456, report: state === "working" ? null : "Found " + W } })));
    if (q.get("actions")) t.items.push({ id: "a2", kind: "agent", text: "The last answer.", at: Date.now() - 300000 });
    this.state = { phase: p, transcript: t, sessionId: "s", modes: [{ id: "m1", name: long ? "Bypass all permission requests" : "Plan" }, { id: "m2", name: "Manual" }],
      permissions: q.get("perm") ? [{ id: 1, title: "Run " + W, toolKind: "execute", options: [{ optionId: "a", name: "Yes, and don't ask again for " + W, kind: "allow_always" }, { optionId: "b", name: "No", kind: "reject_once" }] }] : [],
      authMethods: p === "auth" ? [{ id: "z", name: "Sign in with " + W }] : [], error: p === "failed" ? "Could not start " + W : null, startStep: p === "starting" ? "session" : null,
      signingIn: q.get("signing") ? "z" : null, signInError: q.get("signerror") ? "Sign-in failed: " + W : null,
      cwd: "/Users/x/" + (long ? "a-project-folder-with-quite-a-long-name-for-a-narrow-pane" : "proj"), since: Date.now() };
  }
  state: any;
  get snapshot() { return this.state; }
  get opened() { return this.state.phase !== "auth"; }
  get embeddedContext() { return true; }
  get promptCapabilities() { return { image: true, embeddedContext: true, known: true }; }
  queueFacts() { return { phase: this.state.phase, known: false, permissions: 0, startSeq: 0, startedAt: 0, lastAt: 0, turnEnd: null, sent: () => false }; }
  reserveId() { return 1; }
  /** reopen=1: a long chat is on screen, and the provider's replay replaces it with new items; reopen=2: the replay arrives in parts. */
  async start() {
    const mode = q.get("reopen");
    if (!mode) return this.onState(this.state);
    const items = (gen: string, n = 12) => Array.from({ length: n }, (_, i) => [
      { id: `${gen}u${i}`, kind: "user", text: `Prompt ${i}` },
      { id: `${gen}a${i}`, kind: "agent", text: `Answer ${i}\n\n${"A line of text that fills the pane. ".repeat(20)}\n\n\`\`\`html\n<!doctype html><h1>${i}</h1><p>page</p>\n\`\`\`\n\n\`\`\`ts\n${"const a = 1;\n".repeat(12)}\`\`\`\n` }]).flat();
    const show = (phase: string, list: unknown[]) => { this.state = { ...this.state, phase, transcript: { ...this.state.transcript, items: list } }; this.onState(this.state); };
    show("starting", mode === "1" ? items("old") : []);
    if (mode === "2") for (let n = 1; n <= 12; n += 1) setTimeout(() => show("starting", items("new", n)), 600 + n * 40);
    setTimeout(() => show("ready", items("new")), 1200);
    setTimeout(() => show("ready", [...items("new")]), 1400);
  }
  canFork = !!q.get("actions");
  async startFork() { this.state = { ...this.state, phase: "ready", transcript: { ...this.state.transcript, items: [{ id: "s0", kind: "user", text: "old" }, { id: "s1", kind: "user", text: "And what is " + W + "?", at: 1 }, { id: "s2", kind: "agent", text: "It is " + W, at: 1 }] } }; this.onState(this.state); }
  async restart() {} async stop() {} async discard() {} leave() {} async cancel() {} async setMode() {} async chooseMode() {} async setOption() {}
}
