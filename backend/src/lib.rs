//! Agent Chat methods. Agents are Core's (Settings > AI tools); this module
//! keeps the chat index on this device and forwards to the `agents.*` rows.
//! Design: rightplace-project docs/proposals/2026-12-19-acp-client-design.md §4.2.
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

type R = Result<Value, MethodError>;

const APPLET_ID: &str = "@rightplace/agent-chat";
/// The chat index: device-only (`deviceOnly`, no synced tables), decision D3.
const DB: &str = "chats";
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
/// Folders not offered in the folder list: hidden ones and package caches.
const SKIPPED_FOLDERS: [&str; 3] = ["node_modules", "target", "dist"];
/// The largest file `readFile` returns (a mention sent as embedded context).
const MAX_READ_BYTES: u64 = 256 * 1024;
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
    listEntries => list_entries,
    readFile => read_file,
    readDrop => read_drop,
    archiveChat => archive_chat,
    startAgent => start_agent,
    sendToAgent => send_to_agent,
    stopAgent => stop_agent,
    readChat => read_chat,
    forgetChat => forget_chat,
}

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
    ctx.op("resourceDb.migrate", json!({ "database": DB, "migrations": [{ "id": "001", "sql": SCHEMA }, { "id": "002", "sql": TITLE_BY_COLUMN }, { "id": "003", "sql": ARCHIVED_COLUMN }, { "id": "004", "sql": CWD_COLUMN }, { "id": "005", "sql": SEEN_COLUMN }, { "id": "006", "sql": SEEN_BACKFILL }] }))?;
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
        json!({ "database": DB, "sql": "SELECT * FROM chats ORDER BY last_used_at DESC, created_at DESC", "params": [] }),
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
            "sql": "INSERT INTO chats (id, agent_id, agent_session_id, title, title_by, folder_id, created_at, last_used_at, cwd, seen_at)
                    VALUES (?1, ?2, ?3, COALESCE(?4, ''), COALESCE(?7, ''), ?5, ?6, ?6, ?8, ?6)
                    ON CONFLICT(id) DO UPDATE SET
                      agent_session_id = COALESCE(excluded.agent_session_id, chats.agent_session_id),
                      title = CASE WHEN ?4 IS NULL OR (CASE COALESCE(?7, '') WHEN 'person' THEN 3 WHEN 'agent' THEN 2 WHEN 'first' THEN 1 ELSE 0 END) < (CASE chats.title_by WHEN 'person' THEN 3 WHEN 'agent' THEN 2 WHEN 'first' THEN 1 ELSE 0 END) THEN chats.title ELSE excluded.title END,
                      title_by = CASE WHEN ?4 IS NULL OR (CASE COALESCE(?7, '') WHEN 'person' THEN 3 WHEN 'agent' THEN 2 WHEN 'first' THEN 1 ELSE 0 END) < (CASE chats.title_by WHEN 'person' THEN 3 WHEN 'agent' THEN 2 WHEN 'first' THEN 1 ELSE 0 END) THEN chats.title_by ELSE excluded.title_by END,
                      folder_id = COALESCE(excluded.folder_id, chats.folder_id),
                      cwd = COALESCE(chats.cwd, excluded.cwd),
                      last_used_at = CASE WHEN ?9 = 1 THEN excluded.last_used_at ELSE chats.last_used_at END,
                      seen_at = CASE WHEN ?10 = 1 THEN excluded.last_used_at ELSE chats.seen_at END",
            "params": [id, agent_id, opt_text(chat, "agentSessionId"), opt_text(chat, "title"), opt_text(chat, "folderId"), at, title_by, cwd, i64::from(touch), i64::from(seen)],
        }),
    )?;
    let rows = ctx.op("resourceDb.query", json!({ "database": DB, "sql": "SELECT * FROM chats WHERE id = ?1", "params": [id] }))?;
    let row = rows.as_array().and_then(|rows| rows.first()).cloned().ok_or_else(|| MethodError::coded("not_found", "chat not saved"))?;
    Ok(json!({ "chat": chat_json(&row) }))
}

fn delete_chat(ctx: &Ctx, params: Value) -> R {
    let id = text(&params, "id")?;
    migrate(ctx)?;
    let result = ctx.op("resourceDb.execute", json!({ "database": DB, "sql": "DELETE FROM chats WHERE id = ?1", "params": [id] }))?;
    let changed = result.get("changes").and_then(Value::as_u64).unwrap_or(0);
    Ok(json!({ "deleted": changed > 0 }))
}

/// Archives a chat (`archived: true`) or puts it back in the list. Its record,
/// title and last use stay as they were.
fn archive_chat(ctx: &Ctx, params: Value) -> R {
    let id = text(&params, "id")?;
    let archived = params.get("archived").and_then(Value::as_bool).ok_or_else(|| bad("archived is required"))?;
    migrate(ctx)?;
    let at: Value = if archived { json!(now()) } else { Value::Null };
    ctx.op("resourceDb.execute", json!({ "database": DB, "sql": "UPDATE chats SET archived_at = ?2 WHERE id = ?1", "params": [id, at] }))?;
    let rows = ctx.op("resourceDb.query", json!({ "database": DB, "sql": "SELECT * FROM chats WHERE id = ?1", "params": [id] }))?;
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

fn start_agent(ctx: &Ctx, params: Value) -> R {
    let key = text(&params, "key")?;
    let agent_id = text(&params, "agentId")?;
    // The chat is its agent's conversation: Core keeps its journal, so every
    // page that shows the chat reads the same one.
    let mut start = json!({ "key": key, "agentId": agent_id, "conversation": key, "event": OUTPUT_EVENT, "statusEvent": STATUS_EVENT });
    if let Some(cwd) = chat_folder(params.get("cwd"))? {
        start["cwd"] = json!(cwd);
    }
    Ok(ctx.op("agents.start", start)?)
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

/// The folders inside `path` (relative to the project folder, '' for the
/// project folder), sorted by name; hidden folders and package caches skipped.
fn list_folders(ctx: &Ctx, params: Value) -> R {
    let path = relative_folder(params.get("path"))?.unwrap_or_default();
    let entries = ctx.op("project.readDir", json!({ "path": path }))?;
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
            log.borrow_mut().push((name.to_owned(), params.clone()));
            Ok(json!({ "ok": true }))
        });
        start_agent(&ctx(), json!({ "key": "chat-1", "agentId": "gemini-cli" })).unwrap();
        send_to_agent(&ctx(), json!({ "key": "chat-1", "text": "{\"jsonrpc\":\"2.0\"}\n" })).unwrap();
        stop_agent(&ctx(), json!({ "key": "chat-1" })).unwrap();
        let seen = seen.borrow();
        assert_eq!(seen[0].0, "agents.start");
        assert_eq!(seen[0].1, json!({ "key": "chat-1", "agentId": "gemini-cli", "conversation": "chat-1", "event": OUTPUT_EVENT, "statusEvent": STATUS_EVENT }));
        assert_eq!((seen[1].0.as_str(), seen[1].1["text"].as_str()), ("agents.write", Some("{\"jsonrpc\":\"2.0\"}\n")));
        assert_eq!(seen[2].0, "agents.kill");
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
                "resourceDb.execute" => { log.borrow_mut().push(params["params"].clone()); json!({ "changes": 1 }) }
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
            assert_eq!(name, "agents.start");
            assert_eq!(params["cwd"], "apps/web");
            Ok(json!({ "cwd": "/p/apps/web" }))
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
            assert_eq!(name, "agents.start");
            assert_eq!(params["cwd"], "/work/other");
            Ok(json!({ "cwd": "/work/other" }))
        });
        start_agent(&ctx(), json!({ "key": "k", "agentId": "opencode", "cwd": "/work/other" })).unwrap();
        // The Applet's own listings stay inside the project.
        set_op_handler(|_, params| {
            assert!(!params["path"].as_str().unwrap().starts_with('/'));
            Ok(json!([]))
        });
        list_folders(&ctx(), json!({ "path": "/work" })).unwrap();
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
    fn archiving_sets_and_clears_archived_at() {
        let writes: Rc<RefCell<Vec<Value>>> = Rc::default();
        let log = writes.clone();
        set_op_handler(move |name, params| {
            Ok(match name {
                "resourceDb.execute" => { log.borrow_mut().push(params["params"].clone()); json!({ "changes": 1 }) }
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
                _ => json!({ "changes": 1 }),
            })
        });
        let saved = save_chat(&ctx(), json!({ "chat": { "id": "c1", "agentId": "gemini-cli", "agentSessionId": "s1" } })).unwrap();
        assert_eq!(saved["chat"]["agentSessionId"], "s1");
        let listed = list_chats(&ctx(), json!({})).unwrap();
        assert_eq!(listed["chats"][0]["agentId"], "gemini-cli");
        assert_eq!(seen.borrow().first().map(String::as_str), Some("resourceDb.migrate"));
    }
}
