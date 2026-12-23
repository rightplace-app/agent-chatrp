# Phase 1 plan: the Agents Applet, and calling an agent from a chat

Date: 2026-12-22. Owner's order the same day: plan and build in the design session. Design:
[agent-teams-design.md](agent-teams-design.md) (sections 0, 5.2, 5.6, 5.7 and 6 win). No Core and no Core UI change.
Builds: Agents Applet build, Agent Chat Applet build (Dev mode on 라코인).

## 1. What the person can do after it

1. Add an agent (Add Applet, as any Resource; Agent Chat has no list of agents, owner 2026-12-22), give it a role, instructions, skills, provider and model.
2. Type `@Name` in a chat, or drag the picture on the agent's page onto the message box, which writes `@Name`. The agent works in a chat of its own under that chat, on its own provider.
3. See it as a card in the calling chat and as a row under it in the sidebar; answer its permission requests there;
   open its chat and write to it.
4. Its report comes back into the calling chat, whose own model then goes on with it.
5. Open an agent and see its own notes, its notes on this computer, and the chats it took part in here.

## 2. Decisions taken here (mine; each can be changed)

| # | Decision | Why |
|---|---|---|
| P1 | A message that calls agents goes to those agents, whole. The chat's own model gets it together with their reports, in one message, when every agent called by that message has finished | The model does not answer before it can know; several agents cost it one turn, not several |
| P2 | Calling the same agent again in the same chat goes on in its existing chat | It keeps what it read; "@Kai now fix it" means the same Kai |
| P3 | At most 4 agents called by one chat work at once; a called agent's chat cannot call agents | Decision D |
| P4 | An agent works in the calling chat's folder, or, when its "Own worktree" setting is on and the folder is in a repository, in a worktree made for its chat | A setting replaces a dialog at every call |
| P5 | Each request carries a marker with its id. The report is what the agent said after that marker up to the next message | It survives a reload, a second window and the provider's replay; no counting of turns |
| P6 | The report is stored in Agent Chat's device database when the turn ends; one page wins each step by a conditional update | Two windows must not deliver twice |
| P7 | An agent writes a note by ending its answer with a line `Remember: ...`; the page stores it through `@rightplace/agent.remember` | Works with all eight providers without tools |
| P8 | Only a person changes an agent. `save`, `saveSkill`, `deleteSkill`, `setNotes` refuse a caller that is an agent; `remember` was open to agents until 2026-12-23: any connected agent could so steer another at every later call. It now takes the person and Agent Chat only, and is no tool | Section 5.7 |
| P9 | The agent's name is its Resource's name | One owner of the name |
| P10 | Sharing an agent with other people is **not** in this phase: the files are laid out for it, the sync declaration and "changed since you last used it" come with the sharing step | It needs its own two-device acceptance |

## 3. Agents Applet (`../agent`, `@rightplace/agent`, type `rightplace.agent.agent`)

Folder of an agent (`rightplace/agents/{slug}`): `agent.json` `{role,color,provider,model,mode,worktree}`,
`instructions.md`, `notes.md` (one `- ` line per entry), `skills/<id>/SKILL.md`. A missing or unreadable `agent.json`
reads as the defaults; a missing file as empty. Device notes: database `device` (`deviceOnly`), table `notes`.

| Method | Scope, reach | Result |
|---|---|---|
| `list {projectId}` | `agent:read`, global | Each agent of the project: id, name, role, color, provider, model |
| `get {resourceId}` | `agent:read` | All of one agent, skills with their absolute paths, its own notes and those of this computer |
| `save`, `setNotes`, `saveSkill`, `deleteSkill` | `agent:write`, person only (P8) | |
| `remember {text,chatId?,chatTitle?}`, `deleteNote` | `agent:write` | Device notes; at most 200, 1,000 characters each |
| `listProviders {projectId}` | `agent:read`, global | Providers, and the models and modes Agent Chat has seen for each |
| `listChats {projectId,agentId}` | `agent:read`, global | This computer's chats of the agent, from every Agent Chat of the project |

Data type `@rightplace/agent:agent` (`defines`, `provides`): `{resourceId,name}`. The source is the picture on the
agent's page. Agent Chat `accepts` it with no `actions`: a drop on the message box is the page's own `onDrop`. The name
written is the one this project lists for that Resource, not the one handed over; an agent of another project is refused
in words.

## 4. Agent Chat

Database (device only), added by migration: `chats.parent_chat_id`, `chats.profile` (JSON `{id,name,color}`, a copy
for drawing), `chats.identity` (hash of the identity text last given); table `calls` (`id`, `group_id`, `parent_chat_id`,
`chat_id`, `text`, `state`, `report`, `created_at`, `settled_at`, `delivered_at`); table `provider_options`.

State of a call: `running` → `reported` | `failed` | `stopped`, once (`settleCall` updates only a `running` row).
A group is delivered once (`takeReports` sets `delivered_at` where it is null and no call of the group runs, and
answers whether this caller won).

| Input | Result |
|---|---|
| Send with `@Name` of a saved agent, chat is not a called one | For each agent: read it, find or make its chat under this one, add a `calls` row, put the request in that chat's queue. Nothing goes to this chat's provider |
| Too many running (P3), an agent without a provider, a provider that is off | Nothing is sent; the text stays in the box; the reason is shown |
| The agent's turn ended with an answer after the marker | `reported`; a `Remember:` line goes to its notes and out of the report |
| The turn failed, or the chat was read to its end and nothing runs and there is no finished answer | `failed`, with the reason |
| The person stopped it | `stopped` |
| All calls of a group settled | At least one report: one message to this chat (its text, then each report). None: nothing is sent; the cards say why |
| App closed in the middle | On opening, chats with a `running` call are opened again; the journal says what happened, by the same table |
| Agents Applet absent | `@` lists files only |

Identity (`page/acp/identity.ts`, pure): one text from `get`. Way A `systemPrompt` append on `session/new` and
`session/load` when `sessionCapabilities.systemPrompt` is announced; way B `_meta.antigravity.systemPrompt.append`
when that is announced; way C a tagged block before the first prompt. When the text changed since the chat got it, it
goes before the next request as a tagged block. Tagged blocks are drawn as one folded line.

Every call goes out with the agent as it is then: its text when that changed, and its model and mode when it has them
and the provider lists them, whatever the chat was set to in between. What the person writes in the agent's own chat
changes nothing.

## 5. Tests and acceptance

Unit: `cargo test` in both backends; `vitest` for identity, request and report texts, the call rules, and the thread's
drawing. Actual flow on 라코인 (rule 47), in a test project, by `rprp ui`:

1. Make two agents on two providers; call one: it answers by its name; card, sidebar row, report, the chat's model goes on.
2. Call both in one message: one delivery with both reports.
3. A permission request answered from the calling chat.
4. Call the same agent again: same chat.
5. Close and open the page in the middle of a call.
6. `Remember:` becomes a note; the next chat of the agent knows it.
7. An agent's page shows the chats; opening one works.
8. Existing chats without agents look and work as before.

## 6. State, 2026-12-22

Built and used on 라코인 (macOS, Dev mode), test project, agents Kai (Antigravity) and Mira (OpenCode), calling chat on
Claude Code:

| # of section 5 | Seen in the app |
|---|---|
| 1, 2 | Both called by one message; each answered with its name and role; one delivery with both reports; the chat's model went on |
| 3 | Kai's request to write a file showed above the calling chat and was denied there; no file was made |
| 4 | Called again, the same chat went on, also with a model and with two windows open |
| 6 | "Remember:" became a note of Kai's, and Kai answered from it in a later call |
| 7 | Kai's page lists the chat. Opening the chat from that page: not tried |
| 5 | Only by the page test (`tests/agentCalls.test.tsx`), not in the app |
| 8 | Existing chats opened as before; the whole test suite ran before the page was joined, not after |

Found there and fixed: the agents were read once, before the permission was given; an agent changed between two calls
was called as it was before when another window sent the message; the thread left its bottom when a request appeared.
Not a defect: OpenCode starts with the model used last, which was a very small local one, and could not hold the
conversation. An agent with a model of its own is not affected.

Not built: sharing an agent, stopping by a token budget.

### After the owner's two decisions of 2026-12-22

The Agents list left the sidebar (seen in the app); `@` lists the agents as before. The owner dragged an agent's picture
onto the message box: "@Kai" is written there.

Also seen in the app the same day:

- Opening a chat from the agent's page. A page that was already open did not hear the request (it asked once, when
  opened); it asks every second while shown now.
- The window closed while an agent worked: the agent finished, and its report went on once. Another page of the same
  Resource was alive and sent it, so the case where no page is left is still seen only in `tests/agentCalls.test.tsx`.
- An agent driving the page (`rprp ui`) cannot change an agent: Core names it as the caller and `save` and `saveSkill`
  refuse it. So only a person can try editing an agent on the page; the owner did, and the change was kept.

At 4e0f2ef the session that added portraits reports the page tests passing (159), and the backends (21 here, 6 in the
Agents Applet). Open: the pane width check (`pnpm check:widths`), held back while a desktop build runs, and a portrait
uploaded by a person.
