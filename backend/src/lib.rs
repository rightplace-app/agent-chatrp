//! Agent Chat methods. Agents are Core's (Settings > AI tools); this module
//! keeps the chat index on this device and forwards to the `agents.*` rows.
//! Design: rightplace-project docs/proposals/2026-12-19-acp-client-design.md §4.2.
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

mod calls;
mod team_runs;

type R<T = Value> = Result<T, MethodError>;

const APPLET_ID: &str = "@rightplace/agent-chat";
/// The chat index: device-only (`deviceOnly`, no synced tables), decision D3.
const DB: &str = "chats";
/// Core's own entry in the list of tool servers for chats.
const RIGHTPLACE_TOOLS: &str = "rightplace";
const OUTPUT_EVENT: &str = "@rightplace/agent-chat.output";
const STATUS_EVENT: &str = "@rightplace/agent-chat.status";
const SCHEMA: &str = "CREATE TABLE chats (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  agent_session_id TEXT,
  title TEXT NOT NULL DEFAULT '',
  folder_id TEXT,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL
);";

/// Who set a chat's title, lowest rank first: `first` (the first message,
/// the fallback), `agent` (the provider's own title, ACP
/// `session_info_update`) and `person` (a rename). A title replaces the stored
/// one only when its rank is at least the stored rank, so the order in which
/// saves arrive does not matter.
const TITLE_BY_COLUMN: &str = "ALTER TABLE chats ADD COLUMN title_by TEXT NOT NULL DEFAULT ''";
/// When the person archived the chat (ms); NULL while it is in the list.
const ARCHIVED_COLUMN: &str = "ALTER TABLE chats ADD COLUMN archived_at INTEGER";
/// The folder the chat's provider runs in, relative to the project folder
/// ('' or NULL: the project folder itself). Fixed once the chat is saved.
const CWD_COLUMN: &str = "ALTER TABLE chats ADD COLUMN cwd TEXT";
/// When the person last looked at the chat (ms). A chat whose last activity
/// is later shows as unread. Existing chats count as seen.
const SEEN_COLUMN: &str = "ALTER TABLE chats ADD COLUMN seen_at INTEGER";
const SEEN_BACKFILL: &str = "UPDATE chats SET seen_at = last_used_at WHERE seen_at IS NULL";
/// Messages that wait for a chat's turn to end, in the order they go out. A
/// page that shows the chat sends them: it claims a row (`sending`) with the
/// JSON-RPC id its prompt will carry, and removes it once Core's journal shows
/// that prompt. `payload` is the message without its attachments' bytes, which
/// are in `data` (a JSON array of base64, in the attachments' order), so that
/// listing the queue stays small.
const QUEUE_TABLE: &str = "CREATE TABLE queue (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  payload TEXT NOT NULL,
  data TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued',
  claimed_by TEXT,
  claimed_at INTEGER,
  request_id INTEGER,
  start_seq INTEGER,
  created_at INTEGER NOT NULL
);";
const QUEUE_INDEX: &str = "CREATE INDEX queue_chat ON queue (chat_id, position)";
/// Why the chat's queue does not go out by itself; NULL while it does.
const PAUSED_COLUMN: &str = "ALTER TABLE chats ADD COLUMN queue_paused TEXT";
/// The chat an agent was called from, the agent as it is drawn (JSON `{id,name,color}`),
/// and which identity text its provider has (a hash).
const PARENT_COLUMN: &str = "ALTER TABLE chats ADD COLUMN parent_chat_id TEXT";
const PROFILE_COLUMN: &str = "ALTER TABLE chats ADD COLUMN profile TEXT";
const IDENTITY_COLUMN: &str = "ALTER TABLE chats ADD COLUMN identity TEXT";
/// One row per agent a message called (`calls.rs`).
const CALLS_TABLE: &str = "CREATE TABLE calls (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  parent_chat_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  text TEXT NOT NULL,
  state TEXT NOT NULL,
  report TEXT,
  created_at INTEGER NOT NULL,
  settled_at INTEGER,
  delivered_at INTEGER
);";
const CALLS_INDEX: &str = "CREATE INDEX calls_group ON calls (group_id)";
const OPTIONS_TABLE: &str = "CREATE TABLE provider_options (agent_id TEXT PRIMARY KEY, models TEXT NOT NULL, modes TEXT NOT NULL);";
/// A chat whose own model calls agents (`callAgents`): the key that names the
/// chat, the conversation of Core's that uses it, how many tokens its agents
/// may use, and when the person last wrote in it.
const CALL_KEY_COLUMN: &str = "ALTER TABLE chats ADD COLUMN call_key TEXT";
const CALL_CONVERSATION_COLUMN: &str = "ALTER TABLE chats ADD COLUMN call_conversation TEXT";
const CALL_BUDGET_COLUMN: &str = "ALTER TABLE chats ADD COLUMN call_budget INTEGER NOT NULL DEFAULT 2000000";
const PERSON_AT_COLUMN: &str = "ALTER TABLE chats ADD COLUMN person_at INTEGER";
/// Who made a call (`person` or `chat`), the agent and the request as the
/// chat's model gave them, the tokens its turn used, whether it was held by
/// Stop all, and when a page took it to start it.
const CALLS_OF_CHATS: [&str; 6] = [
    "ALTER TABLE calls ADD COLUMN made_by TEXT NOT NULL DEFAULT 'person'",
    "ALTER TABLE calls ADD COLUMN agent TEXT",
    "ALTER TABLE calls ADD COLUMN request TEXT",
    "ALTER TABLE calls ADD COLUMN tokens INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE calls ADD COLUMN held INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE calls ADD COLUMN claimed_at INTEGER",
];
/// Calls whose agents read each other's answers: which time this is (1: each
/// alone), how often they are to read, and who decides (`chat` or `person`).
const ROUNDS_OF_CALLS: [&str; 5] = [
    "ALTER TABLE calls ADD COLUMN stage INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE calls ADD COLUMN readings INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE calls ADD COLUMN decider TEXT NOT NULL DEFAULT 'chat'",
    // A team's run: where it stands (JSON, the same on every call of the message), and the step a call is of.
    "ALTER TABLE calls ADD COLUMN team TEXT",
    "ALTER TABLE calls ADD COLUMN step INTEGER NOT NULL DEFAULT 0",
];
const CHAT_BY_ID: &str = "SELECT chats.*, (SELECT COUNT(*) FROM queue WHERE queue.chat_id = chats.id) AS waiting FROM chats WHERE id = ?1";
const MAX_QUEUED: i64 = 20;
/// A provider takes at most 1 MiB in one message (Core's `agents.write`).
const MAX_QUEUED_BYTES: usize = 1 << 20;
/// Folders not offered in the folder list: hidden ones and package caches.
const SKIPPED_FOLDERS: [&str; 3] = ["node_modules", "target", "dist"];
/// The largest file `readFile` returns (a mention sent as embedded context).
const MAX_READ_BYTES: u64 = 256 * 1024;
/// How many folders up a chat's folder is looked for a repository.
const MAX_REPOSITORY_DEPTH: usize = 16;
/// A drop's files: how many, how large one may be, and how much all together
/// (a method result is at most 16 MiB of base64).
const MAX_DROP_FILES: usize = 10;
const MAX_DROP_FILE_BYTES: u64 = 5 * 1024 * 1024;
const MAX_DROP_BYTES: u64 = 11 * 1024 * 1024;
const DROP_CHUNK_BYTES: u64 = 768 * 1024;

rp_applet_guest::methods! {
    health => health,
    listAgents => list_agents,
    listChats => list_chats,
    saveChat => save_chat,
    deleteChat => delete_chat,
    listFolders => list_folders,
    gitState => git_state,
    listWorktrees => list_worktrees,
    createWorktree => create_worktree,
    lockWorktree => lock_worktree,
    removeWorktree => remove_worktree,
    listEntries => list_entries,
    readFile => read_file,
    readDrop => read_drop,
    archiveChat => archive_chat,
    listQueue => list_queue,
    addQueued => add_queued,
    editQueued => edit_queued,
    moveQueued => move_queued,
    removeQueued => remove_queued,
    claimQueued => claim_queued,
    releaseQueued => release_queued,
    pauseQueue => pause_queue,
    startAgent => start_agent,
    sendToAgent => send_to_agent,
    stopAgent => stop_agent,
    readChat => read_chat,
    forgetChat => forget_chat,
    listSavedAgents => list_saved_agents,
    getSavedAgent => get_saved_agent,
    noteForAgent => note_for_agent,
    setCalled => set_called,
    setIdentity => set_identity,
    listCalls => list_calls,
    addCalls => add_calls,
    settleCall => settle_call,
    sendReports => send_reports,
    dismissCalls => dismiss_calls,
    saveOptions => save_options,
    listOptions => list_options,
    callAgents => call_agents,
    callKey => call_key,
    claimCall => claim_call,
    startCall => start_call,
    stopCalls => stop_calls,
    allowMore => allow_more,
    setRound => set_round,
    nextStage => next_stage,
    startTeam => start_team,
    advanceTeam => advance_team,
    noteTeam => note_team,
    getSavedTeam => get_saved_team,
    keepPlan => keep_plan,
    judgePlan => judge_plan,
}

use team_runs::{advance_team, get_saved_team, judge_plan, keep_plan, note_team, start_team};
use calls::{add_calls, allow_more, call_agents, call_key, claim_call, dismiss_calls, get_saved_agent, list_calls, next_stage, list_options, list_saved_agents, note_for_agent, save_options, send_reports, set_called, set_identity, set_round, settle_call, start_call, stop_calls};

fn bad(message: &str) -> MethodError {
    MethodError::coded("invalid_argument", message)
}

fn text<'a>(params: &'a Value, key: &str) -> Result<&'a str, MethodError> {
    params.get(key).and_then(Value::as_str).filter(|value| !value.is_empty()).ok_or_else(|| bad(&format!("{key} is required")))
}

fn opt_text(params: &Value, key: &str) -> Option<String> {
    params.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn now() -> i64 {
    rp_applet_guest::now_ms() as i64
}

fn migrate(ctx: &Ctx) -> Result<(), MethodError> {
    ctx.op("resourceDb.migrate", json!({ "database": DB, "migrations": [{ "id": "001", "sql": SCHEMA }, { "id": "002", "sql": TITLE_BY_COLUMN }, { "id": "003", "sql": ARCHIVED_COLUMN }, { "id": "004", "sql": CWD_COLUMN }, { "id": "005", "sql": SEEN_COLUMN }, { "id": "006", "sql": SEEN_BACKFILL }, { "id": "007", "sql": QUEUE_TABLE }, { "id": "008", "sql": QUEUE_INDEX }, { "id": "009", "sql": PAUSED_COLUMN }, { "id": "010", "sql": PARENT_COLUMN }, { "id": "011", "sql": PROFILE_COLUMN }, { "id": "012", "sql": IDENTITY_COLUMN }, { "id": "013", "sql": CALLS_TABLE }, { "id": "014", "sql": CALLS_INDEX }, { "id": "015", "sql": OPTIONS_TABLE },
        { "id": "016", "sql": CALL_KEY_COLUMN }, { "id": "017", "sql": CALL_CONVERSATION_COLUMN }, { "id": "018", "sql": CALL_BUDGET_COLUMN }, { "id": "019", "sql": PERSON_AT_COLUMN },
        { "id": "020", "sql": CALLS_OF_CHATS[0] }, { "id": "021", "sql": CALLS_OF_CHATS[1] }, { "id": "022", "sql": CALLS_OF_CHATS[2] },
        { "id": "023", "sql": CALLS_OF_CHATS[3] }, { "id": "024", "sql": CALLS_OF_CHATS[4] }, { "id": "025", "sql": CALLS_OF_CHATS[5] },
        { "id": "026", "sql": ROUNDS_OF_CALLS[0] }, { "id": "027", "sql": ROUNDS_OF_CALLS[1] }, { "id": "028", "sql": ROUNDS_OF_CALLS[2] },
        { "id": "029", "sql": ROUNDS_OF_CALLS[3] }, { "id": "030", "sql": ROUNDS_OF_CALLS[4] }] }))?;
    Ok(())
}

fn chat_json(row: &Value) -> Value {
    json!({
        "id": row["id"], "agentId": row["agent_id"], "agentSessionId": row["agent_session_id"],
        "title": row["title"], "titleBy": row["title_by"], "folderId": row["folder_id"],
        "createdAt": row["created_at"], "lastUsedAt": row["last_used_at"],
        "archivedAt": row.get("archived_at").cloned().unwrap_or(Value::Null),
        "cwd": row.get("cwd").cloned().unwrap_or(Value::Null),
        "seenAt": row.get("seen_at").cloned().unwrap_or(Value::Null),
        "waiting": row.get("waiting").and_then(Value::as_i64).unwrap_or(0),
        "parentChatId": row.get("parent_chat_id").cloned().unwrap_or(Value::Null),
        "profile": stored(row, "profile"),
        "identity": row.get("identity").cloned().unwrap_or(Value::Null),
    })
}

fn health(ctx: &Ctx, _params: Value) -> R {
    let applet = if ctx.applet_id.is_empty() { APPLET_ID.to_owned() } else { ctx.applet_id.clone() };
    Ok(json!({ "ok": true, "appletId": applet }))
}

fn list_agents(ctx: &Ctx, _params: Value) -> R {
    Ok(ctx.op("agents.list", json!({}))?)
}

fn list_chats(ctx: &Ctx, _params: Value) -> R {
    migrate(ctx)?;
    let rows = ctx.op(
        "resourceDb.query",
        json!({ "database": DB, "sql": "SELECT chats.*, (SELECT COUNT(*) FROM queue WHERE queue.chat_id = chats.id) AS waiting FROM chats ORDER BY last_used_at DESC, created_at DESC", "params": [] }),
    )?;
    let chats: Vec<Value> = rows.as_array().map(|rows| rows.iter().map(chat_json).collect()).unwrap_or_default();
    Ok(json!({ "chats": chats }))
}

fn save_chat(ctx: &Ctx, params: Value) -> R {
    let chat = params.get("chat").filter(|chat| chat.is_object()).ok_or_else(|| bad("chat is required"))?;
    let id = text(chat, "id")?;
    let agent_id = text(chat, "agentId")?;
    let cwd = chat_folder(chat.get("cwd"))?;
    // Only activity (a sent message, a finished turn) moves the chat's time;
    // saving its session id or title does not. `seen` marks it looked at.
    let touch = chat.get("touch").and_then(Value::as_bool).unwrap_or(false);
    let seen = chat.get("seen").and_then(Value::as_bool).unwrap_or(false);
    // The person wrote in the chat: its own model may call agents for another while.
    let person = chat.get("person").and_then(Value::as_bool).unwrap_or(false);
    let title_by = match opt_text(chat, "titleBy").as_deref() {
        None => None,
        Some(by @ ("first" | "agent" | "person")) => Some(by.to_owned()),
        Some(_) => return Err(bad("titleBy is first, agent or person")),
    };
    migrate(ctx)?;
    let at = now();
    ctx.op(
        "resourceDb.execute",
        json!({
            "database": DB,
            "sql": "INSERT INTO chats (id, agent_id, agent_session_id, title, title_by, folder_id, created_at, last_used_at, cwd, seen_at, person_at)
                    VALUES (?1, ?2, ?3, COALESCE(?4, ''), COALESCE(?7, ''), ?5, ?6, ?6, ?8, ?6, ?6)
                    ON CONFLICT(id) DO UPDATE SET
                      identity = CASE WHEN chats.profile IS NULL AND excluded.agent_session_id IS NOT NULL AND chats.agent_session_id IS NOT NULL AND excluded.agent_session_id <> chats.agent_session_id THEN NULL ELSE chats.identity END,
                      person_at = CASE WHEN ?11 = 1 THEN excluded.person_at ELSE chats.person_at END,
                      agent_session_id = COALESCE(excluded.agent_session_id, chats.agent_session_id),
                      title = CASE WHEN ?4 IS NULL OR (CASE COALESCE(?7, '') WHEN 'person' THEN 3 WHEN 'agent' THEN 2 WHEN 'first' THEN 1 ELSE 0 END) < (CASE chats.title_by WHEN 'person' THEN 3 WHEN 'agent' THEN 2 WHEN 'first' THEN 1 ELSE 0 END) THEN chats.title ELSE excluded.title END,
                      title_by = CASE WHEN ?4 IS NULL OR (CASE COALESCE(?7, '') WHEN 'person' THEN 3 WHEN 'agent' THEN 2 WHEN 'first' THEN 1 ELSE 0 END) < (CASE chats.title_by WHEN 'person' THEN 3 WHEN 'agent' THEN 2 WHEN 'first' THEN 1 ELSE 0 END) THEN chats.title_by ELSE excluded.title_by END,
                      folder_id = COALESCE(excluded.folder_id, chats.folder_id),
                      cwd = COALESCE(chats.cwd, excluded.cwd),
                      last_used_at = CASE WHEN ?9 = 1 THEN excluded.last_used_at ELSE chats.last_used_at END,
                      seen_at = CASE WHEN ?10 = 1 THEN excluded.last_used_at ELSE chats.seen_at END",
            "params": [id, agent_id, opt_text(chat, "agentSessionId"), opt_text(chat, "title"), opt_text(chat, "folderId"), at, title_by, cwd, i64::from(touch), i64::from(seen), i64::from(person)],
        }),
    )?;
    let rows = ctx.op("resourceDb.query", json!({ "database": DB, "sql": CHAT_BY_ID, "params": [id] }))?;
    let row = rows.as_array().and_then(|rows| rows.first()).cloned().ok_or_else(|| MethodError::coded("not_found", "chat not saved"))?;
    Ok(json!({ "chat": chat_json(&row) }))
}

fn delete_chat(ctx: &Ctx, params: Value) -> R {
    let id = text(&params, "id")?;
    migrate(ctx)?;
    execute(ctx, "DELETE FROM queue WHERE chat_id = ?1", json!([id]))?;
    calls::forget(ctx, id)?;
    let changed = execute(ctx, "DELETE FROM chats WHERE id = ?1", json!([id]))?;
    Ok(json!({ "deleted": changed > 0 }))
}

/// An archived chat sends nothing: messages that wait are paused with it.
const ARCHIVE: &str = "UPDATE chats SET archived_at = ?2,
  queue_paused = CASE WHEN ?2 IS NOT NULL AND EXISTS (SELECT 1 FROM queue WHERE queue.chat_id = chats.id) THEN 'archived' ELSE queue_paused END
  WHERE id = ?1";

fn execute(ctx: &Ctx, sql: &str, params: Value) -> Result<u64, MethodError> {
    // Core answers with the number of changed rows itself.
    ctx.op("resourceDb.execute", json!({ "database": DB, "sql": sql, "params": params }))?
        .as_u64()
        .ok_or_else(|| MethodError::coded("failed", "the database did not say how many rows changed"))
}

fn query(ctx: &Ctx, sql: &str, params: Value) -> Result<Vec<Value>, MethodError> {
    let rows = ctx.op("resourceDb.query", json!({ "database": DB, "sql": sql, "params": params }))?;
    Ok(rows.as_array().cloned().unwrap_or_default())
}

fn stored(row: &Value, column: &str) -> Value {
    row[column].as_str().and_then(|text| serde_json::from_str(text).ok()).unwrap_or(Value::Null)
}

/// The messages waiting in a chat, in order, without their attachments' bytes.
fn list_queue(ctx: &Ctx, params: Value) -> R {
    let id = text(&params, "id")?;
    migrate(ctx)?;
    let rows = query(ctx, "SELECT id, payload, state, claimed_at, request_id, start_seq, created_at FROM queue WHERE chat_id = ?1 ORDER BY position", json!([id]))?;
    let rows: Vec<Value> = rows
        .iter()
        .map(|row| {
            json!({
                "id": row["id"], "state": row["state"], "message": stored(row, "payload"), "claimedAt": row["claimed_at"],
                "requestId": row["request_id"], "startSeq": row["start_seq"], "createdAt": row["created_at"],
            })
        })
        .collect();
    let chat = query(ctx, "SELECT queue_paused FROM chats WHERE id = ?1", json!([id]))?;
    Ok(json!({ "rows": rows, "paused": chat.first().map(|chat| chat["queue_paused"].clone()).unwrap_or(Value::Null) }))
}

/// Puts a message last in a chat's queue.
fn add_queued(ctx: &Ctx, params: Value) -> R {
    let id = text(&params, "id")?;
    let queued_id = text(&params, "queuedId")?;
    let message = params.get("message").filter(|message| message.is_object()).ok_or_else(|| bad("message is required"))?.to_string();
    let data = params.get("data").filter(|data| data.is_array()).cloned().unwrap_or_else(|| json!([])).to_string();
    if message.len() + data.len() > MAX_QUEUED_BYTES {
        return Err(MethodError::coded("too_large", "This message is too large to wait. Send it when the turn ends, or with fewer attachments."));
    }
    migrate(ctx)?;
    let added = execute(
        ctx,
        "INSERT INTO queue (id, chat_id, position, payload, data, created_at)
         SELECT ?1, ?2, COALESCE((SELECT MAX(position) FROM queue WHERE chat_id = ?2), 0) + 1, ?3, ?4, ?5
         WHERE (SELECT COUNT(*) FROM queue WHERE chat_id = ?2) < ?6",
        json!([queued_id, id, message, data, now(), MAX_QUEUED]),
    )?;
    if added == 0 {
        return Err(MethodError::coded("queue_full", format!("At most {MAX_QUEUED} messages can wait in one chat.")));
    }
    Ok(json!({ "ok": true }))
}

/// Changes the text of a message that still waits; `edited: false` when it no longer does.
fn edit_queued(ctx: &Ctx, params: Value) -> R {
    let queued_id = text(&params, "queuedId")?;
    let changes = params.get("message").and_then(Value::as_object).ok_or_else(|| bad("message is required"))?;
    migrate(ctx)?;
    let rows = query(ctx, "SELECT payload, length(data) AS data_length FROM queue WHERE id = ?1 AND state = 'queued'", json!([queued_id]))?;
    let Some(row) = rows.first() else { return Ok(json!({ "edited": false })) };
    let mut message = stored(row, "payload");
    for key in ["text", "typed", "mentions"] {
        if let Some(value) = changes.get(key) {
            message[key] = value.clone();
        }
    }
    let message = message.to_string();
    if message.len() + row["data_length"].as_u64().unwrap_or(0) as usize > MAX_QUEUED_BYTES {
        return Err(MethodError::coded("too_large", "This message is too large to wait."));
    }
    let edited = execute(ctx, "UPDATE queue SET payload = ?2 WHERE id = ?1 AND state = 'queued'", json!([queued_id, message]))?;
    Ok(json!({ "edited": edited > 0 }))
}

/// Puts a waiting message before the message `before`, or last without it.
fn move_queued(ctx: &Ctx, params: Value) -> R {
    let id = text(&params, "id")?;
    let queued_id = text(&params, "queuedId")?;
    let before = opt_text(&params, "before");
    migrate(ctx)?;
    let rows = query(ctx, "SELECT id FROM queue WHERE chat_id = ?1 ORDER BY position", json!([id]))?;
    let mut order: Vec<String> = rows.iter().filter_map(|row| row["id"].as_str()).map(str::to_owned).collect();
    let Some(from) = order.iter().position(|row| row == queued_id) else { return Ok(json!({ "ok": true })) };
    let moved = order.remove(from);
    let to = before.and_then(|before| order.iter().position(|row| *row == before)).unwrap_or(order.len());
    order.insert(to, moved);
    // One statement, so no page can claim a message while the order is half written.
    let cases: String = (0..order.len()).map(|n| format!(" WHEN ?{} THEN {}", n + 2, n + 1)).collect();
    let mut values = vec![json!(id)];
    values.extend(order.iter().map(|row| json!(row)));
    execute(ctx, &format!("UPDATE queue SET position = CASE id{cases} ELSE position END WHERE chat_id = ?1"), Value::Array(values))?;
    Ok(json!({ "ok": true }))
}

fn remove_queued(ctx: &Ctx, params: Value) -> R {
    let queued_id = text(&params, "queuedId")?;
    migrate(ctx)?;
    execute(ctx, "DELETE FROM queue WHERE id = ?1", json!([queued_id]))?;
    Ok(json!({ "ok": true }))
}

/// One page takes a message to send it. Only one message of a chat is taken at
/// a time. Without `force` it must be the first and the queue not paused; with
/// it (the person sent this message now) neither matters.
const CLAIM: &str = "UPDATE queue SET state = 'sending', claimed_by = ?2, claimed_at = ?3, request_id = ?4, start_seq = ?5
  WHERE id = ?1 AND state = 'queued'
    AND NOT EXISTS (SELECT 1 FROM queue s WHERE s.chat_id = queue.chat_id AND s.state = 'sending')
    AND (?6 = 1 OR (
      position = (SELECT MIN(position) FROM queue f WHERE f.chat_id = queue.chat_id)
      AND (SELECT queue_paused FROM chats WHERE chats.id = queue.chat_id) IS NULL))";

fn claim_queued(ctx: &Ctx, params: Value) -> R {
    let queued_id = text(&params, "queuedId")?;
    let page = text(&params, "page")?;
    let request_id = params.get("requestId").and_then(Value::as_i64).ok_or_else(|| bad("requestId is required"))?;
    let start_seq = params.get("startSeq").and_then(Value::as_i64).ok_or_else(|| bad("startSeq is required"))?;
    let force = params.get("force").and_then(Value::as_bool).unwrap_or(false);
    migrate(ctx)?;
    if execute(ctx, CLAIM, json!([queued_id, page, now(), request_id, start_seq, i64::from(force)]))? == 0 {
        return Ok(json!({ "claimed": false }));
    }
    let rows = query(ctx, "SELECT payload, data FROM queue WHERE id = ?1", json!([queued_id]))?;
    let row = rows.first().ok_or_else(|| MethodError::coded("not_found", "the message is gone"))?;
    Ok(json!({ "claimed": true, "message": stored(row, "payload"), "data": stored(row, "data") }))
}

/// Puts a taken message back; it was not sent.
fn release_queued(ctx: &Ctx, params: Value) -> R {
    let queued_id = text(&params, "queuedId")?;
    migrate(ctx)?;
    execute(ctx, "UPDATE queue SET state = 'queued', claimed_by = NULL, claimed_at = NULL, request_id = NULL, start_seq = NULL WHERE id = ?1 AND state = 'sending'", json!([queued_id]))?;
    Ok(json!({ "ok": true }))
}

/// Holds a chat's queue for `reason`, or lets it go out again without one.
fn pause_queue(ctx: &Ctx, params: Value) -> R {
    let id = text(&params, "id")?;
    migrate(ctx)?;
    execute(ctx, "UPDATE chats SET queue_paused = ?2 WHERE id = ?1", json!([id, opt_text(&params, "reason").filter(|reason| !reason.is_empty())]))?;
    Ok(json!({ "ok": true }))
}

/// Archives a chat (`archived: true`) or puts it back in the list. Its record,
/// title and last use stay as they were.
fn archive_chat(ctx: &Ctx, params: Value) -> R {
    let id = text(&params, "id")?;
    let archived = params.get("archived").and_then(Value::as_bool).ok_or_else(|| bad("archived is required"))?;
    migrate(ctx)?;
    let at: Value = if archived { json!(now()) } else { Value::Null };
    ctx.op("resourceDb.execute", json!({ "database": DB, "sql": ARCHIVE, "params": [id, at] }))?;
    let rows = ctx.op("resourceDb.query", json!({ "database": DB, "sql": CHAT_BY_ID, "params": [id] }))?;
    let row = rows.as_array().and_then(|rows| rows.first()).cloned().ok_or_else(|| MethodError::coded("not_found", "no such chat"))?;
    Ok(json!({ "chat": chat_json(&row) }))
}

/// A folder relative to the project folder: `None` for the project folder
/// itself; refused when it is absolute or leaves the project (Core checks again).
fn relative_folder(value: Option<&Value>) -> Result<Option<String>, MethodError> {
    let path = match value {
        None | Some(Value::Null) => return Ok(None),
        Some(Value::String(path)) => path.trim_matches('/').to_owned(),
        Some(_) => return Err(bad("cwd must be a folder path")),
    };
    if path.is_empty() {
        return Ok(None);
    }
    if path.len() > 1024 || path.starts_with('/') || path.contains('\\') || path.contains('\0')
        || path.split('/').any(|part| part.is_empty() || part == "." || part == "..")
    {
        return Err(bad("cwd must be a folder inside the project"));
    }
    Ok(Some(path))
}

/// The folder a chat's agent runs in: inside the project as [`relative_folder`],
/// or an absolute path the person chose outside it. Core starts an agent at an
/// absolute path only for an Applet granted `fs:local:read`.
fn chat_folder(value: Option<&Value>) -> Result<Option<String>, MethodError> {
    match value.and_then(Value::as_str) {
        Some(path) if is_absolute(path) => {
            if path.len() > 1024 || path.contains('\0') || path.split(['/', '\\']).any(|part| part == "." || part == "..") {
                return Err(bad("cwd is not a folder path"));
            }
            Ok(Some(path.to_owned()))
        }
        _ => relative_folder(value),
    }
}

/// Absolute on macOS and Linux (`/a`) or Windows (`C:\a`, `\\server\share`).
fn is_absolute(path: &str) -> bool {
    let bytes = path.as_bytes();
    path.starts_with(['/', '\\'])
        || (bytes.len() > 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && matches!(bytes[2], b'/' | b'\\'))
}

/// RightPlace's tools, when Settings > Providers gives them to chats.
fn tools(ctx: &Ctx, start: &mut Value) -> R<()> {
    let servers = ctx.op("agents.mcpServers", json!({}))?;
    let servers = servers.get("servers").unwrap_or(&servers);
    if servers.as_array().is_some_and(|list| list.iter().any(|server| server["id"] == RIGHTPLACE_TOOLS && server["defaultOn"] == true)) {
        start["mcp"] = json!([RIGHTPLACE_TOOLS]);
    }
    Ok(())
}

fn start_agent(ctx: &Ctx, params: Value) -> R {
    let key = text(&params, "key")?;
    let agent_id = text(&params, "agentId")?;
    // The chat is its agent's conversation: Core keeps its journal, so every
    // page that shows the chat reads the same one.
    let mut start = json!({ "key": key, "agentId": agent_id, "conversation": key, "event": OUTPUT_EVENT, "statusEvent": STATUS_EVENT });
    if let Some(cwd) = chat_folder(params.get("cwd"))? {
        start["cwd"] = json!(cwd);
    }
    // The chat of a called agent reaches the silos the person picked for the
    // agent, or none; Core holds its calls to them.
    if calls::is_called(ctx, key)? {
        let silos = params.get("silos").filter(|silos| silos.is_array()).cloned().unwrap_or_else(|| json!([]));
        if silos.as_array().is_some_and(|silos| !silos.is_empty()) {
            tools(ctx, &mut start)?;
        }
        start["memorySilos"] = silos;
    } else if params["tools"] == true {
        tools(ctx, &mut start)?;
    }
    let started = match ctx.op("agents.start", start.clone()) {
        // A RightPlace before `memorySilos`: the agent runs as it did, without tools from us.
        Err(error) if error.message.contains("memorySilos") => {
            if let Some(start) = start.as_object_mut() {
                start.remove("memorySilos");
                start.remove("mcp");
            }
            ctx.op("agents.start", start)?
        }
        answer => answer?,
    };
    if started["alreadyRunning"] != true {
        calls::program_started(ctx, key)?;
    }
    Ok(started)
}

/// Core's journal of a chat after entry `after`: what every page wrote to the
/// agent and what the agent wrote, in order.
fn read_chat(ctx: &Ctx, params: Value) -> R {
    let id = text(&params, "id")?;
    let after = params.get("after").and_then(Value::as_u64).unwrap_or(0);
    Ok(ctx.op("agents.read", json!({ "conversation": id, "after": after }))?)
}

/// Removes a chat's journal; Core refuses while the chat's agent runs.
fn forget_chat(ctx: &Ctx, params: Value) -> R {
    let id = text(&params, "id")?;
    ctx.op("agents.forget", json!({ "conversation": id }))?;
    Ok(json!({ "ok": true }))
}

/// The branch and the number of changes of the repository that holds `folder`
/// (absolute; the project folder without it). `repository` is null when no
/// folder from there up is one. Everything else about it is the Git Applet's.
fn git_state(ctx: &Ctx, params: Value) -> R {
    let place = match (opt_text(&params, "folder"), opt_text(&params, "projectId")) {
        (Some(folder), _) if is_absolute(&folder) => repository_of(ctx, &folder)?.map(|root| json!({ "folderPath": root })),
        (Some(_), _) => return Err(bad("folder must be an absolute path")),
        (None, Some(project)) => {
            let place = json!({ "projectId": project });
            (ctx.op("git.checkPath", place.clone())? == json!(true)).then_some(place)
        }
        (None, None) => return Err(bad("folder or projectId is required")),
    };
    let Some(place) = place else { return Ok(json!({ "repository": null })) };
    let status = ctx.op("git.status", place.clone())?;
    let count = |key: &str| status[key].as_u64().unwrap_or(0);
    Ok(json!({
        "repository": place.get("folderPath").cloned().unwrap_or_else(|| json!("")),
        "branch": status["branch"], "detached": status["detached"] == true,
        "changed": count("changedFiles") + count("untrackedFiles"),
        "ahead": count("ahead"), "behind": count("behind"),
    }))
}

/// The repository a worktree call is about: its folder, or the project's own.
fn repository_param(ctx: &Ctx, params: &Value) -> Result<Value, MethodError> {
    match (opt_text(params, "folder"), opt_text(params, "projectId")) {
        (Some(folder), _) if is_absolute(&folder) => repository_of(ctx, &folder)?
            .map(|root| json!({ "folderPath": root }))
            .ok_or_else(|| MethodError::coded("not_found", "this folder is not in a repository")),
        (None, Some(project)) => Ok(json!({ "projectId": project })),
        _ => Err(bad("folder (absolute) or projectId is required")),
    }
}

fn list_worktrees(ctx: &Ctx, params: Value) -> R {
    Ok(json!({ "worktrees": ctx.op("git.worktrees", repository_param(ctx, &params)?)? }))
}

/// A worktree with a new branch for a chat, locked in the chat's name so that
/// git and every git tool show who works there.
fn create_worktree(ctx: &Ctx, params: Value) -> R {
    let mut request = repository_param(ctx, &params)?;
    let place = request.clone();
    let name = text(&params, "name")?;
    request["name"] = json!(name);
    request["newBranch"] = json!(text(&params, "newBranch")?);
    if let Some(base) = opt_text(&params, "base") {
        request["base"] = json!(base);
    }
    let made = ctx.op("git.addWorktree", request)?;
    let mut lock = place;
    lock["name"] = json!(name);
    lock["reason"] = json!(text(&params, "reason")?);
    ctx.op("git.lockWorktree", lock)?;
    Ok(json!({ "worktree": made }))
}

fn lock_worktree(ctx: &Ctx, params: Value) -> R {
    let mut request = repository_param(ctx, &params)?;
    request["name"] = json!(text(&params, "name")?);
    if let Some(reason) = opt_text(&params, "reason") {
        request["reason"] = json!(reason);
    }
    ctx.op("git.lockWorktree", request)?;
    Ok(json!({ "ok": true }))
}

/// Removes a worktree with nothing uncommitted in it. There is no way to force
/// it from here: git's own refusal is the answer.
fn remove_worktree(ctx: &Ctx, params: Value) -> R {
    let mut request = repository_param(ctx, &params)?;
    request["name"] = json!(text(&params, "name")?);
    ctx.op("git.removeWorktree", request)?;
    Ok(json!({ "ok": true }))
}

/// The nearest folder at or above `folder` that is a repository's own folder.
fn repository_of(ctx: &Ctx, folder: &str) -> Result<Option<String>, MethodError> {
    let mut at = folder.trim_end_matches(['/', '\\']);
    for _ in 0..MAX_REPOSITORY_DEPTH {
        if at.is_empty() || at.ends_with(':') {
            break;
        }
        if ctx.op("git.checkPath", json!({ "folderPath": at }))? == json!(true) {
            return Ok(Some(at.to_owned()));
        }
        at = at.rfind(['/', '\\']).map_or("", |cut| &at[..cut]);
    }
    Ok(None)
}

/// The folders inside `path` (relative to the project folder, '' for the
/// project folder), sorted by name; hidden folders and package caches skipped.
fn list_folders(ctx: &Ctx, params: Value) -> R {
    let path = chat_folder(params.get("path"))?.unwrap_or_default();
    let op = if is_absolute(&path) { "localFs.readDir" } else { "project.readDir" };
    let entries = ctx.op(op, json!({ "path": path }))?;
    let mut folders: Vec<String> = entries
        .as_array()
        .map(|entries| {
            entries
                .iter()
                .filter(|entry| entry["type"] == "directory")
                .filter_map(|entry| entry["name"].as_str())
                .filter(|name| !name.starts_with('.') && !SKIPPED_FOLDERS.contains(name))
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    folders.sort_by_key(|name| name.to_lowercase());
    Ok(json!({ "path": path, "folders": folders }))
}

/// The folders and files inside `path` (relative to the project folder),
/// for the composer's @ picker: hidden entries and package caches skipped,
/// folders first, each sorted by name; files carry their size in bytes.
fn list_entries(ctx: &Ctx, params: Value) -> R {
    let path = relative_folder(params.get("path"))?.unwrap_or_default();
    let entries = ctx.op("project.readDir", json!({ "path": path }))?;
    let mut folders: Vec<String> = Vec::new();
    let mut files: Vec<Value> = Vec::new();
    for entry in entries.as_array().into_iter().flatten() {
        let Some(name) = entry["name"].as_str() else { continue };
        if name.starts_with('.') {
            continue;
        }
        match entry["type"].as_str() {
            Some("directory") if !SKIPPED_FOLDERS.contains(&name) => folders.push(name.to_owned()),
            Some("file") => files.push(json!({ "name": name, "size": entry["size"].as_u64() })),
            _ => {}
        }
    }
    folders.sort_by_key(|name| name.to_lowercase());
    files.sort_by_key(|file| file["name"].as_str().unwrap_or_default().to_lowercase());
    Ok(json!({ "path": path, "folders": folders, "files": files }))
}

/// A text file of the project folder (path relative to it), at most
/// MAX_READ_BYTES, for sending a mentioned file as embedded context.
fn read_file(ctx: &Ctx, params: Value) -> R {
    let path = relative_folder(params.get("path"))?.ok_or_else(|| bad("path is required"))?;
    let stat = ctx.op("project.stat", json!({ "path": path }))?;
    let size = stat["size"].as_u64().unwrap_or(u64::MAX);
    if size > MAX_READ_BYTES {
        return Err(MethodError::coded("too_large", "the file is too large to send whole"));
    }
    let text = ctx.op("project.readFile", json!({ "path": path }))?;
    let text = text.as_str().ok_or_else(|| MethodError::coded("not_text", "the file is not text"))?;
    Ok(json!({ "path": path, "text": text, "size": size }))
}

/// The files the person just dropped on the page. Core gives them once per
/// drop, for this call only, and only to an Applet granted `fs:local:read`.
/// A file that is too large comes with `parts: null`.
fn read_drop(ctx: &Ctx, params: Value) -> R {
    let receipt = text(&params, "receiptId")?;
    let claimed = ctx.op("localFs.claimDrop", json!({ "receiptId": receipt }))?;
    let files = claimed.get("files").unwrap_or(&claimed).as_array().cloned().unwrap_or_default();
    let mut room = MAX_DROP_BYTES;
    let mut out = Vec::new();
    for file in files.iter().take(MAX_DROP_FILES) {
        let opened = ctx.op("localFs.openRead", json!({ "leaseId": file["leaseId"] }))?;
        let session = opened["sessionId"].as_str().ok_or_else(|| MethodError::coded("failed", "a dropped file could not be opened"))?.to_owned();
        let size = opened["size"].as_u64().unwrap_or(u64::MAX);
        let parts = if size > MAX_DROP_FILE_BYTES || size > room { Ok(Value::Null) } else { read_parts(ctx, &session) };
        ctx.op("localFs.closeRead", json!({ "sessionId": session }))?;
        let parts = parts?;
        if !parts.is_null() {
            room -= size;
        }
        out.push(json!({ "name": file["name"], "size": size, "parts": parts }));
    }
    Ok(json!({ "files": out }))
}

fn read_parts(ctx: &Ctx, session: &str) -> R {
    let mut parts = Vec::new();
    loop {
        let chunk = ctx.op("localFs.readChunk", json!({ "sessionId": session, "bytes": DROP_CHUNK_BYTES }))?;
        let data = chunk["data"].as_str().unwrap_or_default();
        let eof = chunk["eof"] == true;
        if data.is_empty() && !eof {
            return Err(MethodError::coded("failed", "a dropped file could not be read to its end"));
        }
        if !data.is_empty() {
            parts.push(json!(data));
        }
        if eof {
            return Ok(Value::Array(parts));
        }
    }
}

fn send_to_agent(ctx: &Ctx, params: Value) -> R {
    let key = text(&params, "key")?;
    let message = params.get("text").and_then(Value::as_str).ok_or_else(|| bad("text is required"))?;
    Ok(ctx.op("agents.write", json!({ "key": key, "text": message }))?)
}

fn stop_agent(ctx: &Ctx, params: Value) -> R {
    let key = text(&params, "key")?;
    Ok(ctx.op("agents.kill", json!({ "key": key }))?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler;
    use std::{cell::RefCell, rc::Rc};

    fn ctx() -> Ctx {
        Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r-1".into()) }
    }

    #[test]
    fn start_send_and_stop_forward_to_the_agents_rows_with_fixed_events() {
        let seen: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
        let log = seen.clone();
        set_op_handler(move |name, params| {
            if name.starts_with("agents.") {
                log.borrow_mut().push((name.to_owned(), params.clone()));
            }
            Ok(match name {
                "agents.mcpServers" => json!({ "servers": [{ "id": "rightplace", "defaultOn": true }, { "id": "mine", "defaultOn": true }] }),
                "resourceDb.query" => json!([]),
                "resourceDb.execute" => json!(0),
                _ => json!({ "ok": true }),
            })
        });
        start_agent(&ctx(), json!({ "key": "chat-1", "agentId": "gemini-cli" })).unwrap();
        send_to_agent(&ctx(), json!({ "key": "chat-1", "text": "{\"jsonrpc\":\"2.0\"}\n" })).unwrap();
        stop_agent(&ctx(), json!({ "key": "chat-1" })).unwrap();
        start_agent(&ctx(), json!({ "key": "chat-2", "agentId": "gemini-cli", "tools": true })).unwrap();
        let seen = seen.borrow();
        assert_eq!(seen[0].0, "agents.start");
        assert_eq!(seen[0].1, json!({ "key": "chat-1", "agentId": "gemini-cli", "conversation": "chat-1", "event": OUTPUT_EVENT, "statusEvent": STATUS_EVENT }));
        assert_eq!((seen[1].0.as_str(), seen[1].1["text"].as_str()), ("agents.write", Some("{\"jsonrpc\":\"2.0\"}\n")));
        assert_eq!(seen[2].0, "agents.kill");
        // RightPlace's own tools only, and only where Settings gives them to chats.
        assert_eq!(seen[4].1["mcp"], json!(["rightplace"]));
    }

    #[test]
    fn missing_arguments_are_refused_before_any_op() {
        set_op_handler(|name, _| panic!("no op expected, got {name}"));
        assert!(start_agent(&ctx(), json!({ "key": "k" })).is_err());
        assert!(send_to_agent(&ctx(), json!({ "key": "k" })).is_err());
        assert!(save_chat(&ctx(), json!({ "chat": { "id": "c" } })).is_err());
        assert!(delete_chat(&ctx(), json!({})).is_err());
        assert!(archive_chat(&ctx(), json!({ "id": "c" })).is_err());
    }

    #[test]
    fn only_activity_moves_a_chat_and_seen_is_explicit() {
        let writes: Rc<RefCell<Vec<Value>>> = Rc::default();
        let log = writes.clone();
        set_op_handler(move |name, params| {
            Ok(match name {
                "resourceDb.execute" => { log.borrow_mut().push(params["params"].clone()); json!(1) }
                "resourceDb.query" => json!([{ "id": "c1", "agent_id": "opencode", "title": "", "created_at": 1, "last_used_at": 2 }]),
                _ => json!({}),
            })
        });
        save_chat(&ctx(), json!({ "chat": { "id": "c1", "agentId": "opencode", "agentSessionId": "s" } })).unwrap();
        save_chat(&ctx(), json!({ "chat": { "id": "c1", "agentId": "opencode", "touch": true, "seen": true } })).unwrap();
        let writes = writes.borrow();
        assert_eq!((writes[0][8].clone(), writes[0][9].clone()), (json!(0), json!(0)));
        assert_eq!((writes[1][8].clone(), writes[1][9].clone()), (json!(1), json!(1)));
    }

    #[test]
    fn folders_stay_inside_the_project() {
        assert_eq!(relative_folder(None).unwrap(), None);
        assert_eq!(relative_folder(Some(&json!(""))).unwrap(), None);
        assert_eq!(relative_folder(Some(&json!("apps/web/"))).unwrap(), Some("apps/web".into()));
        for bad_path in ["../x", "a/../b", "a//b", "./a"] {
            assert!(relative_folder(Some(&json!(bad_path))).is_err(), "{bad_path}");
        }
        set_op_handler(|name, params| {
            if name.starts_with("resourceDb.") {
                return Ok(json!([]));
            }
            assert_eq!(name, "agents.start");
            assert_eq!(params["cwd"], "apps/web");
            Ok(json!({ "cwd": "/p/apps/web", "alreadyRunning": true }))
        });
        start_agent(&ctx(), json!({ "key": "k", "agentId": "opencode", "cwd": "apps/web" })).unwrap();
    }

    #[test]
    fn a_chat_folder_may_be_an_absolute_path_and_reads_may_not() {
        assert_eq!(chat_folder(Some(&json!("/work/other"))).unwrap(), Some("/work/other".into()));
        assert_eq!(chat_folder(Some(&json!("C:\\work"))).unwrap(), Some("C:\\work".into()));
        assert_eq!(chat_folder(Some(&json!("apps/web"))).unwrap(), Some("apps/web".into()));
        assert_eq!(chat_folder(Some(&json!(""))).unwrap(), None);
        for bad_path in ["/a/../b", "../x", "C:\\a\\..\\b"] {
            assert!(chat_folder(Some(&json!(bad_path))).is_err(), "{bad_path}");
        }
        set_op_handler(|name, params| {
            if name.starts_with("resourceDb.") {
                return Ok(json!([]));
            }
            assert_eq!(name, "agents.start");
            assert_eq!(params["cwd"], "/work/other");
            Ok(json!({ "cwd": "/work/other", "alreadyRunning": true }))
        });
        start_agent(&ctx(), json!({ "key": "k", "agentId": "opencode", "cwd": "/work/other" })).unwrap();
        // A folder outside the project is listed by the operation Core admits with `fs:local:read`.
        set_op_handler(|name, params| {
            assert_eq!((name, params["path"].as_str()), ("localFs.readDir", Some("/work")));
            Ok(json!([{ "name": "site", "type": "directory" }, { "name": "a.txt", "type": "file" }]))
        });
        assert_eq!(list_folders(&ctx(), json!({ "path": "/work" })).unwrap()["folders"], json!(["site"]));
        assert!(list_folders(&ctx(), json!({ "path": "/work/../etc" })).is_err());
    }

    #[test]
    fn git_state_finds_the_repository_above_a_chat_folder() {
        set_op_handler(|name, params| {
            let folder = params["folderPath"].as_str().unwrap_or_default().to_owned();
            Ok(match name {
                "git.checkPath" => json!(folder == "/work/repo" || folder == "C:\\work\\repo"),
                "git.status" => {
                    assert!(folder.ends_with("repo"));
                    json!({ "initialized": true, "branch": "main", "changedFiles": 2, "untrackedFiles": 1, "ahead": 1, "behind": 0, "detached": false })
                }
                other => panic!("{other}"),
            })
        });
        let state = git_state(&ctx(), json!({ "folder": "/work/repo/apps/web" })).unwrap();
        assert_eq!(state, json!({ "repository": "/work/repo", "branch": "main", "detached": false, "changed": 3, "ahead": 1, "behind": 0 }));
        assert_eq!(git_state(&ctx(), json!({ "folder": "C:\\work\\repo\\web" })).unwrap()["repository"], "C:\\work\\repo");
        assert_eq!(git_state(&ctx(), json!({ "folder": "/elsewhere/x" })).unwrap(), json!({ "repository": null }));
        assert!(git_state(&ctx(), json!({ "folder": "apps/web" })).is_err());
    }

    #[test]
    fn a_worktree_is_made_and_locked_in_the_same_repository_and_never_forced_away() {
        let seen: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
        let log = seen.clone();
        set_op_handler(move |name, params| {
            if name == "git.checkPath" {
                return Ok(json!(params["folderPath"] == "/work/repo"));
            }
            log.borrow_mut().push((name.to_owned(), params.clone()));
            Ok(json!({ "name": "fix", "path": "/h/fix" }))
        });
        let made = create_worktree(&ctx(), json!({ "folder": "/work/repo/apps", "name": "fix", "newBranch": "chat/fix", "base": "main", "reason": "RightPlace Agent Chat: Fix" })).unwrap();
        assert_eq!(made["worktree"]["path"], "/h/fix");
        remove_worktree(&ctx(), json!({ "projectId": "p1", "name": "fix", "force": true })).unwrap();
        assert!(create_worktree(&ctx(), json!({ "folder": "repo", "name": "x", "newBranch": "x", "reason": "x" })).is_err());
        assert_eq!(*seen.borrow(), [
            ("git.addWorktree".to_owned(), json!({ "folderPath": "/work/repo", "name": "fix", "newBranch": "chat/fix", "base": "main" })),
            ("git.lockWorktree".to_owned(), json!({ "folderPath": "/work/repo", "name": "fix", "reason": "RightPlace Agent Chat: Fix" })),
            ("git.removeWorktree".to_owned(), json!({ "projectId": "p1", "name": "fix" })),
        ]);
    }

    #[test]
    fn folder_list_keeps_visible_folders_by_name() {
        set_op_handler(|name, params| {
            assert_eq!(name, "project.readDir");
            assert_eq!(params["path"], "apps");
            Ok(json!([
                { "name": "web", "type": "directory" }, { "name": ".git", "type": "directory" },
                { "name": "Api", "type": "directory" }, { "name": "node_modules", "type": "directory" },
                { "name": "README.md", "type": "file" }
            ]))
        });
        let listed = list_folders(&ctx(), json!({ "path": "apps" })).unwrap();
        assert_eq!(listed["folders"], json!(["Api", "web"]));
    }

    #[test]
    fn entry_list_has_folders_then_files_by_name() {
        set_op_handler(|name, params| {
            assert_eq!(name, "project.readDir");
            assert_eq!(params["path"], "");
            Ok(json!([
                { "name": "src", "type": "directory" }, { "name": ".env", "type": "file", "size": 3 },
                { "name": "b.md", "type": "file", "size": 20 }, { "name": "A.ts", "type": "file", "size": 9 },
                { "name": "target", "type": "directory" }
            ]))
        });
        let listed = list_entries(&ctx(), json!({})).unwrap();
        assert_eq!(listed["folders"], json!(["src"]));
        assert_eq!(listed["files"], json!([{ "name": "A.ts", "size": 9 }, { "name": "b.md", "size": 20 }]));
    }

    #[test]
    fn a_drop_is_read_in_parts_and_a_large_file_comes_without_content() {
        let reads = std::cell::Cell::new(0);
        set_op_handler(move |name, params| Ok(match name {
            "localFs.claimDrop" => {
                assert_eq!(params["receiptId"], "r1");
                json!([{ "name": "a.png", "leaseId": "l1", "path": "/d/a.png" }, { "name": "big.png", "leaseId": "l2", "path": "/d/big.png" }])
            }
            "localFs.openRead" if params["leaseId"] == "l1" => json!({ "sessionId": "s1", "size": 6 }),
            "localFs.openRead" => json!({ "sessionId": "s2", "size": MAX_DROP_FILE_BYTES + 1 }),
            "localFs.readChunk" => {
                assert_eq!(params["sessionId"], "s1");
                reads.set(reads.get() + 1);
                json!({ "data": if reads.get() == 1 { "YWJj" } else { "ZGVm" }, "eof": reads.get() == 2 })
            }
            "localFs.closeRead" => Value::Null,
            other => panic!("{other}"),
        }));
        let read = read_drop(&ctx(), json!({ "receiptId": "r1" })).unwrap();
        assert_eq!(read["files"][0], json!({ "name": "a.png", "size": 6, "parts": ["YWJj", "ZGVm"] }));
        assert_eq!(read["files"][1]["parts"], Value::Null);
    }

    #[test]
    fn read_file_refuses_large_files_and_paths_outside() {
        set_op_handler(|name, _| Ok(match name {
            "project.stat" => json!({ "size": MAX_READ_BYTES + 1 }),
            _ => panic!("read after a too-large stat"),
        }));
        assert!(read_file(&ctx(), json!({ "path": "big.log" })).is_err());
        assert!(read_file(&ctx(), json!({ "path": "../x" })).is_err());
        set_op_handler(|name, _| Ok(match name {
            "project.stat" => json!({ "size": 5 }),
            _ => json!("hello"),
        }));
        assert_eq!(read_file(&ctx(), json!({ "path": "a.md" })).unwrap()["text"], "hello");
    }

    #[test]
    fn a_queued_message_keeps_its_bytes_apart_and_large_or_extra_ones_are_refused() {
        let writes: Rc<RefCell<Vec<Value>>> = Rc::default();
        let log = writes.clone();
        set_op_handler(move |name, params| {
            Ok(match name {
                "resourceDb.execute" => {
                    log.borrow_mut().push(params["params"].clone());
                    json!(u64::from(log.borrow().len() == 1))
                }
                _ => json!({}),
            })
        });
        let message = json!({ "text": "hi", "attachments": [{ "name": "a.png" }] });
        add_queued(&ctx(), json!({ "id": "c1", "queuedId": "q1", "message": message, "data": ["AAAA"] })).unwrap();
        assert!(add_queued(&ctx(), json!({ "id": "c1", "queuedId": "q2", "message": message })).is_err(), "full");
        assert!(add_queued(&ctx(), json!({ "id": "c1", "queuedId": "q3", "message": message, "data": ["x".repeat(MAX_QUEUED_BYTES)] })).is_err(), "large");
        let writes = writes.borrow();
        assert_eq!(writes.len(), 2, "a message that is too large is refused before any write");
        assert_eq!(writes[0][3], json!("[\"AAAA\"]"));
        assert!(!writes[0][2].as_str().unwrap().contains("AAAA"));
    }

    #[test]
    fn claiming_says_whether_this_page_won_and_brings_the_message() {
        let changes = Rc::new(std::cell::Cell::new(1));
        let won = changes.clone();
        set_op_handler(move |name, params| {
            Ok(match name {
                "resourceDb.execute" => {
                    assert_eq!(params["sql"], CLAIM);
                    assert_eq!(params["params"][5], 0);
                    json!(won.get())
                }
                "resourceDb.query" => json!([{ "payload": "{\"text\":\"hi\"}", "data": "[\"AAAA\"]" }]),
                _ => json!({}),
            })
        });
        let claim = json!({ "queuedId": "q1", "page": "p", "requestId": 7, "startSeq": 1 });
        assert_eq!(claim_queued(&ctx(), claim.clone()).unwrap(), json!({ "claimed": true, "message": { "text": "hi" }, "data": ["AAAA"] }));
        changes.set(0);
        assert_eq!(claim_queued(&ctx(), claim).unwrap(), json!({ "claimed": false }));
    }

    #[test]
    fn moving_writes_the_whole_order_in_one_statement() {
        let writes: Rc<RefCell<Vec<Value>>> = Rc::default();
        let log = writes.clone();
        set_op_handler(move |name, params| {
            Ok(match name {
                "resourceDb.execute" => { log.borrow_mut().push(params.clone()); json!(3) }
                "resourceDb.query" => json!([{ "id": "a" }, { "id": "b" }, { "id": "c" }]),
                _ => json!({}),
            })
        });
        move_queued(&ctx(), json!({ "id": "c1", "queuedId": "c", "before": "a" })).unwrap();
        move_queued(&ctx(), json!({ "id": "c1", "queuedId": "a" })).unwrap();
        let writes = writes.borrow();
        assert_eq!(writes[0]["params"], json!(["c1", "c", "a", "b"]));
        assert!(writes[0]["sql"].as_str().unwrap().contains("CASE id WHEN ?2 THEN 1 WHEN ?3 THEN 2 WHEN ?4 THEN 3 ELSE"));
        assert_eq!(writes[1]["params"], json!(["c1", "b", "c", "a"]));
    }

    #[test]
    fn archiving_sets_and_clears_archived_at() {
        let writes: Rc<RefCell<Vec<Value>>> = Rc::default();
        let log = writes.clone();
        set_op_handler(move |name, params| {
            Ok(match name {
                "resourceDb.execute" => { log.borrow_mut().push(params["params"].clone()); json!(1) }
                "resourceDb.query" => json!([{ "id": "c1", "agent_id": "gemini-cli", "title": "", "created_at": 1, "last_used_at": 2, "archived_at": 5 }]),
                _ => json!({}),
            })
        });
        let archived = archive_chat(&ctx(), json!({ "id": "c1", "archived": true })).unwrap();
        assert_eq!(archived["chat"]["archivedAt"], 5);
        archive_chat(&ctx(), json!({ "id": "c1", "archived": false })).unwrap();
        let writes = writes.borrow();
        assert!(writes[0][1].is_i64());
        assert!(writes[1][1].is_null());
    }

    #[test]
    fn chats_are_written_and_listed_in_the_device_database() {
        let seen: Rc<RefCell<Vec<String>>> = Rc::default();
        let log = seen.clone();
        set_op_handler(move |name, params| {
            assert_eq!(params["database"], "chats");
            log.borrow_mut().push(name.to_owned());
            Ok(match name {
                "resourceDb.query" => json!([{ "id": "c1", "agent_id": "gemini-cli", "agent_session_id": "s1", "title": "", "folder_id": null, "created_at": 1, "last_used_at": 2 }]),
                _ => json!(1),
            })
        });
        let saved = save_chat(&ctx(), json!({ "chat": { "id": "c1", "agentId": "gemini-cli", "agentSessionId": "s1" } })).unwrap();
        assert_eq!(saved["chat"]["agentSessionId"], "s1");
        let listed = list_chats(&ctx(), json!({})).unwrap();
        assert_eq!(listed["chats"][0]["agentId"], "gemini-cli");
        assert_eq!(seen.borrow().first().map(String::as_str), Some("resourceDb.migrate"));
    }
}

#[cfg(test)]
mod call_tests;
