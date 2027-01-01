//! Agents called from a chat. The agents are the Agents Applet's; a call, its
//! state and its report are kept here, on this device only
//! (docs/agent-teams-phase1-plan.md, section 4).
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

use crate::{bad, execute, migrate, now, query, text, R};

const AGENTS: &str = "@rightplace/agent";
const AGENTS_TYPE: &str = "rightplace.agent.agents";
const MAX_IN_ONE_MESSAGE: usize = 8;
const CALLS_EVENT: &str = "@rightplace/agent-chat.calls";
/// Agents that work at once for one chat.
const MAX_WORKING: usize = 4;
/// Rounds of calls a chat's own model makes before the person writes again.
const MAX_ROUNDS: i64 = 10;
const MAX_REQUEST: usize = 20_000;
/// How often the agents of one message read each other's answers, at most.
const MAX_READINGS: i64 = 2;
/// What "Go on" adds to the tokens a chat's agents may use.
const MORE_TOKENS: i64 = 2_000_000;
/// A call taken by a page that did not start it in this long is free again.
const CLAIM_MS: i64 = 30_000;

/// The agents and teams of the project; none when the Agents Applet is not there.
pub fn list_saved_agents(ctx: &Ctx, params: Value) -> R {
    let project = text(&params, "projectId")?;
    match ctx.op("methods.invoke", json!({ "name": format!("{AGENTS}.list"), "params": { "projectId": project, "portraits": true } })) {
        Ok(listed) => Ok(json!({ "available": true, "agents": listed["agents"], "teams": listed["teams"] })),
        Err(_) => Ok(json!({ "available": false, "agents": [], "teams": [] })),
    }
}

/// A method of one agent. A global method names only a Resource it has listed.
pub fn ask_agent(ctx: &Ctx, verb: &str, params: &Value, mut rest: Value) -> R {
    // An agent's address: its Resource and its own id there.
    let (resource, agent) = text(params, "agent")?.split_once('/').ok_or_else(|| bad("agent is <resourceId>/<agentId>"))?;
    ctx.op("resources.listByType", json!({ "resourceType": AGENTS_TYPE }))?;
    rest["resourceId"] = json!(resource);
    rest["agentId"] = json!(agent);
    Ok(ctx.op("methods.invoke", json!({ "name": format!("{AGENTS}.{verb}"), "params": rest }))?)
}

pub fn get_saved_agent(ctx: &Ctx, params: Value) -> R {
    ask_agent(ctx, "get", &params, json!({}))
}

pub fn note_for_agent(ctx: &Ctx, params: Value) -> R {
    ask_agent(ctx, "remember", &params, json!({ "text": text(&params, "text")?, "chatId": params["chatId"], "chatTitle": params["chatTitle"] }))
}

/// Makes a saved chat the chat of an agent called from another chat.
pub fn set_called(ctx: &Ctx, params: Value) -> R {
    let id = text(&params, "id")?;
    let parent = text(&params, "parentChatId")?;
    let profile = params.get("profile").filter(|profile| profile["id"].is_string() && profile["name"].is_string()).ok_or_else(|| bad("profile is required"))?;
    migrate(ctx)?;
    // A called agent's chat calls no one: two levels.
    let changed = execute(
        ctx,
        "UPDATE chats SET parent_chat_id = ?2, profile = ?3 WHERE id = ?1 AND ?1 <> ?2
           AND EXISTS (SELECT 1 FROM chats p WHERE p.id = ?2 AND p.parent_chat_id IS NULL)",
        json!([id, parent, profile.to_string()]),
    )?;
    if changed == 0 {
        return Err(MethodError::coded("not_found", "The chat that calls the agent is gone, or is itself an agent's chat."));
    }
    Ok(json!({ "ok": true }))
}

/// Remembers which identity text the chat's provider has.
pub fn set_identity(ctx: &Ctx, params: Value) -> R {
    let id = text(&params, "id")?;
    migrate(ctx)?;
    execute(ctx, "UPDATE chats SET identity = ?2 WHERE id = ?1", json!([id, text(&params, "hash")?]))?;
    Ok(json!({ "ok": true }))
}

pub fn call_json(row: &Value) -> Value {
    json!({
        "id": row["id"], "groupId": row["group_id"], "parentChatId": row["parent_chat_id"], "chatId": row["chat_id"],
        "text": row["text"], "state": row["state"], "report": row["report"], "createdAt": row["created_at"], "claimedAt": row["claimed_at"],
        "madeBy": row["made_by"], "agent": row["agent"], "request": row["request"], "held": row["held"] == 1,
        "stage": row["stage"], "readings": row["readings"], "decider": row["decider"], "step": row["step"],
        "team": row["team"].as_str().and_then(|raw| serde_json::from_str::<Value>(raw).ok()), "delivered": !row["delivered_at"].is_null(),
    })
}

/// The calls whose message has not gone on to its chat yet, and what the agents
/// of each chat have used of what they may.
pub fn list_calls(ctx: &Ctx, _params: Value) -> R {
    migrate(ctx)?;
    let used = query(ctx, "SELECT c.parent_chat_id AS id, c.chat_id AS chatId, SUM(c.tokens) AS used, MAX(p.call_budget) AS budget FROM calls c JOIN chats p ON p.id = c.parent_chat_id GROUP BY c.parent_chat_id, c.chat_id", json!([]))?;
    let rows = query(ctx, "SELECT * FROM calls WHERE delivered_at IS NULL OR (json_extract(team, '$.phase') = 'done' AND json_extract(team, '$.closed') IS NULL) ORDER BY created_at, rowid", json!([]))?;
    Ok(json!({ "calls": rows.iter().map(call_json).collect::<Vec<_>>(), "used": used }))
}

/// Records the calls of one message, all of them or none.
pub fn add_calls(ctx: &Ctx, params: Value) -> R {
    let group = text(&params, "groupId")?;
    let parent = text(&params, "parentChatId")?;
    let message = text(&params, "text")?;
    let calls = params["calls"].as_array().filter(|calls| !calls.is_empty() && calls.len() <= MAX_IN_ONE_MESSAGE).ok_or_else(|| bad("calls is a list of 1 to 8 calls"))?;
    migrate(ctx)?;
    let mut values = vec![json!(group), json!(parent), json!(message), json!(now())];
    let mut rows = Vec::new();
    for call in calls {
        values.push(json!(text(call, "id")?));
        values.push(json!(text(call, "chatId")?));
        rows.push(format!("(?{}, ?1, ?2, ?{}, ?3, 'running', ?4)", values.len() - 1, values.len()));
    }
    execute(ctx, &format!("INSERT INTO calls (id, group_id, parent_chat_id, chat_id, text, state, created_at) VALUES {}", rows.join(", ")), Value::Array(values))?;
    Ok(json!({ "ok": true }))
}

/// Says what became of a call, once: `settled` tells the one page that did it.
pub fn settle_call(ctx: &Ctx, params: Value) -> R {
    let id = text(&params, "id")?;
    let state = params["state"].as_str().filter(|state| matches!(*state, "reported" | "failed" | "stopped")).ok_or_else(|| bad("state is reported, failed or stopped"))?;
    migrate(ctx)?;
    let changed = execute(ctx, "UPDATE calls SET state = ?2, report = ?3, settled_at = ?4, tokens = ?5 WHERE id = ?1 AND state IN ('starting', 'running')", json!([id, state, params["report"], now(), params["tokens"].as_i64().unwrap_or(0).max(0)]))?;
    Ok(json!({ "settled": changed > 0 }))
}

/// Nobody has taken the message of a group, it was not held, and no agent of it works.
pub const RESTS: &str = "NOT EXISTS (SELECT 1 FROM calls c WHERE c.group_id = ?1 AND (c.state IN ('requested', 'starting', 'running') OR c.held = 1 OR c.delivered_at IS NOT NULL))";

/// The agents of the chat that called this group may use more tokens.
pub const MAY_USE: &str = "(SELECT COALESCE(SUM(u.tokens), 0) FROM calls u WHERE u.parent_chat_id = (SELECT c.parent_chat_id FROM calls c WHERE c.group_id = ?1 LIMIT 1))
    < COALESCE((SELECT p.call_budget FROM chats p WHERE p.id = (SELECT c.parent_chat_id FROM calls c WHERE c.group_id = ?1 LIMIT 1)), 0)";

/// The last calls of a group: those of its last step (a team has several), and there of the last stage.
const LAST_STEP: &str = "(SELECT MAX(s.step) FROM calls s WHERE s.group_id = ?1)";
const LAST_STAGE: &str = "(SELECT MAX(l.stage) FROM calls l WHERE l.group_id = ?1 AND l.step = (SELECT MAX(s.step) FROM calls s WHERE s.group_id = ?1))";

/// The agents of a resting group read each other's answers next: they have not
/// read them as often as asked, and two answered the last time.
fn reads() -> String {
    format!(
        "(SELECT MAX(c.readings) FROM calls c WHERE c.group_id = ?1 AND c.step = {LAST_STEP}) >= {LAST_STAGE}
         AND (SELECT COUNT(*) FROM calls c WHERE c.group_id = ?1 AND c.state = 'reported' AND c.step = {LAST_STEP} AND c.stage = {LAST_STAGE}) > 1
         AND {MAY_USE}"
    )
}

/// The message of a resting group goes on to its chat: one agent answered, there
/// is nothing more to read, a team has finished, and the chat decides. The chat's own model hears of
/// its calls also when none did, so that it knows why.
const READY: &str = "EXISTS (SELECT 1 FROM calls c WHERE c.group_id = ?1 AND (c.state = 'reported' OR c.made_by = 'chat'))
  AND NOT EXISTS (SELECT 1 FROM calls c WHERE c.group_id = ?1 AND (c.decider = 'person' OR (c.team IS NOT NULL AND json_extract(c.team, '$.phase') <> 'done')))";

/// Puts a message with its agents' reports last in the calling chat's queue and
/// marks the calls as gone on, both or neither, once whichever page asks.
pub fn send_reports(ctx: &Ctx, params: Value) -> R {
    let group = text(&params, "groupId")?;
    let queued = text(&params, "queuedId")?;
    let message = params.get("message").filter(|message| message["text"].is_string()).ok_or_else(|| bad("message is required"))?.to_string();
    if message.len() > crate::MAX_QUEUED_BYTES {
        return Err(MethodError::coded("too_large", "The reports are too large to send on."));
    }
    migrate(ctx)?;
    ctx.op(
        "resourceDb.batch",
        json!({ "database": crate::DB, "statements": [
            { "sql": format!("INSERT INTO queue (id, chat_id, position, payload, data, created_at)
                SELECT ?2, (SELECT parent_chat_id FROM calls WHERE group_id = ?1 LIMIT 1),
                  COALESCE((SELECT MAX(position) FROM queue WHERE chat_id = (SELECT parent_chat_id FROM calls WHERE group_id = ?1 LIMIT 1)), 0) + 1, ?3, '[]', ?4
                WHERE {RESTS} AND {READY} AND NOT ({})", reads()), "params": [group, queued, message, now()] },
            { "sql": "UPDATE calls SET delivered_at = ?2 WHERE group_id = ?1 AND EXISTS (SELECT 1 FROM queue WHERE id = ?3)", "params": [group, now(), queued] },
        ] }),
    )?;
    let sent = !query(ctx, "SELECT id FROM queue WHERE id = ?1", json!([queued]))?.is_empty();
    Ok(json!({ "sent": sent }))
}

/// The agents that answered the last time are asked again, all at once and by
/// one page: `calls` are the new ones, empty when it is not time or another
/// page did it. The page hands each its request.
pub fn next_stage(ctx: &Ctx, params: Value) -> R {
    let group = text(&params, "groupId")?;
    migrate(ctx)?;
    let made = execute(
        ctx,
        &format!(
            "INSERT INTO calls (id, group_id, parent_chat_id, chat_id, text, state, created_at, claimed_at, made_by, agent, stage, readings, decider, team, step)
             SELECT o.id || '-' || (o.stage + 1), o.group_id, o.parent_chat_id, o.chat_id, o.text, 'running', ?2, ?2, o.made_by, o.agent, o.stage + 1, o.readings, o.decider, o.team, o.step
             FROM calls o WHERE o.group_id = ?1 AND o.state = 'reported' AND o.step = {LAST_STEP} AND o.stage = {LAST_STAGE} AND {RESTS} AND {}",
            reads()
        ),
        json!([group, now()]),
    )?;
    let rows = if made == 0 { Vec::new() } else { query(ctx, "SELECT * FROM calls WHERE group_id = ?1 AND state = 'running' ORDER BY id", json!([group]))? };
    Ok(json!({ "calls": rows.iter().map(call_json).collect::<Vec<_>>() }))
}

fn readings_of(params: &Value) -> R<Option<i64>> {
    match params.get("readings") {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value.as_i64().filter(|n| (0..=MAX_READINGS).contains(n)).map(Some).ok_or_else(|| bad("readings is 0, 1 or 2")),
    }
}

/// How often the agents of a message read each other's answers, and who
/// decides, as long as the message has not gone on. The person's choice.
pub fn set_round(ctx: &Ctx, params: Value) -> R {
    if rp_applet_guest::caller().is_some_and(|caller| caller.kind == "agent") {
        return Err(refused("Only a person changes this."));
    }
    let group = text(&params, "groupId")?;
    let decider = match params["decider"].as_str() {
        None => None,
        Some(who @ ("chat" | "person")) => Some(who),
        Some(_) => return Err(bad("decider is chat or person")),
    };
    let readings = readings_of(&params)?;
    migrate(ctx)?;
    let changed = execute(
        ctx,
        "UPDATE calls SET readings = COALESCE(?2, readings), decider = COALESCE(?3, decider) WHERE group_id = ?1 AND delivered_at IS NULL",
        json!([group, readings, decider]),
    )?;
    Ok(json!({ "changed": changed > 0 }))
}

/// Takes a message's calls away without sending anything on, when no agent of it works.
pub fn dismiss_calls(ctx: &Ctx, params: Value) -> R {
    let group = text(&params, "groupId")?;
    migrate(ctx)?;
    let changed = execute(
        ctx,
        "UPDATE calls SET delivered_at = ?2 WHERE group_id = ?1 AND delivered_at IS NULL AND NOT EXISTS (SELECT 1 FROM calls c WHERE c.group_id = ?1 AND c.state IN ('requested', 'starting', 'running'))",
        json!([group, now()]),
    )?;
    Ok(json!({ "dismissed": changed > 0 }))
}

fn refused(message: impl Into<String>) -> MethodError {
    MethodError::coded("not_allowed", message.into())
}

/// The key a chat's own model names its chat with; made at the first ask.
pub fn call_key(ctx: &Ctx, params: Value) -> R {
    let id = text(&params, "id")?;
    migrate(ctx)?;
    execute(ctx, "UPDATE chats SET call_key = ?2 WHERE id = ?1 AND call_key IS NULL AND parent_chat_id IS NULL", json!([id, rp_applet_guest::uuid_v4()]))?;
    let rows = query(ctx, "SELECT call_key FROM chats WHERE id = ?1 AND parent_chat_id IS NULL", json!([id]))?;
    match rows.first().map(|row| &row["call_key"]) {
        Some(Value::String(key)) => Ok(json!({ "key": key })),
        _ => Err(MethodError::coded("not_found", "no such chat, or it is an agent's own")),
    }
}

/// Whether the chat is that of an agent another chat called.
pub fn is_called(ctx: &Ctx, id: &str) -> R<bool> {
    migrate(ctx)?;
    Ok(!query(ctx, "SELECT id FROM chats WHERE id = ?1 AND parent_chat_id IS NOT NULL", json!([id]))?.is_empty())
}

/// The chat's program is a new one: the next to use the chat's key is it.
pub fn program_started(ctx: &Ctx, id: &str) -> R<()> {
    migrate(ctx)?;
    execute(ctx, "UPDATE chats SET call_conversation = NULL WHERE id = ?1", json!([id]))?;
    Ok(())
}

/// The model of a chat calls agents. Only the program of that chat can: Core
/// says which conversation calls, and the chat's key belongs to the first one
/// that uses it. A page of the chat carries the calls out.
pub fn call_agents(ctx: &Ctx, params: Value) -> R {
    let conversation = match rp_applet_guest::caller() {
        Some(caller) if caller.kind == "agent" => caller.agent.map(|agent| agent.conversation).filter(|id| !id.is_empty()),
        _ => None,
    }
    .ok_or_else(|| refused("Only the agent of a chat can call other agents, from that chat."))?;
    let key = text(&params, "key")?;
    let calls = params["calls"].as_array().filter(|calls| !calls.is_empty()).ok_or_else(|| bad("calls is a list of {agent, request}"))?;
    let readings = readings_of(&params)?.unwrap_or(0);
    let mut wanted = Vec::new();
    for call in calls {
        let request = text(call, "request")?;
        if request.len() > MAX_REQUEST {
            return Err(bad("a request is at most 20,000 bytes; put long material in a file and name it"));
        }
        let agent = text(call, "agent")?.trim_start_matches('@').trim();
        if wanted.iter().any(|(other, _): &(&str, &str)| other.eq_ignore_ascii_case(agent)) {
            return Err(bad(&format!("{agent} is called twice; put both parts in one request")));
        }
        wanted.push((agent, request));
    }
    migrate(ctx)?;
    let chat = query(ctx, "SELECT id, parent_chat_id, call_budget, COALESCE(person_at, 0) AS person_at FROM chats WHERE call_key = ?1", json!([key]))?;
    let chat = chat.first().ok_or_else(|| refused("This key names no chat."))?;
    if !chat["parent_chat_id"].is_null() {
        return Err(refused("An agent that was called cannot call others. Say in your report what you need."));
    }
    let id = chat["id"].as_str().unwrap_or_default();
    if execute(ctx, "UPDATE chats SET call_conversation = ?2 WHERE id = ?1 AND (call_conversation IS NULL OR call_conversation = ?2)", json!([id, conversation]))? == 0 {
        return Err(refused("This key belongs to another chat."));
    }
    let count = |sql: &str, values: Value| -> R<i64> { Ok(query(ctx, sql, values)?.first().and_then(|row| row["n"].as_i64()).unwrap_or(0)) };
    let working = count("SELECT COUNT(*) AS n FROM calls WHERE parent_chat_id = ?1 AND state IN ('requested', 'starting', 'running')", json!([id]))?;
    if working as usize + wanted.len() > MAX_WORKING {
        return Err(refused(format!("At most {MAX_WORKING} agents work for one chat at a time, and {working} work now. End your turn; their reports come to you.")));
    }
    let used = count("SELECT COALESCE(SUM(tokens), 0) AS n FROM calls WHERE parent_chat_id = ?1", json!([id]))?;
    if used >= chat["call_budget"].as_i64().unwrap_or(0) {
        return Err(refused("The agents of this chat have used the tokens they may. Tell the person: they can press Go on above the chat."));
    }
    let rounds = count("SELECT COUNT(DISTINCT group_id || ':' || stage) AS n FROM calls WHERE parent_chat_id = ?1 AND made_by = 'chat' AND created_at > ?2", json!([id, chat["person_at"]]))?;
    if rounds >= MAX_ROUNDS {
        return Err(refused(format!("You have called agents {MAX_ROUNDS} times since the person last wrote. Tell the person where the work stands and ask how to go on.")));
    }
    let mut values = vec![json!(rp_applet_guest::uuid_v4()), json!(id), json!(now()), json!(readings)];
    let mut rows = Vec::new();
    for (agent, request) in &wanted {
        values.extend([json!(format!("call-{}", rp_applet_guest::uuid_v4())), json!(agent), json!(request)]);
        let at = values.len();
        rows.push(format!("(?{}, ?1, ?2, '', '', 'requested', ?3, 'chat', ?{}, ?{}, ?4)", at - 2, at - 1, at));
    }
    execute(ctx, &format!("INSERT INTO calls (id, group_id, parent_chat_id, chat_id, text, state, created_at, made_by, agent, request, readings) VALUES {}", rows.join(", ")), Value::Array(values))?;
    // The page looks when the chat's turn ends as well, so a lost event only delays it.
    let _ = ctx.op("eventEmit", json!({ "name": CALLS_EVENT, "payload": { "resourceId": ctx.resource_id } }));
    Ok(json!({ "called": wanted.iter().map(|(agent, _)| agent).collect::<Vec<_>>(), "next": "They work now. Tell the person in a sentence what you asked for and end your turn. Their reports come to you as the next message; do not wait or ask for them." }))
}

/// One page takes a call the chat's model made, to start it.
pub fn claim_call(ctx: &Ctx, params: Value) -> R {
    let id = text(&params, "id")?;
    migrate(ctx)?;
    let at = now();
    let changed = execute(ctx, "UPDATE calls SET state = 'starting', claimed_at = ?2 WHERE id = ?1 AND held = 0 AND (state = 'requested' OR (state = 'starting' AND claimed_at < ?3))", json!([id, at, at - CLAIM_MS]))?;
    Ok(json!({ "claimed": changed > 0 }))
}

/// The taken call goes to the agent's chat `chatId`. False when it was stopped meanwhile.
pub fn start_call(ctx: &Ctx, params: Value) -> R {
    let id = text(&params, "id")?;
    migrate(ctx)?;
    let changed = execute(ctx, "UPDATE calls SET state = 'running', chat_id = ?2, claimed_at = ?3 WHERE id = ?1 AND state = 'starting' AND held = 0", json!([id, text(&params, "chatId")?, now()]))?;
    Ok(json!({ "started": changed > 0 }))
}

/// Stop all: nothing of this chat's calls goes on, and requests that still wait
/// for an agent's turn are taken back. The page ends the turns that run.
pub fn stop_calls(ctx: &Ctx, params: Value) -> R {
    let id = text(&params, "id")?;
    migrate(ctx)?;
    ctx.op(
        "resourceDb.batch",
        json!({ "database": crate::DB, "statements": [
            { "sql": "DELETE FROM queue WHERE state = 'queued' AND EXISTS (SELECT 1 FROM calls c WHERE c.parent_chat_id = ?1 AND c.delivered_at IS NULL AND c.chat_id = queue.chat_id AND instr(queue.payload, c.id) > 0)", "params": [id] },
            { "sql": "UPDATE calls SET held = 1, state = CASE WHEN state IN ('requested', 'starting', 'running') THEN 'stopped' ELSE state END, report = CASE WHEN state IN ('requested', 'starting', 'running') THEN 'You stopped it.' ELSE report END, settled_at = COALESCE(settled_at, ?2) WHERE parent_chat_id = ?1 AND delivered_at IS NULL", "params": [id, now()] },
        ] }),
    )?;
    Ok(json!({ "ok": true }))
}

/// The person lets the agents of a chat use more: as much again over what they have used.
pub fn allow_more(ctx: &Ctx, params: Value) -> R {
    if rp_applet_guest::caller().is_some_and(|caller| caller.kind == "agent") {
        return Err(refused("Only a person lets agents use more."));
    }
    let id = text(&params, "id")?;
    migrate(ctx)?;
    execute(ctx, "UPDATE chats SET call_budget = MAX(call_budget, (SELECT COALESCE(SUM(tokens), 0) FROM calls WHERE parent_chat_id = ?1)) + ?2 WHERE id = ?1", json!([id, MORE_TOKENS]))?;
    Ok(json!({ "ok": true }))
}

/// A deleted chat calls no one and answers no one; its agents' chats stay, on their own.
pub fn forget(ctx: &Ctx, id: &str) -> R<()> {
    execute(ctx, "DELETE FROM calls WHERE parent_chat_id = ?1 OR chat_id = ?1", json!([id]))?;
    execute(ctx, "UPDATE chats SET parent_chat_id = NULL WHERE parent_chat_id = ?1", json!([id]))?;
    Ok(())
}

/// The models and modes a provider listed in a chat here, for choosing an agent's.
pub fn save_options(ctx: &Ctx, params: Value) -> R {
    let provider = text(&params, "agentId")?;
    let list = |key: &str| params[key].as_array().map(|list| Value::Array(list.iter().take(500).cloned().collect()).to_string()).unwrap_or_else(|| "[]".into());
    migrate(ctx)?;
    execute(
        ctx,
        "INSERT INTO provider_options (agent_id, models, modes) VALUES (?1, ?2, ?3)
         ON CONFLICT(agent_id) DO UPDATE SET models = excluded.models, modes = excluded.modes",
        json!([provider, list("models"), list("modes")]),
    )?;
    Ok(json!({ "ok": true }))
}

pub fn list_options(ctx: &Ctx, _params: Value) -> R {
    migrate(ctx)?;
    let rows = query(ctx, "SELECT agent_id, models, modes FROM provider_options", json!([]))?;
    let options: Vec<Value> = rows.iter().map(|row| json!({ "agentId": row["agent_id"], "models": crate::stored(row, "models"), "modes": crate::stored(row, "modes") })).collect();
    Ok(json!({ "options": options }))
}
