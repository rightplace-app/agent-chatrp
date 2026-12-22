# Agent Chat (`@rightplace/agent-chat`)

A Core Applet that chats with the coding agents the person turned on in RightPlace's
**Settings > Providers** (Claude Code, Codex, Antigravity, OpenCode, Hermes, Grok Build, Devin, a local model or an
added agent), over the [Agent Client Protocol](https://agentclientprotocol.com) v1.

- The agents are Core's. This Applet sets up none; it lists them (`agents.list`) and starts one
  per chat by id (`agents.start`). Core runs the program, and ends it with the app.
- The page speaks ACP (newline-delimited JSON-RPC) through the Applet's own methods
  (`sendToAgent` → `agents.write`) and the `agentChat.output` events.
- The chat index (`chats` database) stays on this device. The agent keeps the conversation.

Design: `rightplace-project/docs/proposals/2026-12-19-acp-client-design.md`;
plan: `rightplace-project/docs/proposals/2026-12-19-acp-client-implementation-plan.md` (W6, W7).

## Develop on RightPlace Core Internal

```sh
RPRP="/Applications/RightPlace Core Internal.app/Contents/MacOS/rprp"
"$RPRP" app link --dir . --applet @rightplace/agent-chat
"$RPRP" app build --dir .
"$RPRP" app status --dir .
```

Needs a Core with the `agents.*` operations (2026-12-19 or later).

## Tests

```sh
pnpm install && pnpm test
cd backend && cargo test --config 'patch.crates-io.rp-applet-guest.path="../../../rightplace-project/apps/rightplace-core/src-tauri/crates/rp-applet-guest"'
```
