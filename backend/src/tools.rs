//! Which MCP servers the chats of a Resource get (RightPlace's tools and the
//! ones the person added in Settings > Providers). Core keeps the list and
//! starts them; here is only where this Resource differs from its defaults.
//! Design: rightplace-project docs/proposals/2026-12-19-acp-client-design.md 11.5.

use crate::{bad, migrate, text, DB, R};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};
use std::collections::BTreeMap;

/// Core's own entry in the list.
const RIGHTPLACE_TOOLS: &str = "rightplace";
pub(crate) const TABLE: &str = "CREATE TABLE tool_servers (server_id TEXT PRIMARY KEY, is_on INTEGER NOT NULL)";
const MAX_ID: usize = 128;

/// What the person chose for this Resource: when it was added (`configJson.mcp`),
/// and over that in its settings.
fn chosen(ctx: &Ctx) -> Result<BTreeMap<String, bool>, MethodError> {
    let mut out = BTreeMap::new();
    if let Some(id) = ctx.resource_id.as_deref() {
        let row = ctx.op("resources.get", json!({ "id": id }))?;
        let config = ["config_json", "configJson"].iter().find_map(|key| row[*key].as_str()).unwrap_or("{}");
        let config: Value = serde_json::from_str(config).unwrap_or(Value::Null);
        for (id, on) in config["mcp"].as_object().into_iter().flatten() {
            if let Some(on) = on.as_bool() {
                out.insert(id.clone(), on);
            }
        }
    }
    migrate(ctx)?;
    let rows = ctx.op("resourceDb.query", json!({ "database": DB, "sql": "SELECT server_id, is_on FROM tool_servers", "params": [] }))?;
    for row in rows.as_array().into_iter().flatten() {
        if let (Some(id), Some(on)) = (row["server_id"].as_str(), row["is_on"].as_i64()) {
            out.insert(id.to_owned(), on != 0);
        }
    }
    Ok(out)
}

/// Core's list, each server with whether this Resource's chats get it.
fn servers(ctx: &Ctx) -> Result<Vec<Value>, MethodError> {
    let listed = ctx.op("agents.mcpServers", json!({}))?;
    let chosen = chosen(ctx)?;
    Ok(listed["servers"].as_array().into_iter().flatten().filter_map(|server| {
        let id = server["id"].as_str()?;
        let on = chosen.get(id).copied().unwrap_or(server["defaultOn"] == true);
        Some(json!({ "id": id, "name": server["name"], "builtIn": id == RIGHTPLACE_TOOLS, "on": on }))
    }).collect())
}

/// The servers a chat starts with. A called agent gets RightPlace's tools only.
pub(crate) fn give(ctx: &Ctx, start: &mut Value, called: bool) -> Result<(), MethodError> {
    let ids: Vec<Value> = servers(ctx)?.into_iter()
        .filter(|server| server["on"] == true && (!called || server["builtIn"] == true))
        .map(|server| server["id"].clone())
        .collect();
    if !ids.is_empty() {
        start["mcp"] = json!(ids);
    }
    Ok(())
}

pub(crate) fn list_tool_servers(ctx: &Ctx, _params: Value) -> R {
    Ok(json!({ "servers": servers(ctx)? }))
}

pub(crate) fn set_tool_server(ctx: &Ctx, params: Value) -> R {
    let id = text(&params, "id")?;
    let on = params["on"].as_bool().ok_or_else(|| bad("on is required"))?;
    if id.len() > MAX_ID || !servers(ctx)?.iter().any(|server| server["id"] == id) {
        return Err(MethodError::coded("not_found", "no such server"));
    }
    ctx.op("resourceDb.execute", json!({ "database": DB, "sql": "INSERT INTO tool_servers (server_id, is_on) VALUES (?1, ?2) ON CONFLICT(server_id) DO UPDATE SET is_on = excluded.is_on", "params": [id, on as i64] }))?;
    Ok(json!({ "servers": servers(ctx)? }))
}
