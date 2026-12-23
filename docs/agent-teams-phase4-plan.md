# Phase 4 plan: review rounds and teams

Date: 2026-12-22. Owner's order the same day: "4단계도 이어서 시작해". Design: [agent-teams-design.md](agent-teams-design.md)
5.5. Decision C holds: a fixed number of turns, one decider (the chat that asked), and the person can step in at any
point. Built on the calls of phases 1 and 2: a round is a group of calls with more than one stage.

## 1. What the person sees

1. A message calls two agents or more ("@Kai @Mira which storage should we use?"), or a team ("@Reviewers ...").
2. Its block in the chat has one choice: **Read each other's answers**: No, Once, Twice. No is as in phase 1. It can be
   changed until the next step begins. A team brings its own choice.
3. Stage 1: each agent answers alone. Stage 2 (and 3): each gets the others' answers and writes what it disagrees with,
   what it changes and its answer now. The block shows the stage ("Reading each other's answers, 1 of 2") and, for each
   agent, its latest answer; the earlier ones open.
4. The decision: the chat's own model gets all answers of all stages and decides, with reasons and what it rejected. Or
   the person presses **I decide**: nothing goes to the model; the answers stay side by side, and what the person writes
   next goes with them.
5. At any point: **Go on now** ends the reading and takes the answers there are to the decision; Stop all ends
   everything; a click on an agent opens its chat, and what the person writes there it takes into its next answer.

## 2. Rules

| Rule | Where it holds |
|---|---|
| At most two readings; no "until they agree" | The backend takes 0, 1 or 2 |
| The next stage begins once, when all calls of the stage have ended and at least two answered; else the round goes to its decision with what there is | `nextStage`, one conditional batch: the old stage is marked passed and the new calls are written together |
| An agent that failed or was stopped takes no part in the later stages; its earlier answer stays in | `nextStage` |
| Each agent reads the others' answers, never its own copy or who will decide | The text of the request |
| The decider did not argue | It is the chat, never a member |
| Four at once, the token budget and Stop all hold as in phase 2. A stage of a round the chat's model asked for counts as one of its ten rounds | `nextStage`; over the budget the round goes to its decision |
| Answers are information | The text says so, as for reports |

The chat's model can ask for a round too: `callAgents {…, readings: 0 | 1 | 2}`, and only when the person asked for one.

## 3. Storage

No new table for the round: columns on `calls` (`stage`, `round_id`) and one on the first calls (`readings`, `decider`),
in the device-only `chats.db`.

## 3a. A team (owner, 2026-12-22 and 23, Task board)

His words: "Agent 애플릿을 확장해서 "Agents"로 바꾸고 그 안에 여러명의 에이젼트를 넣게 하며 아울러 team도 만들고 아울러 팀속의 에이젼트 구조와
배치도 만든다", and on the arrangement: "2개가 다 있어야함. 단계는 일단 여러개가 있어야 함. 리더는 어떤 단계 선택할지 결정하고 알맞은 단계가
없으면 단계를 만드는 역할을 해야함. 그리고 좋은 결과가 나온 단계를 저장하거나 각 단계를 평가할 수도 있어야 함. 리더가 필요함."
Mockup: [`mockups/agents-and-teams.html`](../mockups/agents-and-teams.html). Whether one Agents Resource holds all agents and
teams is asked again, because it replaces decision E; nothing of the team is built before that answer.

| Part | What it is |
|---|---|
| Leader | One of the agents. It reads the request, the members' roles and the plans, and **picks** a plan or **writes** a new one; at the end it judges every step and hands over the result |
| Plan | A name, when to use it, and steps in order. A step has one agent or more, what each does in it, and how often they read each other (section 2) |
| Judgement | Of each step, by the leader ("useful, but late") and by the person (Good, Not good). Kept with the plan, and read by the leader at the next choice |

- **The leader calls no one.** It answers with its choice in a fixed form; the page checks it and carries the plan out.
  So decision D stays: called agents call no agents, four at once, the budget, Stop all.
- A saved plan starts at once. A plan the leader wrote waits for the person's Start, because it is new and costs tokens;
  it is kept only when the person saves it.
- A choice that cannot be read, or names an agent that is not in the team, is asked for once more; then the person picks.
- Everything is files in the Resource's folder, so that a shared team brings its plans. No new table.

## 4. Changes

Backend (`calls.rs`): the columns; `setRound {groupId, readings?, decider?}`; `nextStage {groupId, calls}`; `sendReports`
waits for the last stage; `listCalls` answers all stages of an open round. Page: `acp/rounds.ts` (what a round does next,
the texts; pure), `useAgentCalls` (carries it out), the block in `AgentCallCards.tsx`, the reports in the thread with their
stages. The message box is not touched.

## 5. Acceptance on 라코인

1. Three agents on three providers, one real design question, one reading: three answers, three second answers that name
   the others' points, a decision by the chat with reasons.
2. The same, decided by the person.
3. "Go on now" in the middle; Stop all in the middle; an agent that fails in stage 1.
4. A team called by one name does the same.
5. Two windows: every stage once.
