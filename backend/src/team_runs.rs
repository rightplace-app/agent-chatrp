//! A team called from a chat (docs/agent-teams-phase4-plan.md, section 3a). The
//! leader picks a plan or writes one, the steps run one after another, the
//! leader judges them. What comes next is decided on a page (page/acp/team.ts);
//! here each move is made once, whichever page asks: a run has a `token`, and a
//! move replaces the token it was decided from.
use rp_applet_guest::Ctx;
use serde_json::{json, Value};

use crate::calls::{MAY_USE, RESTS};
use crate::{bad, execute, migrate, now, query, text, R};

const AGENTS: &str = "@rightplace/agent";
const AGENTS_TYPE: &str = "rightplace.agent.agents";
const MAX_AT_ONCE: usize = 4;
const MAX_RUN: usize = 256 * 1024;

/// The run as text, with the token that names this state of it.
fn run_of(params: &Value) -> R<(String, String)> {
    let run = params.get("team").filter(|run| run["phase"].is_string()).ok_or_else(|| bad("team is a run"))?;
    let token = text(run, "token")?.to_owned();
    let raw = run.to_string();
    if raw.len() > MAX_RUN { Err(bad("the run is too large to keep")) } else { Ok((raw, token)) }
}

/// The values and rows of new calls that wait for a page to start them (`claimCall`).
fn rows_of(params: &Value, first: &mut Vec<Value>, tail: &str) -> R<Vec<String>> {
    let calls = params["calls"].as_array().cloned().unwrap_or_default();
    if calls.len() > MAX_AT_ONCE {
        return Err(bad("at most 4 agents work at a time"));
    }
    calls
        .iter()
        .map(|call| {
            first.extend([json!(format!("call-{}", rp_applet_guest::uuid_v4())), json!(text(call, "agent")?), json!(text(call, "request")?), json!(call["readings"].as_i64().unwrap_or(0).clamp(0, 2))]);
            let at = first.len();
            Ok(format!("SELECT ?{}, ?{}, ?{}, ?{}, {tail}", at - 3, at - 2, at - 1, at))
        })
        .collect()
}

/// A team is called: its leader is asked first.
pub fn start_team(ctx: &Ctx, params: Value) -> R {
    let (raw, _) = run_of(&params)?;
    let mut values = vec![json!(text(&params, "groupId")?), json!(text(&params, "parentChatId")?), json!(text(&params, "text")?), json!(now()), json!(raw)];
    let rows = rows_of(&params, &mut values, "?1, ?2, '', ?3, 'requested', ?4, 'team', ?5, 0")?;
    if rows.len() != 1 {
        return Err(bad("calls is the leader's"));
    }
    migrate(ctx)?;
    execute(ctx, &format!("INSERT INTO calls (id, agent, request, readings, group_id, parent_chat_id, chat_id, text, state, created_at, made_by, team, step) {}", rows[0]), Value::Array(values))?;
    Ok(json!({ "ok": true }))
}

/// The run goes from the state named by `from` to `team`, with the calls of its
/// next step, all at once and by one page. `over`: its chat's agents have used
/// what they may, so nothing was asked of them.
pub fn advance_team(ctx: &Ctx, params: Value) -> R {
    let (group, from) = (text(&params, "groupId")?, text(&params, "from")?);
    let (raw, token) = run_of(&params)?;
    let step = params["step"].as_i64().unwrap_or(0);
    let mut values = vec![json!(group), json!(token), json!(now()), json!(step), json!(raw)];
    let same = "FROM (SELECT parent_chat_id, text, decider FROM calls WHERE group_id = ?1 AND json_extract(team, '$.token') = ?2 LIMIT 1) g";
    let rows = rows_of(&params, &mut values, &format!("?1, g.parent_chat_id, '', g.text, 'requested', ?3, 'team', ?5, ?4, g.decider {same}"))?;
    migrate(ctx)?;
    if !rows.is_empty() && query(ctx, &format!("SELECT 1 AS n WHERE {MAY_USE}"), json!([group]))?.is_empty() {
        return Ok(json!({ "advanced": false, "over": true }));
    }
    let mut statements = vec![json!({ "sql": format!("UPDATE calls SET team = ?3 WHERE group_id = ?1 AND json_extract(team, '$.token') = ?2 AND {RESTS}"), "params": [group, from, raw] })];
    if !rows.is_empty() {
        statements.push(json!({
            "sql": format!("INSERT INTO calls (id, agent, request, readings, group_id, parent_chat_id, chat_id, text, state, created_at, made_by, team, step, decider) {}", rows.join(" UNION ALL ")),
            "params": values,
        }));
    }
    ctx.op("resourceDb.batch", json!({ "database": crate::DB, "statements": statements }))?;
    let mine = !query(ctx, "SELECT id FROM calls WHERE group_id = ?1 AND json_extract(team, '$.token') = ?2 LIMIT 1", json!([group, token]))?.is_empty();
    Ok(json!({ "advanced": mine, "over": false }))
}

/// What the person thought of a finished run, or that it was put away.
pub fn note_team(ctx: &Ctx, params: Value) -> R {
    let (raw, _) = run_of(&params)?;
    migrate(ctx)?;
    let changed = execute(ctx, "UPDATE calls SET team = ?2 WHERE group_id = ?1 AND team IS NOT NULL AND delivered_at IS NOT NULL", json!([text(&params, "groupId")?, raw]))?;
    Ok(json!({ "changed": changed > 0 }))
}

/// A method of the Resource that holds the team `address` (`<resourceId>/<teamId>`).
fn ask_team(ctx: &Ctx, verb: &str, params: &Value, mut rest: Value) -> R {
    let (resource, team) = text(params, "team")?.split_once('/').ok_or_else(|| bad("team is <resourceId>/<teamId>"))?;
    ctx.op("resources.listByType", json!({ "resourceType": AGENTS_TYPE }))?;
    rest["resourceId"] = json!(resource);
    rest["teamId"] = json!(team);
    Ok(ctx.op("methods.invoke", json!({ "name": format!("{AGENTS}.{verb}"), "params": rest }))?)
}

pub fn get_saved_team(ctx: &Ctx, params: Value) -> R {
    ask_team(ctx, "getTeam", &params, json!({}))
}

/// Keeps a plan the leader wrote in its team, beside those there are.
pub fn keep_plan(ctx: &Ctx, params: Value) -> R {
    let team = ask_team(ctx, "getTeam", &params, json!({}))?;
    let mut plans = team["plans"].as_array().cloned().unwrap_or_default();
    let plan = params.get("plan").filter(|plan| plan["id"].is_string()).ok_or_else(|| bad("plan is required"))?;
    if !plans.iter().any(|kept| kept["id"] == plan["id"]) {
        plans.push(plan.clone());
        ask_team(ctx, "saveTeam", &params, json!({ "changes": { "plans": plans } }))?;
    }
    Ok(json!({ "ok": true }))
}

pub fn judge_plan(ctx: &Ctx, params: Value) -> R {
    ask_team(ctx, "judgePlan", &params, json!({ "planId": text(&params, "planId")?, "run": text(&params, "run")?, "for": params["for"].as_str().unwrap_or_default(), "steps": params["steps"] }))
}
