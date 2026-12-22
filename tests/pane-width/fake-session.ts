// A provider session with fixed content (long names, unbroken words) for the pane width check.
export * from "../../page/acp/session.js";
import { emptyTranscript } from "../../page/acp/transcript.js";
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
      { id: "model", name: "Model", category: "model", currentValue: "x", options: [{ value: "x", name: long ? "OpenCode API / DeepSeek V4.1 Terminus Extended Thinking" : "Opus" }] },
      { id: "effort", name: "Reasoning", category: "thought_level", currentValue: "h", options: [{ value: "h", name: "Extra high" }] }];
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
    this.state = { phase: p, transcript: t, sessionId: "s", modes: [{ id: "m1", name: long ? "Bypass all permission requests" : "Plan" }, { id: "m2", name: "Manual" }],
      permissions: q.get("perm") ? [{ id: 1, title: "Run " + W, toolKind: "execute", options: [{ optionId: "a", name: "Yes, and don't ask again for " + W, kind: "allow_always" }, { optionId: "b", name: "No", kind: "reject_once" }] }] : [],
      authMethods: p === "auth" ? [{ id: "z", name: "Sign in with " + W }] : [], error: p === "failed" ? "Could not start " + W : null, startStep: p === "starting" ? "session" : null,
      cwd: "/Users/x/" + (long ? "a-project-folder-with-quite-a-long-name-for-a-narrow-pane" : "proj"), since: Date.now() };
  }
  state: any;
  get snapshot() { return this.state; }
  get embeddedContext() { return true; }
  get promptCapabilities() { return { image: true, embeddedContext: true, known: true }; }
  queueFacts() { return { phase: this.state.phase, known: false, permissions: 0, startSeq: 0, startedAt: 0, lastAt: 0, turnEnd: null, sent: () => false }; }
  reserveId() { return 1; }
  async start() { this.onState(this.state); } async restart() {} async stop() {} async discard() {} leave() {} async cancel() {} async setMode() {} async chooseMode() {} async setOption() {}
}
