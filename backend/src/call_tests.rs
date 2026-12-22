//! The rules of `calls.rs` against real SQLite.
use super::*;
use rp_applet_guest::testing::set_op_handler;
use rusqlite::{params_from_iter, types::Value as Sql, Connection};

fn ctx() -> Ctx {
    Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r-1".into()) }
}

fn serve() {
    let db = Connection::open_in_memory().unwrap();
    let mut migrated = false;
    set_op_handler(move |name, params| {
        let sql = params["sql"].as_str().unwrap_or_default();
        let values_of = |list: &Value| params_from_iter(list.as_array().into_iter().flatten().map(|value| match value {
            Value::Null => Sql::Null,
            Value::Number(n) => Sql::Integer(n.as_i64().unwrap()),
            Value::String(s) => Sql::Text(s.clone()),
            other => panic!("{other}"),
        }).collect::<Vec<_>>());
        let values = || values_of(&params["params"]);
        Ok(match name {
            "resourceDb.batch" => {
                for step in params["statements"].as_array().unwrap() {
                    db.execute(step["sql"].as_str().unwrap(), values_of(&step["params"])).unwrap();
                }
                json!(null)
            }
            "resourceDb.migrate" => {
                if !std::mem::replace(&mut migrated, true) {
                    for step in params["migrations"].as_array().unwrap() {
                        db.execute_batch(step["sql"].as_str().unwrap()).unwrap();
                    }
                }
                json!(null)
            }
            "resourceDb.execute" => json!(db.execute(sql, values()).unwrap()),
            "resourceDb.query" => {
                let mut statement = db.prepare(sql).unwrap();
                let names: Vec<String> = statement.column_names().iter().map(|name| (*name).to_owned()).collect();
                let rows = statement.query_map(values(), |row| {
                    let mut out = json!({});
                    for (i, name) in names.iter().enumerate() {
                        out[name] = match row.get::<_, Sql>(i)? { Sql::Null => Value::Null, Sql::Integer(n) => json!(n), Sql::Text(s) => json!(s), other => panic!("{other:?}") };
                    }
                    Ok(out)
                }).unwrap();
                Value::Array(rows.map(Result::unwrap).collect())
            }
            other => panic!("{other}"),
        })
    });
    for id in ["p", "k", "n"] {
        save_chat(&ctx(), json!({ "chat": { "id": id, "agentId": "opencode" } })).unwrap();
    }
}

fn call_two() {
    add_calls(&ctx(), json!({ "groupId": "g", "parentChatId": "p", "text": "@Kai @Noor go", "calls": [{ "id": "c1", "chatId": "k" }, { "id": "c2", "chatId": "n" }] })).unwrap();
}

fn send(queued: &str) -> bool {
    send_reports(&ctx(), json!({ "groupId": "g", "queuedId": queued, "message": { "text": "reports" } })).unwrap()["sent"] == true
}

fn dismiss() -> bool {
    dismiss_calls(&ctx(), json!({ "groupId": "g" })).unwrap()["dismissed"] == true
}

#[test]
fn a_message_goes_on_once_and_only_when_every_agent_has_answered() {
    serve();
    call_two();
    let settle = |id: &str, state: &str| settle_call(&ctx(), json!({ "id": id, "state": state, "report": "r" })).unwrap()["settled"] == true;
    assert!(settle("c1", "reported"));
    assert!(!settle("c1", "failed"), "a second page does not say it again");
    assert!(!send("q1") && !dismiss(), "one still works");
    assert!(settle("c2", "failed"));
    assert!(send("q2"));
    assert!(!send("q3") && !dismiss(), "a second page does not send it again");
    let waiting = list_queue(&ctx(), json!({ "id": "p" })).unwrap();
    assert_eq!((waiting["rows"].as_array().unwrap().len(), &waiting["rows"][0]["id"], &waiting["rows"][0]["message"]["text"]), (1, &json!("q2"), &json!("reports")));
    assert_eq!(list_calls(&ctx(), json!({})).unwrap()["calls"], json!([]));
}

#[test]
fn nothing_goes_on_when_no_agent_answered_and_the_person_can_clear_it() {
    serve();
    call_two();
    for id in ["c1", "c2"] {
        settle_call(&ctx(), json!({ "id": id, "state": "stopped" })).unwrap();
    }
    assert!(!send("q1"));
    assert_eq!(list_calls(&ctx(), json!({})).unwrap()["calls"].as_array().unwrap().len(), 2);
    assert!(dismiss());
    assert_eq!(list_calls(&ctx(), json!({})).unwrap()["calls"], json!([]));
}

#[test]
fn an_agents_chat_is_one_level_below_and_outlives_the_chat_that_called_it() {
    serve();
    let profile = json!({ "id": "a-1", "name": "Kai", "color": "#0d9488" });
    set_called(&ctx(), json!({ "id": "k", "parentChatId": "p", "profile": profile })).unwrap();
    assert!(set_called(&ctx(), json!({ "id": "n", "parentChatId": "k", "profile": profile })).is_err(), "no third level");
    assert!(set_called(&ctx(), json!({ "id": "n", "parentChatId": "gone", "profile": profile })).is_err());
    assert!(set_called(&ctx(), json!({ "id": "n", "parentChatId": "n", "profile": profile })).is_err());
    let find = |id: &str| list_chats(&ctx(), json!({})).unwrap()["chats"].as_array().unwrap().iter().find(|chat| chat["id"] == id).cloned();
    assert_eq!((&find("k").unwrap()["parentChatId"], &find("k").unwrap()["profile"]), (&json!("p"), &profile));
    call_two();
    delete_chat(&ctx(), json!({ "id": "p" })).unwrap();
    assert_eq!((&find("k").unwrap()["parentChatId"], &find("k").unwrap()["profile"]["name"]), (&Value::Null, &json!("Kai")));
    assert_eq!(list_calls(&ctx(), json!({})).unwrap()["calls"], json!([]));
}

#[test]
fn a_provider_keeps_the_last_models_it_listed() {
    serve();
    save_options(&ctx(), json!({ "agentId": "opencode", "models": [{ "id": "a", "name": "A" }] })).unwrap();
    save_options(&ctx(), json!({ "agentId": "opencode", "models": [{ "id": "b", "name": "B" }], "modes": [{ "id": "ask", "name": "Ask" }] })).unwrap();
    assert_eq!(list_options(&ctx(), json!({})).unwrap()["options"], json!([{ "agentId": "opencode", "models": [{ "id": "b", "name": "B" }], "modes": [{ "id": "ask", "name": "Ask" }] }]));
}

#[test]
fn agents_are_asked_through_the_agents_applet_after_listing_them() {
    let listed = std::cell::Cell::new(false);
    set_op_handler(move |name, params| Ok(match name {
        "resources.listByType" => { assert_eq!(params["resourceType"], "rightplace.agent.agent"); listed.set(true); json!([]) }
        "methods.invoke" => match params["name"].as_str().unwrap() {
            "@rightplace/agent.get" => { assert!(listed.get()); assert_eq!(params["params"], json!({ "resourceId": "a-1" })); json!({ "name": "Kai" }) }
            "@rightplace/agent.list" => return Err(("not_found".into(), "not installed".into())),
            other => panic!("{other}"),
        },
        other => panic!("{other}"),
    }));
    assert_eq!(get_saved_agent(&ctx(), json!({ "agent": "a-1" })).unwrap()["name"], "Kai");
    assert_eq!(list_saved_agents(&ctx(), json!({ "projectId": "p" })).unwrap(), json!({ "available": false, "agents": [] }));
}
