//! The rules of `calls.rs` against real SQLite.
use super::*;
use rp_applet_guest::testing::{set_caller, set_op_handler};
use rp_applet_guest::{Caller, CallerAgent};
use rusqlite::{params_from_iter, types::Value as Sql, Connection};

fn ctx() -> Ctx {
    Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r-1".into()) }
}

std::thread_local! {
    static STARTS: std::cell::RefCell<Vec<Value>> = const { std::cell::RefCell::new(Vec::new()) };
    static CONFIG: std::cell::RefCell<String> = const { std::cell::RefCell::new(String::new()) };
    static OLD_CORE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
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
            "eventEmit" => json!(null),
            "agents.mcpServers" => json!({ "servers": [{ "id": "rightplace", "name": "RightPlace", "defaultOn": true }, { "id": "mcp-1", "name": "Mine", "defaultOn": false }] }),
            "resources.get" => json!({ "id": "r-1", "config_json": CONFIG.with(|config| config.borrow().clone()) }),
            "agents.start" => {
                STARTS.with(|starts| starts.borrow_mut().push(params.clone()));
                if OLD_CORE.with(std::cell::Cell::get) && params.get("memorySilos").is_some() {
                    return Err(("invalid_argument".into(), "agents.start does not accept memorySilos".into()));
                }
                json!({ "cwd": "/p", "alreadyRunning": false })
            }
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
        "resources.listByType" => { assert_eq!(params["resourceType"], "rightplace.agent.agents"); listed.set(true); json!([]) }
        "methods.invoke" => match params["name"].as_str().unwrap() {
            "@rightplace/agent.get" => { assert!(listed.get()); assert_eq!(params["params"], json!({ "resourceId": "r-1", "agentId": "kai" })); json!({ "name": "Kai" }) }
            "@rightplace/agent.list" => return Err(("not_found".into(), "not installed".into())),
            other => panic!("{other}"),
        },
        other => panic!("{other}"),
    }));
    assert_eq!(get_saved_agent(&ctx(), json!({ "agent": "r-1/kai" })).unwrap()["name"], "Kai");
    assert!(get_saved_agent(&ctx(), json!({ "agent": "r-1" })).is_err());
    assert_eq!(list_saved_agents(&ctx(), json!({ "projectId": "p" })).unwrap(), json!({ "available": false, "agents": [], "teams": [] }));
}

/// The program of a chat, as Core names it: its own conversation, not the chat's id.
fn as_program(conversation: &str) {
    set_caller(Some(Caller { kind: "agent".into(), agent: Some(CallerAgent { product: "claude-code".into(), conversation: conversation.into(), connection_id: None }), ..Default::default() }));
}

fn key(id: &str) -> String {
    call_key(&ctx(), json!({ "id": id })).unwrap()["key"].as_str().unwrap().to_owned()
}

fn ask(key: &str, agents: &[&str]) -> Result<Value, MethodError> {
    call_agents(&ctx(), json!({ "key": key, "calls": agents.iter().map(|agent| json!({ "agent": agent, "request": "Do it" })).collect::<Vec<_>>() }))
}

fn open_calls() -> Vec<Value> {
    list_calls(&ctx(), json!({})).unwrap()["calls"].as_array().unwrap().clone()
}

fn finish(id: &Value, state: &str, tokens: i64) {
    assert_eq!(claim_call(&ctx(), json!({ "id": id })).unwrap()["claimed"], true);
    assert_eq!(claim_call(&ctx(), json!({ "id": id })).unwrap()["claimed"], false, "another page does not start it too");
    assert_eq!(start_call(&ctx(), json!({ "id": id, "chatId": "k" })).unwrap()["started"], true);
    assert_eq!(settle_call(&ctx(), json!({ "id": id, "state": state, "report": "r", "tokens": tokens })).unwrap()["settled"], true);
}

#[test]
fn only_the_program_of_a_chat_calls_and_only_for_its_chat() {
    serve();
    let parent = key("p");
    assert_eq!(parent, key("p"), "a chat has one key");
    set_caller(None);
    assert!(ask(&parent, &["Kai"]).is_err(), "a person or a page does not call this way");
    as_program("core-1");
    ask(&parent, &["Kai", "@Mira"]).unwrap();
    assert_eq!(open_calls().iter().map(|call| (call["agent"].clone(), call["state"].clone(), call["madeBy"].clone())).collect::<Vec<_>>(), [(json!("Kai"), json!("requested"), json!("chat")), (json!("Mira"), json!("requested"), json!("chat"))]);
    as_program("core-2");
    assert!(ask(&parent, &["Kai"]).is_err(), "the key is the first program's");
    assert!(ask("guess", &["Kai"]).is_err());
    // The chat's program starts anew, under another name of Core's.
    calls::program_started(&ctx(), "p").unwrap();
    ask(&parent, &["Kai"]).unwrap();
    // An agent's own chat has no key, and one it had before is refused.
    let own = key("k");
    set_called(&ctx(), json!({ "id": "k", "parentChatId": "p", "profile": { "id": "a", "name": "Kai", "color": "#0d9488" } })).unwrap();
    assert!(call_key(&ctx(), json!({ "id": "k" })).is_err());
    as_program("core-3");
    assert!(ask(&own, &["Mira"]).unwrap_err().message.contains("cannot call others"));
    set_caller(None);
}

#[test]
fn four_work_at_once_and_a_chat_without_its_person_stops_calling() {
    serve();
    let key = key("p");
    as_program("core-1");
    assert!(ask(&key, &["A", "B", "C", "D", "E"]).is_err());
    assert!(ask(&key, &["A", "a"]).is_err(), "one agent, one request");
    ask(&key, &["A", "B", "C"]).unwrap();
    assert!(ask(&key, &["D", "E"]).is_err());
    for call in open_calls() {
        finish(&call["id"], "reported", 1);
    }
    for _ in 0..9 {
        ask(&key, &["A"]).unwrap();
        finish(&open_calls().iter().find(|call| call["state"] == "requested").unwrap()["id"], "reported", 1);
    }
    assert!(ask(&key, &["A"]).unwrap_err().message.contains("since the person last wrote"));
    std::thread::sleep(std::time::Duration::from_millis(3));
    save_chat(&ctx(), json!({ "chat": { "id": "p", "agentId": "opencode", "person": true } })).unwrap();
    ask(&key, &["A"]).unwrap();
    set_caller(None);
}

#[test]
fn the_budget_holds_until_the_person_allows_more() {
    serve();
    let key = key("p");
    as_program("core-1");
    ask(&key, &["A"]).unwrap();
    finish(&open_calls()[0]["id"], "reported", 2_100_000);
    assert_eq!(list_calls(&ctx(), json!({})).unwrap()["used"], json!([{ "id": "p", "chatId": "k", "used": 2_100_000, "budget": 2_000_000 }]));
    assert!(ask(&key, &["A"]).unwrap_err().message.contains("Go on"));
    assert!(allow_more(&ctx(), json!({ "id": "p" })).is_err(), "an agent does not allow itself more");
    set_caller(None);
    allow_more(&ctx(), json!({ "id": "p" })).unwrap();
    as_program("core-1");
    ask(&key, &["A"]).unwrap();
    set_caller(None);
}

#[test]
fn the_model_hears_of_its_calls_also_when_all_failed_but_not_after_stop_all() {
    serve();
    let key = key("p");
    as_program("core-1");
    ask(&key, &["A"]).unwrap();
    let first = open_calls()[0].clone();
    finish(&first["id"], "failed", 0);
    let send = |group: &Value, queued: &str| send_reports(&ctx(), json!({ "groupId": group, "queuedId": queued, "message": { "text": "r" } })).unwrap()["sent"] == true;
    assert!(send(&first["groupId"], "q1"));
    ask(&key, &["A", "B"]).unwrap();
    let calls = open_calls();
    finish(&calls[0]["id"], "reported", 5);
    claim_call(&ctx(), json!({ "id": calls[1]["id"] })).unwrap();
    add_queued(&ctx(), json!({ "id": "k", "queuedId": "mine", "message": { "text": "the person's own" } })).unwrap();
    stop_calls(&ctx(), json!({ "id": "p" })).unwrap();
    assert_eq!(start_call(&ctx(), json!({ "id": calls[1]["id"], "chatId": "n" })).unwrap()["started"], false, "stopped while it was being started");
    assert!(!send(&calls[0]["groupId"], "q2"));
    assert_eq!(open_calls().iter().map(|call| (call["state"].clone(), call["held"].clone())).collect::<Vec<_>>(), [(json!("reported"), json!(true)), (json!("stopped"), json!(true))]);
    assert_eq!(list_queue(&ctx(), json!({ "id": "k" })).unwrap()["rows"].as_array().unwrap().len(), 1, "what the person wrote stays");
    dismiss_calls(&ctx(), json!({ "groupId": calls[0]["groupId"] })).unwrap();
    assert!(open_calls().is_empty());
    set_caller(None);
}

#[test]
fn stop_all_takes_back_a_request_that_still_waits() {
    serve();
    call_two();
    add_queued(&ctx(), json!({ "id": "k", "queuedId": "w", "message": { "text": "<agent-request id=\"c1\" from=\"x\">go</agent-request>" } })).unwrap();
    stop_calls(&ctx(), json!({ "id": "p" })).unwrap();
    assert!(list_queue(&ctx(), json!({ "id": "k" })).unwrap()["rows"].as_array().unwrap().is_empty());
}

#[test]
fn a_plain_chat_is_told_again_only_when_its_conversation_is_another() {
    serve();
    let identity = || list_chats(&ctx(), json!({})).unwrap()["chats"].as_array().unwrap().iter().find(|chat| chat["id"] == "p").unwrap()["identity"].clone();
    let save = |session: &str| save_chat(&ctx(), json!({ "chat": { "id": "p", "agentId": "opencode", "agentSessionId": session } })).unwrap();
    save("s1");
    set_identity(&ctx(), json!({ "id": "p", "hash": "h" })).unwrap();
    save("s1");
    assert_eq!(identity(), "h");
    save("s2");
    assert_eq!(identity(), Value::Null);
}

#[test]
fn a_called_agent_reaches_the_picked_silos_or_none() {
    serve();
    let start = |id: &str, more: Value| {
        let mut params = json!({ "key": id, "agentId": "opencode" });
        params.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        start_agent(&ctx(), params).unwrap();
        STARTS.with(|starts| starts.borrow_mut().drain(..).map(|start| (start["memorySilos"].clone(), start["mcp"].clone())).collect::<Vec<_>>())
    };
    set_called(&ctx(), json!({ "id": "k", "parentChatId": "p", "profile": { "id": "a", "name": "Kai", "color": "#0d9488" } })).unwrap();
    assert_eq!(start("p", json!({ "tools": true })), [(Value::Null, json!(["rightplace"]))], "a plain chat has no limit");
    assert_eq!(start("k", json!({ "silos": ["s-1"] })), [(json!(["s-1"]), json!(["rightplace"]))]);
    // Whatever the page says or leaves out: a called agent is always limited.
    assert_eq!(start("k", json!({ "tools": true })), [(json!([]), Value::Null)]);
    OLD_CORE.with(|old| old.set(true));
    assert_eq!(start("k", json!({ "silos": ["s-1"] })), [(json!(["s-1"]), json!(["rightplace"])), (Value::Null, Value::Null)]);
    OLD_CORE.with(|old| old.set(false));
}

#[test]
fn agents_read_each_others_answers_as_often_as_asked_and_then_the_chat_decides() {
    serve();
    call_two();
    let next = || next_stage(&ctx(), json!({ "groupId": "g" })).unwrap()["calls"].as_array().unwrap().clone();
    let settle = |id: &str, state: &str| assert_eq!(settle_call(&ctx(), json!({ "id": id, "state": state, "report": id, "tokens": 5 })).unwrap()["settled"], true, "{id}");
    assert_eq!(set_round(&ctx(), json!({ "groupId": "g", "readings": 1 })).unwrap()["changed"], true);
    settle("c1", "reported");
    assert!(next().is_empty(), "one still works");
    settle("c2", "reported");
    assert!(!send("q0"), "they read first");
    let second = next();
    assert_eq!(second.iter().map(|call| (call["id"].clone(), call["chatId"].clone(), call["stage"].clone(), call["state"].clone())).collect::<Vec<_>>(), [(json!("c1-2"), json!("k"), json!(2), json!("running")), (json!("c2-2"), json!("n"), json!(2), json!("running"))]);
    assert!(next().is_empty(), "another page does not ask them too");
    settle("c1-2", "reported");
    settle("c2-2", "failed");
    assert!(next().is_empty(), "read once, as asked");
    // The person decides, then leaves it to the chat after all.
    set_round(&ctx(), json!({ "groupId": "g", "decider": "person" })).unwrap();
    assert!(!send("q1"));
    set_round(&ctx(), json!({ "groupId": "g", "decider": "chat" })).unwrap();
    assert_eq!(open_calls().len(), 4, "every answer is still there");
    assert!(send("q2"));
    assert!(open_calls().is_empty());
    assert_eq!(set_round(&ctx(), json!({ "groupId": "g", "readings": 2 })).unwrap()["changed"], false, "it has gone on");
}

#[test]
fn a_round_goes_to_its_decision_when_there_is_nobody_to_read_or_nothing_left_to_use() {
    for (second, tokens) in [("failed", 0), ("reported", 3_000_000)] {
        serve();
        call_two();
        set_round(&ctx(), json!({ "groupId": "g", "readings": 2 })).unwrap();
        settle_call(&ctx(), json!({ "id": "c1", "state": "reported", "report": "a", "tokens": tokens })).unwrap();
        settle_call(&ctx(), json!({ "id": "c2", "state": second, "report": "b" })).unwrap();
        assert!(next_stage(&ctx(), json!({ "groupId": "g" })).unwrap()["calls"].as_array().unwrap().is_empty());
        assert!(send("q"));
    }
    serve();
    call_two();
    set_round(&ctx(), json!({ "groupId": "g", "readings": 2 })).unwrap();
    stop_calls(&ctx(), json!({ "id": "p" })).unwrap();
    assert!(next_stage(&ctx(), json!({ "groupId": "g" })).unwrap()["calls"].as_array().unwrap().is_empty(), "Stop all ends it");
    for bad in [json!(3), json!(-1), json!("1")] {
        assert!(set_round(&ctx(), json!({ "groupId": "g", "readings": bad })).is_err());
    }
}

#[test]
fn a_chats_model_can_ask_for_a_round_and_an_agent_cannot_change_one() {
    serve();
    let key = key("p");
    as_program("core-1");
    call_agents(&ctx(), json!({ "key": key, "readings": 1, "calls": [{ "agent": "A", "request": "x" }, { "agent": "B", "request": "x" }] })).unwrap();
    let group = open_calls()[0]["groupId"].clone();
    assert!(set_round(&ctx(), json!({ "groupId": group, "readings": 2 })).is_err());
    set_caller(None);
    for (call, chat) in open_calls().iter().zip(["k", "n"]) {
        claim_call(&ctx(), json!({ "id": call["id"] })).unwrap();
        start_call(&ctx(), json!({ "id": call["id"], "chatId": chat })).unwrap();
        settle_call(&ctx(), json!({ "id": call["id"], "state": "reported", "report": "r" })).unwrap();
    }
    assert_eq!(next_stage(&ctx(), json!({ "groupId": group })).unwrap()["calls"].as_array().unwrap().len(), 2);
}

#[test]
fn a_team_moves_on_once_from_each_state_and_goes_to_its_chat_when_done() {
    serve();
    let run = |token: &str, phase: &str| json!({ "token": token, "phase": phase, "name": "Feature team" });
    let member = |agent: &str, readings: i64| json!({ "agent": agent, "request": "Do it", "readings": readings });
    start_team(&ctx(), json!({ "groupId": "g", "parentChatId": "p", "text": "@Feature team go", "team": run("a", "choose"), "calls": [member("r/mira", 0)] })).unwrap();
    let step = |n: i64| open_calls().into_iter().filter(|call| call["step"] == n).collect::<Vec<_>>();
    let finish_all = |n: i64| for (call, chat) in step(n).iter().zip(["k", "n"]) {
        if call["state"] == "requested" {
            claim_call(&ctx(), json!({ "id": call["id"] })).unwrap();
            start_call(&ctx(), json!({ "id": call["id"], "chatId": chat })).unwrap();
        }
        settle_call(&ctx(), json!({ "id": call["id"], "state": "reported", "report": "r", "tokens": 5 })).unwrap();
    };
    let go = |from: &str, to: &str, phase: &str, n: i64, calls: Value| advance_team(&ctx(), json!({ "groupId": "g", "from": from, "team": run(to, phase), "step": n, "calls": calls })).unwrap()["advanced"] == true;
    assert_eq!((&step(0)[0]["agent"], &step(0)[0]["madeBy"], &step(0)[0]["team"]["phase"]), (&json!("r/mira"), &json!("team"), &json!("choose")));
    assert!(!go("a", "b", "steps", 1, json!([member("r/kai", 0)])), "the leader still thinks");
    finish_all(0);
    assert!(!send("q0"), "a team that has not finished says nothing to its chat");
    assert!(go("a", "b", "steps", 1, json!([member("r/kai", 1), member("r/noor", 1)])));
    assert!(!go("a", "c", "steps", 1, json!([member("r/kai", 0)])), "another page is too late");
    assert_eq!(step(1).len(), 2);
    finish_all(1);
    // Reading each other is the step's own, and asks nobody of an earlier step.
    let read = next_stage(&ctx(), json!({ "groupId": "g" })).unwrap()["calls"].as_array().unwrap().clone();
    assert_eq!(read.iter().map(|call| (call["step"].clone(), call["stage"].clone())).collect::<Vec<_>>(), [(json!(1), json!(2)), (json!(1), json!(2))]);
    for call in &read {
        settle_call(&ctx(), json!({ "id": call["id"], "state": "reported", "report": "r" })).unwrap();
    }
    assert!(go("b", "d", "judge", 2, json!([member("r/mira", 0)])));
    finish_all(2);
    assert!(go("d", "e", "done", 2, json!([])));
    assert!(open_calls().iter().all(|call| call["team"]["phase"] == "done"), "one state for the whole message");
    assert!(send("q1"));
    assert_eq!(open_calls().len(), 6, "it stays to be judged by the person");
    assert!(open_calls().iter().all(|call| call["delivered"] == true));
    note_team(&ctx(), json!({ "groupId": "g", "team": { "token": "e", "phase": "done", "closed": true } })).unwrap();
    assert!(open_calls().is_empty());
}

#[test]
fn a_team_stops_before_a_step_its_chat_may_not_pay_for_and_after_stop_all() {
    serve();
    let run = |token: &str| json!({ "token": token, "phase": "steps" });
    let start = |tokens: i64| {
        start_team(&ctx(), json!({ "groupId": "g", "parentChatId": "p", "text": "go", "team": run("a"), "calls": [{ "agent": "r/mira", "request": "x" }] })).unwrap();
        let id = open_calls()[0]["id"].clone();
        claim_call(&ctx(), json!({ "id": id })).unwrap();
        start_call(&ctx(), json!({ "id": id, "chatId": "k" })).unwrap();
        settle_call(&ctx(), json!({ "id": id, "state": "reported", "report": "r", "tokens": tokens })).unwrap();
    };
    let go = || advance_team(&ctx(), json!({ "groupId": "g", "from": "a", "team": run("b"), "step": 1, "calls": [{ "agent": "r/kai", "request": "x" }] })).unwrap();
    start(3_000_000);
    assert_eq!(go(), json!({ "advanced": false, "over": true }));
    allow_more(&ctx(), json!({ "id": "p" })).unwrap();
    assert_eq!(go()["advanced"], true);
    serve();
    start(1);
    stop_calls(&ctx(), json!({ "id": "p" })).unwrap();
    assert_eq!(go()["advanced"], false);
    assert_eq!(open_calls().len(), 1);
    dismiss_calls(&ctx(), json!({ "groupId": "g" })).unwrap();
    assert!(open_calls().is_empty(), "a run that was not finished leaves nothing behind");
}

#[test]
fn a_resource_has_its_own_choice_of_tools() {
    serve();
    CONFIG.with(|config| *config.borrow_mut() = r#"{"mcp":{"rightplace":false}}"#.into());
    let given = |params: Value| {
        STARTS.with(|starts| starts.borrow_mut().clear());
        start_agent(&ctx(), params).unwrap();
        STARTS.with(|starts| starts.borrow()[0]["mcp"].clone())
    };
    let plain = || json!({ "key": "p", "agentId": "opencode", "tools": true });
    assert_eq!(given(plain()), Value::Null, "turned off when the Resource was added");
    let set = |id: &str, on: bool| set_tool_server(&ctx(), json!({ "id": id, "on": on }));
    set("rightplace", true).unwrap();
    let listed = set("mcp-1", true).unwrap();
    assert_eq!(listed["servers"][1], json!({ "id": "mcp-1", "name": "Mine", "builtIn": false, "on": true }));
    assert_eq!(given(plain()), json!(["rightplace", "mcp-1"]));
    // A called agent is held to its silos, which another server does not know.
    set_called(&ctx(), json!({ "id": "k", "parentChatId": "p", "profile": { "id": "a", "name": "Kai", "color": "#0d9488" } })).unwrap();
    let called = || json!({ "key": "k", "agentId": "opencode", "silos": ["s-1"] });
    assert_eq!(given(called()), json!(["rightplace"]));
    set("rightplace", false).unwrap();
    assert_eq!(given(called()), Value::Null);
    assert!(set("gone", true).is_err());
}
