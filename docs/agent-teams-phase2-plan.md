# Phase 2 plan: a chat's own model calls agents

Date: 2026-12-22. Owner's order the same day: "2단계 시작해". Design: [agent-teams-design.md](agent-teams-design.md)
(5.3, 5.4, 5.7); what phase 1 built: [agent-teams-phase1-plan.md](agent-teams-phase1-plan.md). Decision D holds: called
agents call no one, four work at once for one chat, only the person answers requests for permission.

## 1. The two open facts

| Question | Answer, from the code (rightplace-project, 2026-12-22) |
|---|---|
| Does a method know which chat calls it? | Core proves a call by a secret it makes at each start of the chat's program (`rpc_server/gate.rs`, `agent_connections/mod.rs` `admit_hosted`), and gives the method `caller().agent.conversation`. That value is **Core's own random id, not our chat's id** (`applet_runner/process.rs`, "never derived from the chat id"), and nothing tells the Applet which chat it belongs to. It stays the same when the chat's program starts again. So a chat gets a key of ours, and the key is tied to the first conversation that uses it (section 3) |
| Can Memory refuse a search outside chosen silos? | **No.** `rp-memory-engine/src/knowledge/access.rs` knows none, read, manage and owner, per kind of caller, not per chat; `rpc_server/tools/knowledge.rs` gives any connected agent every silo that is not protected. Tokens exist only for protected silos and name slices of them. A chat's program is connected from its start (`admit_hosted`) and has `rprp` in its shell, so a limit kept by our method or in the text could be walked around. A real limit is a Core change: `agents.start` takes the silos a chat may search, the connection keeps them, and Memory's calls from that connection are held to them. The owner decided for it the same day: section 6 |

A write method called as an agent (`@rightplace/agent.remember`) ran without a request for approval, so a tool of ours
does not stop at a dialog of RightPlace's. A provider may still ask the person before it uses a tool; that shows as
any other request.

Calling needs no new table, no Core change and no new permission. New: columns in the device-only `chats.db`, one tool.

## 2. What the person sees

1. In a chat, without `@`: "Split this and give it to Kai and Mira." The chat's model calls them. Cards show under its
   answer, as for `@`.
2. When all have answered, their reports go to the chat and its model goes on. It can call again.
3. The line at the top says what the agents of this chat used. At the budget (2,000,000 tokens) the model's calls are
   refused and the line offers "Go on", which allows as much again.
4. "Stop all" ends every agent of the chat and the chat's own turn, and nothing is sent on.

## 3. Rules

| Rule | Where it holds |
|---|---|
| Only a chat's own program calls, for its own chat | `callAgents` needs `caller().kind == "agent"` with a conversation, and the chat's key; the key belongs to one conversation (`call_conversation`, set at first use, cleared when the chat's program is started anew) |
| A called agent calls no one | `callAgents` refuses a chat with a parent; such a chat is never told how |
| Four at once | Counted in `callAgents`: requested, starting and running |
| No endless loop without the person | At most 10 rounds of calls since the person last wrote in the chat (`person_at`) |
| Budget | Tokens the providers report for each call's turn, summed over all agents called from the chat, against `call_budget`. A turn's tokens are known when it ends, so a running turn can go over; a provider that reports none counts as none, and the line says so. The person's own `@` calls are not refused |
| Every group made by the model gets an answer | It is sent on when all are settled, also when all failed, so the model learns why; not after Stop all |
| Each step once | `claimCall`, `startCall`, `settleCall`, `sendReports` each win by a conditional update; a claim left for 30 s can be taken by another page |

**Telling the model.** The guide (who the agents are, how to call, the key, "only when the person asks or names them", "end
your turn, the reports come by themselves") goes in front of a person's message as a tagged block, folded in the thread,
the first time a message speaks of agents: it names one, or has the word "agent" or "에이전트". It is told again when the
text changed (`chats.identity` has the hash of what was told). Other chats carry nothing.

**The tool.** `rightplace_execute` of RightPlace's MCP server, given to a chat's program at its start when Settings >
Providers has it on by default; else `rprp execute` in the shell.

A call's states: `requested` → `starting` → `running` → `reported` | `failed` | `stopped`.

## 4. Changes

Backend (`calls.rs`): `chats` + `call_key`, `call_conversation`, `call_budget`, `person_at`; `calls` + `made_by`
(`person`, `chat`), `agent`, `request`, `tokens`, `held`, `claimed_at`. Methods: `callAgents` (in `tools[]`), `callKey`,
`claimCall`, `startCall`, `stopCalls`, `allowMore`; `settleCall` takes tokens; `sendReports` as in section 3; `listCalls`
also answers what each chat's agents used. `startAgent` passes the RightPlace server.
Page: `acp/callGuide.ts` (the text, when to tell it), `useAgentCalls` (carries out requested calls, tokens), cards and
the line at the top.

## 5. Acceptance on 라코인

1. Claude Code chat, no `@`: "ask Kai and Mira ..." calls both; reports come back; its model goes on.
2. A called agent told to call another is refused.
3. A low budget pauses, "Go on" lets it continue.
4. Stop all in the middle: every program idle, nothing sent on.
5. A second provider as the calling chat.
6. Two windows: one of everything.

## 6. The silos an agent may search

Owner, 2026-12-22: "Core에 만들고 다음 빌드에 넣기" (the limit), and "권한 추가" (`knowledge:read` for the Agents Applet,
which reads only the ids and names of silos).

| Part | What it does |
|---|---|
| Core `agents.start {memorySilos}` | The only silos the calls of this chat's agent may reach. Absent: no limit. Empty: none. Kept on the chat's connection, set anew by each start, and by a start for a chat that runs already |
| Core `scope.caller.memorySilos` | Tells a method the limit of the agent that calls, also below another Applet's call (`caller.origin`) |
| Memory engine (`knowledge/access.rs`) | Refuses every operation that names another silo, and leaves other silos out of listings. An unreadable list allows none |
| `rightplace_search` | Leaves out Memory's hits from other silos, and their count |
| Agents Applet | The person picks silos on the agent's page. The choice is this computer's (Core's view state), not in the agent's files: someone who edits a shared agent must not open other silos here |
| Agent Chat | Starts a called agent's chat with its silos, or with none, whatever the page says; tells the agent their names; gives it RightPlace's tools when it has a silo. A plain chat has no limit |

It limits what goes through RightPlace (`rprp`, its tools). It does not stop a program that can read this Mac's files
from opening Memory's files itself.

On a RightPlace without `memorySilos` the agent starts as before, with no limit and without RightPlace's tools; that branch
of `start_agent` goes when the next desktop build is installed.

Acceptance, after that build: an agent with one silo finds what is in it and is refused another by id, by name, in a
listing and in `rightplace_search`; an agent with none searches none; a silo taken away while its chat runs is refused at the
next call.

## 7. State

2026-12-22: sections 4 and 6 are written, their tests pass and both Applets build in Dev mode. Not yet run in the app: the
acceptance of section 5, and that of section 6, which needs the next desktop build.
