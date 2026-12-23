# Phase 3 plan: a provider's own sub-agents, as temporary agents

Date: 2026-12-22. Owner's order the same day: "3단계도 이어서 시작해". Design: [agent-teams-design.md](agent-teams-design.md)
5.6. No new table, no Core change, no new permission.

## 1. What each provider sends (measured)

One prompt each over ACP, 2026-12-22, in an empty folder: "start two sub-agents ...". Requests for permission were refused.

| | Claude Code | OpenCode | Antigravity | Codex | Others |
|---|---|---|---|---|---|
| The agent | Tool call `Agent`: `rawInput` `description`, `prompt`, `subagent_type`, `model` | Tool call `subagent`: `rawInput` `description`, `prompt`, `agent` | Tool call `invoke_subagent`: `rawInput` `Role`, `Prompt`, `TypeName` | `subagent_update` (protocol page and our design; **not run**, its limit is used up until 2027-01-04) | Hermes and Grok Build did not start a session in the measurement (gateway, sign-in); nothing is built for them, so their call stays a plain tool call |
| Its steps | Tool calls with `_meta.claudeCode.parentToolUseId` | Tool calls with `_meta["opencode/child-session"].id`; the agent's call gives that id in `rawOutput.metadata.sessionID` | None | Updates with the child's `sessionId` | |
| Its report | `SubagentHandback` step (`rawInput.message`), and `toolResponse.handbackReport` | None; the chat's model says it later | None; the chat's model says it later | The child's messages | |
| "completed" on its call | It ended; or, with `toolResponse.isAsync`, only that it was started | Only that it was started (also when asked to wait) | Only that it was started | not known | |
| Its end | The hand-back, or the call's own end | **Not reported** | **Not reported** | `state` `idle` with a stop reason | |
| Tokens | `toolResponse.totalTokens` when it ended in the foreground | None | None | not known | |
| The chat's turn | Stays open until background agents have ended | **Ends before they do**; the model goes on by itself later, without a new turn | Stays open until the answer | not known | |
| Reopened (`session/load`) | The call and "launched", no steps and no report | not measured | not measured | not known | |

## 2. Rules

1. One shape for all: name, task, type, model, state, report, tokens. What a provider does not say stays empty and is
   not drawn. `page/acp/tempAgents.ts` maps each provider's marks to it, by the marks and never by the provider's name.
2. States: `working`; `started` (its provider said only that it started it: "Started", never "Done"); `done`; `failed`;
   `stopped` (the chat was stopped or its program ended meanwhile). A step that runs shows an agent as working.
3. Its steps are kept apart from the chat's own (`Transcript.steps`), so they do not cut the answer in pieces.
4. Read-only: no message box, no permission of its own; a request for permission shows on the chat, as before.
5. A conversation that is opened again keeps the steps and the report the page has from Core's journal.
6. A called agent (phase 1, 2) whose own sub-agents outlive its turn has not reported yet when that turn ends. Its report
   is taken when none of their steps runs and nothing has come for a minute.

## 3. On the page

- In the conversation: the card of a called agent, with "Temporary", and the provider's name for the agent. A click opens
  it: task, steps, report.
- In the line at the top: in the same list, those of the last message and every one that works.

## 4. Acceptance on 라코인

1. Claude Code: three sub-agents show as three temporary agents with steps, tokens and report; the finished cards stay,
   also after the window was closed and opened.
2. OpenCode and Antigravity: what they report and nothing more; "Started", not "Done".
3. A called OpenCode agent that starts a sub-agent reports the result, not "I started it".
4. Codex: open until it can be run.

## 5. State

2026-12-22: written, tests pass; the measured records of Claude Code, OpenCode and Antigravity, read by the page's own
reader, show the agents of section 1. Not yet run in the app (section 4). ACP's `subagent_update` is built from the
protocol page and has met no real provider yet.
