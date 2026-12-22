//! Agents called from a chat. The agents are the Agents Applet's; a call, its
//! state and its report are kept here, on this device only
//! (docs/agent-teams-phase1-plan.md, section 4).
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

use crate::{bad, execute, migrate, now, query, text, R};

const AGENTS: &str = "@rightplace/agent";
const AGENT_TYPE: &str = "rightplace.agent.agent";
const MAX_IN_ONE_MESSAGE: usize = 8;

/// The agents of the project; none when the Agents Applet is not there.
pub fn list_saved_agents(ctx: &Ctx, params: Value) -> R {
    let project = text(&params, "projectId")?;
    match ctx.op("methods.invoke", json!({ "name": format!("{AGENTS}.list"), "params": { "projectId": project } })) {
        Ok(listed) => Ok(json!({ "available": true, "agents": listed["agents"] })),
        Err(_) => Ok(json!({ "available": false, "agents": [] })),
    }
}

/// A method of one agent. A global method names only a Resource it has listed.
fn ask_agent(ctx: &Ctx, verb: &str, params: &Value, mut rest: Value) -> R {
    let agent = text(params, "agent")?;
    ctx.op("resources.listByType", json!({ "resourceType": AGENT_TYPE }))?;
    rest["resourceId"] = json!(agent);
    Ok(ctx.op("methods.invoke", json!({ "name": format!("{AGENTS}.{verb}"), "params": rest }))?)
}

pub fn get_saved_agent(ctx: &Ctx, params: Value) -> R {
    ask_agent(ctx, "get", &params, json!({}))
}

pub fn note_for_agent(ctx: &Ctx, params: Value) -> R {
    ask_agent(ctx, "remember", &params, json!({ "text": text(&params, "text")?, "chatId": params["chatId"], "chatTitle": params["chatTitle"] }))
}

pub fn create_saved_agent(ctx: &Ctx, params: Value) -> R {
    Ok(ctx.op("methods.invoke", json!({ "name": format!("{AGENTS}.create"), "params": { "projectId": text(&params, "projectId")?, "name": text(&params, "name")? } }))?)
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

fn call_json(row: &Value) -> Value {
    json!({
        "id": row["id"], "groupId": row["group_id"], "parentChatId": row["parent_chat_id"], "chatId": row["chat_id"],
        "text": row["text"], "state": row["state"], "report": row["report"], "createdAt": row["created_at"],
    })
}

/// The calls whose message has not gone on to its chat yet.
pub fn list_calls(ctx: &Ctx, _params: Value) -> R {
    migrate(ctx)?;
    let rows = query(ctx, "SELECT * FROM calls WHERE delivered_at IS NULL ORDER BY created_at, id", json!([]))?;
    Ok(json!({ "calls": rows.iter().map(call_json).collect::<Vec<_>>() }))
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
    let changed = execute(ctx, "UPDATE calls SET state = ?2, report = ?3, settled_at = ?4 WHERE id = ?1 AND state = 'running'", json!([id, state, params["report"], now()]))?;
    Ok(json!({ "settled": changed > 0 }))
}

/// The message of a group may go on: nobody has taken it, no agent of it works, and one answered.
const READY: &str = "EXISTS (SELECT 1 FROM calls c WHERE c.group_id = ?1 AND c.state = 'reported')
  AND NOT EXISTS (SELECT 1 FROM calls c WHERE c.group_id = ?1 AND (c.state = 'running' OR c.delivered_at IS NOT NULL))";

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
                WHERE {READY}"), "params": [group, queued, message, now()] },
            { "sql": "UPDATE calls SET delivered_at = ?2 WHERE group_id = ?1 AND EXISTS (SELECT 1 FROM queue WHERE id = ?3)", "params": [group, now(), queued] },
        ] }),
    )?;
    let sent = !query(ctx, "SELECT id FROM queue WHERE id = ?1", json!([queued]))?.is_empty();
    Ok(json!({ "sent": sent }))
}

/// Takes a message's calls away without sending anything on, when no agent of it works.
pub fn dismiss_calls(ctx: &Ctx, params: Value) -> R {
    let group = text(&params, "groupId")?;
    migrate(ctx)?;
    let changed = execute(
        ctx,
        "UPDATE calls SET delivered_at = ?2 WHERE group_id = ?1 AND delivered_at IS NULL AND NOT EXISTS (SELECT 1 FROM calls c WHERE c.group_id = ?1 AND c.state = 'running')",
        json!([group, now()]),
    )?;
    Ok(json!({ "dismissed": changed > 0 }))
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
