use super::dispatch;
use crate::home::Home;
use serde_json::{Value, json};
use tempfile::{TempDir, tempdir};

fn new_home() -> (TempDir, Home) {
    let dir = tempdir().unwrap();
    let home = Home::new(dir.path());
    (dir, home)
}

fn send(home: &Home, request: Value) -> Value {
    dispatch(home, request).unwrap()
}

fn bind(home: &Home) {
    send(
        home,
        json!({"op":"bind","alias":"输入法","provider":"codex","session":"codex-a","turn":"run1"}),
    );
}

#[test]
fn 两会话反序答复后各自领取且重启可补收() {
    // 场景：Claude 和 Codex 用同一请求号提问，反序回复后各自收取，确认前重读不会丢失。
    let (_dir, home) = new_home();
    bind(&home);
    send(
        &home,
        json!({"op":"bind","alias":"桌面","provider":"claude","session":"cc-b","turn":"run2"}),
    );
    assert_eq!(
        send(
            &home,
            json!({"op":"ask","alias":"输入法","session":"codex-a","turn":"run1","text":"哪一项？","key":"k"})
        )["id"],
        "Q1"
    );
    assert_eq!(
        send(
            &home,
            json!({"op":"ask","alias":"桌面","session":"cc-b","turn":"run2","text":"汇总？","key":"k"})
        )["id"],
        "Q2"
    );
    send(&home, json!({"op":"answer","id":"Q2","text":"是"}));
    let poll = json!({"op":"poll","alias":"输入法","session":"codex-a","turn":"run1"});
    assert_eq!(send(&home, poll.clone()), json!({"message":null}));
    send(&home, json!({"op":"answer","id":"Q1","text":"离线"}));
    assert_eq!(send(&home, poll.clone())["message"]["answer"], "离线");
    let reopened = Home::new(home.root.clone());
    assert_eq!(send(&reopened, poll.clone())["message"]["id"], "Q1");
    assert!(
        dispatch(
            &home,
            json!({"op":"ack","alias":"输入法","session":"codex-a","turn":"run1","id":"Q2"})
        )
        .is_err()
    );
    send(
        &home,
        json!({"op":"ack","alias":"输入法","session":"codex-a","turn":"run1","id":"Q1"}),
    );
    assert_eq!(send(&home, poll), json!({"message":null}));
    assert_eq!(
        send(
            &home,
            json!({"op":"poll","alias":"桌面","session":"cc-b","turn":"run2"})
        )["message"]["answer"],
        "是"
    );
    let view = send(&home, json!({"op":"overview"}));
    assert_eq!(view["messages"][0]["id"], "Q2");
    assert_eq!(view["messages"][1]["status"], "received");
}

fn question() -> Value {
    json!({"op":"ask","alias":"输入法","session":"codex-a","turn":"run1","text":"哪一项？","key":"k"})
}

#[test]
fn 解绑使旧答复和旧轮次失效且不可复活() {
    // 场景：解绑再换轮次，旧编号、旧投递和旧会话工具都不能出现在新会话。
    let (_dir, home) = new_home();
    bind(&home);
    bind(&home);
    send(&home, question());
    send(
        &home,
        json!({"op":"direct","alias":"输入法","text":"先暂停"}),
    );
    let next =
        json!({"op":"bind","alias":"输入法","provider":"codex","session":"codex-a","turn":"run2"});
    assert!(dispatch(&home, next.clone()).is_err());
    assert!(
        dispatch(
            &home,
            json!({"op":"unbind","alias":"输入法","session":"codex-a","turn":"run2"})
        )
        .is_err()
    );
    send(
        &home,
        json!({"op":"unbind","alias":"输入法","session":"codex-a","turn":"run1"}),
    );
    assert!(dispatch(&home,json!({"op":"bind","alias":"输入法","provider":"claude","session":"codex-a","turn":"run1"})).is_err());
    send(&home, next);
    assert!(dispatch(&home, question()).is_err());
    assert!(dispatch(&home, json!({"op":"answer","id":"Q1","text":"离线"})).is_err());
    assert!(dispatch(&home,json!({"op":"direct","alias":"输入法","session":"codex-a","turn":"run1","text":"先暂停"})).is_err());
    assert_eq!(
        send(
            &home,
            json!({"op":"poll","alias":"输入法","session":"codex-a","turn":"run2"})
        ),
        json!({"message":null})
    );
    assert_eq!(send(&home, json!({"op":"claim"})), json!({"message":null}));
    assert_eq!(
        send(&home, json!({"op":"overview"}))["messages"][0]["status"],
        "stale"
    );
}

#[test]
fn 重复的请求或事件不能生成另一条消息() {
    // 场景：同一事件重复接收返回既有编号，篡改文字或用作另一个操作应拒绝。
    let (_dir, home) = new_home();
    bind(&home);
    assert_eq!(send(&home, question())["id"], "Q1");
    assert_eq!(send(&home, question())["id"], "Q1");
    let mut changed = question();
    changed["text"] = json!("别的");
    assert!(dispatch(&home, changed).is_err());
    let direct = json!({"op":"direct","alias":"输入法","text":"先暂停","event":"e1"});
    assert_eq!(send(&home, direct.clone())["id"], "M2");
    assert_eq!(send(&home, direct)["id"], "M2");
    assert!(
        dispatch(
            &home,
            json!({"op":"answer","id":"Q1","text":"先暂停","event":"e1"})
        )
        .is_err()
    );
    let answer = json!({"op":"answer","id":"Q1","text":"离线","event":"e2"});
    assert_eq!(send(&home, answer.clone())["id"], "Q1");
    assert_eq!(send(&home, answer)["id"], "Q1");
    assert!(dispatch(&home, json!({"op":"answer","id":"Q1","text":"更正"})).is_err());
    assert_eq!(
        send(&home, json!({"op":"overview"}))["messages"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let poll = json!({"op":"poll","alias":"输入法","session":"codex-a","turn":"run1"});
    assert_eq!(send(&home, poll.clone())["message"]["id"], "M2");
    send(
        &home,
        json!({"op":"ack","alias":"输入法","session":"codex-a","turn":"run1","id":"M2"}),
    );
    assert_eq!(send(&home, poll)["message"]["id"], "Q1");
}

#[test]
fn 发送回执只允许明确重试且引用精确匹配问题() {
    // 场景：失败后不会自动重发，手动重试成功才允许通过平台索引定位问题。
    let (_dir, home) = new_home();
    bind(&home);
    send(&home, question());
    send(
        &home,
        json!({"op":"notify","alias":"输入法","session":"codex-a","turn":"run1","text":"已完成","key":"n1"}),
    );
    assert_eq!(send(&home, json!({"op":"overview"}))["online"], false);
    assert_eq!(send(&home, json!({"op":"claim"}))["message"]["id"], "Q1");
    assert_eq!(send(&home, json!({"op":"overview"}))["online"], true);
    send(&home, json!({"op":"settle","id":"Q1","delivery":"failed"}));
    assert_eq!(send(&home, json!({"op":"claim"}))["message"]["id"], "N2");
    send(
        &home,
        json!({"op":"settle","id":"N2","delivery":"sent","ref":"r2"}),
    );
    assert!(dispatch(&home, json!({"op":"resolve","ref":"r2"})).is_err());
    assert!(dispatch(&home, json!({"op":"answer","id":"N2","text":"OK"})).is_err());
    assert!(dispatch(&home, json!({"op":"retry","id":"N2"})).is_err());
    assert_eq!(send(&home, json!({"op":"claim"})), json!({"message":null}));
    send(&home, json!({"op":"retry","id":"Q1"}));
    assert_eq!(send(&home, json!({"op":"claim"}))["message"]["id"], "Q1");
    send(
        &home,
        json!({"op":"settle","id":"Q1","delivery":"sent","attempt":2,"ref":"r1"}),
    );
    assert_eq!(send(&home, json!({"op":"resolve","ref":"r1"}))["id"], "Q1");
    assert!(dispatch(&home, json!({"op":"resolve","ref":"R1"})).is_err());
    assert!(dispatch(&home, json!({"op":"settle","id":"Q1","delivery":"failed"})).is_err());
}

#[test]
fn 并行提问同一事件只能被一方认领() {
    // 场景：多个独立调用者同时写入和领取，事件与编号不能重复，也不能丢失。
    let (_dir, home) = new_home();
    bind(&home);
    std::thread::scope(|s| {
        for i in 0..12 {
            let home = &home;
            s.spawn(move || {
                let mut ask = question();
                ask["key"] = json!(format!("k{}", i % 6));
                send(home, ask);
            });
        }
    });
    let ids = std::thread::scope(|s| {
        let handles: Vec<_> = (0..12)
            .map(|_| s.spawn(|| send(&home, json!({"op":"claim"}))))
            .collect();
        handles
            .into_iter()
            .filter_map(|h| {
                h.join().unwrap()["message"]["id"]
                    .as_str()
                    .map(String::from)
            })
            .collect::<Vec<_>>()
    });
    let mut ids = ids;
    ids.sort();
    assert_eq!(ids, ["Q1", "Q2", "Q3", "Q4", "Q5", "Q6"]);
    let winners = std::thread::scope(|s| {
        let handles: Vec<_> = (0..6)
            .map(|i| {
                let home = &home;
                s.spawn(move || {
                    dispatch(
                        home,
                        json!({"op":"answer","id":"Q1","text":format!("答案{i}")}),
                    )
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().unwrap())
            .filter(Result::is_ok)
            .count()
    });
    assert_eq!(winners, 1);
}

#[test]
fn 参数异常不创建消息也不回显正文() {
    // 场景：非法别名、空文字、超长请求与同名绑定不会进入队列或泄漏用户文字。
    let (_dir, home) = new_home();
    for bad in ["", "x y", "a/b", "@a", "a\\b", "abc\t"] {
        assert!(
            dispatch(
                &home,
                json!({"op":"bind","alias":bad,"provider":"claude","session":"a","turn":"t"})
            )
            .is_err()
        );
    }
    send(
        &home,
        json!({"op":"bind","alias":"Hello","provider":"claude","session":"a","turn":"t"}),
    );
    assert!(
        dispatch(
            &home,
            json!({"op":"bind","alias":"hello","provider":"codex","session":"b","turn":"t"})
        )
        .is_err()
    );
    assert!(dispatch(&home, json!({"op":"direct","alias":"Hello","text":" "})).is_err());
    let err = dispatch(
        &home,
        json!({"op":"direct","alias":"Hello","text":"正文".repeat(1001)}),
    )
    .unwrap_err();
    assert!(!err.contains("正文正文"));
    assert_eq!(send(&home, json!({"op":"overview"}))["messages"], json!([]));
}

#[test]
fn 遗留发送结果不明不能自动重发且过期问答不能复活() {
    // 场景：打开中断的旧数据目录，未确认发送需手动决定，过期问题不能继续答复。
    let (_dir, home) = new_home();
    bind(&home);
    send(&home, question());
    let mut other = question();
    other["key"] = json!("two");
    send(&home, other);
    send(&home, json!({"op":"claim"}));
    let db = home.root.join("messages.json");
    let mut old: Value = serde_json::from_slice(&std::fs::read(&db).unwrap()).unwrap();
    old["records"][0]["sending_since"] = json!(1);
    old["records"][1]["message"]["created_at"] = json!(1);
    std::fs::write(&db, serde_json::to_vec(&old).unwrap()).unwrap();
    std::fs::write(home.root.join("messages.pulse"), "1").unwrap();
    let view = send(&home, json!({"op":"overview"}));
    assert_eq!(view["online"], false);
    assert_eq!(view["messages"][1]["delivery"], "unknown");
    assert_eq!(view["messages"][0]["status"], "stale");
    assert!(dispatch(&home, json!({"op":"answer","id":"Q2","text":"好的"})).is_err());
    assert_eq!(send(&home, json!({"op":"claim"})), json!({"message":null}));
    send(&home, json!({"op":"retry","id":"Q1"}));
    assert_eq!(send(&home, json!({"op":"claim"}))["message"]["id"], "Q1");
}

#[test]
fn 重复的持久化编号无法安全定位须拒绝处理() {
    // 场景：已有数据含重复问题号时，继续投递可能串线，保持原文件不动并报告错误。
    let (_dir, home) = new_home();
    bind(&home);
    send(&home, question());
    let db = home.root.join("messages.json");
    let mut old: Value = serde_json::from_slice(&std::fs::read(&db).unwrap()).unwrap();
    let duplicate = old["records"][0].clone();
    old["records"].as_array_mut().unwrap().push(duplicate);
    let bytes = serde_json::to_vec(&old).unwrap();
    std::fs::write(&db, &bytes).unwrap();
    assert!(dispatch(&home, json!({"op":"answer","id":"Q1","text":"是"})).is_err());
    assert_eq!(std::fs::read(&db).unwrap(), bytes);
}

#[cfg(any(windows, unix))]
#[test]
fn 链接到根目录外的文件不能被读取或改写() {
    // 场景：消息文件被替换为指向根目录外的链接时，拒绝装载和写入。
    let (_dir, home) = new_home();
    let outside = tempdir().unwrap();
    let source = outside.path().join("existing.json");
    std::fs::write(&source, b"{}").unwrap();
    let db = home.root.join("messages.json");
    #[cfg(windows)]
    {
        // 普通 Windows 用户也能建立目录联接，无需开发者模式。
        use std::os::windows::process::CommandExt;
        let result=std::process::Command::new("powershell.exe")
            .creation_flags(0x08000000)
            .args(["-NoProfile", "-NonInteractive", "-Command",
                "New-Item -ItemType Junction -Path $env:TEST_LINK -Target $env:TEST_TARGET -ErrorAction Stop"])
            .env("TEST_LINK",&db)
            .env("TEST_TARGET",outside.path())
            .output().unwrap();
        assert!(result.status.success(), "{result:?}");
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(&source, &db).unwrap();
    let result = dispatch(&home, json!({"op":"overview"})).unwrap_err();
    assert!(result.contains("链接"));
    assert_eq!(std::fs::read(&source).unwrap(), b"{}");
}
#[test]
fn 原生接问不接受普通留言且同一问题不能多别名排队() {
    // 场景：临时接问只能由一条专用绑定回答，不让直发堵住问题或关联两条问答（issue #022）。
    let (_dir, home) = new_home();
    let turn = format!("ccdt-{}", "a".repeat(64));
    let binding =
        json!({"op":"bind","alias":"审片","session":"session-x","turn":turn,"provider":"claude"});
    send(&home, binding.clone());
    assert!(
        dispatch(
            &home,
            json!({"op":"direct","alias":"审片","text":"一条普通留言"})
        )
        .is_err()
    );
    let mut other = binding;
    other["alias"] = json!("同题");
    assert!(dispatch(&home, other).is_err());
}

#[test]
fn 同一消息重试后拒绝前一次或未编号的迟到回执() {
    // 场景：第一次结果不明，重试后旧回执到达，只能由当前发送的编号结算（issue #023）。
    let (_dir, home) = new_home();
    bind(&home);
    send(&home, question());
    assert_eq!(send(&home, json!({"op":"claim"}))["attempt"], 1);
    send(&home, json!({"op":"settle","id":"Q1","delivery":"unknown"}));
    send(&home, json!({"op":"retry","id":"Q1"}));
    assert_eq!(send(&home, json!({"op":"claim"}))["attempt"], 2);
    assert!(
        dispatch(
            &home,
            json!({"op":"settle","id":"Q1","delivery":"sent","attempt":1,"ref":"old"})
        )
        .is_err()
    );
    assert!(dispatch(&home, json!({"op":"settle","id":"Q1","delivery":"failed"})).is_err());
    assert!(dispatch(&home, json!({"op":"resolve","ref":"old"})).is_err());
    send(
        &home,
        json!({"op":"settle","id":"Q1","delivery":"sent","attempt":2,"ref":"new"}),
    );
    assert_eq!(send(&home, json!({"op":"resolve","ref":"new"}))["id"], "Q1");
}

#[test]
fn 旧发送中记录保留兼容且下一次必须带编号() {
    // 场景：旧版已发出但尚未结算的记录迁移后，旧版回执可结算一次，手动重试按第二次发送计（issue #023）。
    let (_dir, home) = new_home();
    bind(&home);
    send(&home, question());
    send(&home, json!({"op":"claim"}));
    let path = home.root.join("messages.json");
    let mut old: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    old["records"][0].as_object_mut().unwrap().remove("attempt");
    std::fs::write(path, serde_json::to_vec(&old).unwrap()).unwrap();
    send(&home, json!({"op":"settle","id":"Q1","delivery":"failed"}));
    send(&home, json!({"op":"retry","id":"Q1"}));
    assert_eq!(send(&home, json!({"op":"claim"}))["attempt"], 2);
}

#[test]
fn 原生接问单事务落盘且结果待核对不再投递() {
    // 场景：原生问题创建失败不留绑定，排队答案结果不明时隔离，解绑使其失效（issue #024）。
    let (_dir, home) = new_home();
    let turn = format!("ccdt-{}", "a".repeat(64));
    let ask = json!({"op":"native_ask","alias":"审片","session":"c1","turn":turn,"text":"剪辑？"});
    let mut bad = ask.clone();
    bad["text"] = json!("");
    assert!(dispatch(&home, bad).is_err());
    assert_eq!(send(&home, json!({"op":"overview"}))["bindings"], json!([]));
    let mut wrong = ask.clone();
    wrong["turn"] = json!(format!("ccdt-{}", "A".repeat(64)));
    assert!(dispatch(&home, wrong).is_err());
    assert_eq!(send(&home, ask.clone())["id"], "Q1");
    assert_eq!(send(&home, ask.clone())["id"], "Q1");
    let mut elsewhere = ask.clone();
    elsewhere["session"] = json!("c2");
    assert!(dispatch(&home, elsewhere).is_err());
    let mut other = ask;
    other["op"] = json!("ask");
    other["key"] = json!("ordinary");
    assert!(dispatch(&home, other).is_err());
    let hold = json!({"op":"native_hold","alias":"审片","session":"c1","turn":turn,"id":"Q1"});
    assert!(dispatch(&home, hold.clone()).is_err());
    send(&home, json!({"op":"answer","id":"Q1","text":"可以"}));
    send(&home, hold.clone());
    send(&home, hold);
    let view = send(&home, json!({"op":"overview"}));
    assert_eq!(view["bindings"][0]["native_id"], "Q1");
    assert_eq!(view["messages"][0]["status"], "held");
    assert_eq!(
        send(
            &home,
            json!({"op":"poll","alias":"审片","session":"c1","turn":turn})
        ),
        json!({"message":null})
    );
    send(
        &home,
        json!({"op":"unbind","alias":"审片","session":"c1","turn":turn}),
    );
    assert_eq!(
        send(&home, json!({"op":"overview"}))["messages"][0]["status"],
        "stale"
    );
}

#[test]
fn 旧版两步接问不重复创建且普通问答不能转待核对() {
    // 场景：接问升级兼容旧版按 native-question 登记的题目，普通会话不允许转为 held（issue #024）。
    let (_dir, home) = new_home();
    let turn = format!("ccdt-{}", "b".repeat(64));
    send(
        &home,
        json!({"op":"bind","alias":"审片","session":"c1","turn":turn,"provider":"claude"}),
    );
    send(
        &home,
        json!({"op":"ask","alias":"审片","session":"c1","turn":turn,"text":"确认？","key":"native-question"}),
    );
    assert_eq!(
        send(
            &home,
            json!({"op":"native_ask","alias":"审片","session":"c1","turn":turn,"text":"确认？"})
        )["id"],
        "Q1"
    );
    assert!(
        dispatch(
            &home,
            json!({"op":"native_ask","alias":"审片","session":"c1","turn":turn,"text":"另一题？"})
        )
        .is_err()
    );
    bind(&home);
    send(&home, question());
    send(&home, json!({"op":"answer","id":"Q2","text":"好"}));
    assert!(
        dispatch(
            &home,
            json!({"op":"native_hold","alias":"输入法","session":"codex-a","turn":"run1","id":"Q2"})
        )
        .is_err()
    );
}

#[test]
fn 解绑后别名历史摘要和重绑毫秒可跨进程恢复() {
    // 场景：同一别名仅大小写改变，解绑后跨进程重绑仍可判断旧消息（issue #026）。
    let (_dir, home) = new_home();
    send(
        &home,
        json!({"op":"bind","alias":"ABC","session":"s1","turn":"t1","provider":"codex"}),
    );
    let view = send(&home, json!({"op":"overview"}));
    assert_eq!(view["bindings"][0]["rebound"], false);
    assert_eq!(
        view["bindings"][0]["bound_ms"].as_i64().unwrap() / 1000,
        view["bindings"][0]["bound_at"].as_i64().unwrap()
    );
    send(
        &home,
        json!({"op":"unbind","alias":"ABC","session":"s1","turn":"t1"}),
    );
    let view = send(&home, json!({"op":"overview"}));
    assert_eq!(
        view["retired_aliases"],
        json!(["ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"])
    );
    send(
        &home,
        json!({"op":"bind","alias":"abc","session":"s2","turn":"t2","provider":"claude"}),
    );
    assert_eq!(
        send(&home, json!({"op":"overview"}))["bindings"][0]["rebound"],
        true
    );
    let db = home.root.join("messages.json");
    let mut old: Value = serde_json::from_slice(&std::fs::read(&db).unwrap()).unwrap();
    old.as_object_mut().unwrap().remove("retired_aliases");
    old.as_object_mut().unwrap().remove("retired_unknown");
    old["bindings"][0]
        .as_object_mut()
        .unwrap()
        .remove("bound_ms");
    old["bindings"][0]
        .as_object_mut()
        .unwrap()
        .remove("rebound");
    std::fs::write(db, serde_json::to_vec(&old).unwrap()).unwrap();
    let legacy = send(&home, json!({"op":"overview"}));
    assert_eq!(legacy["retired_unknown"], true);
    assert_eq!(legacy["bindings"][0]["rebound"], true);
    assert_eq!(
        legacy["bindings"][0]["bound_ms"].as_i64().unwrap() % 1000,
        999
    );
}

#[test]
fn 接问已领取但解绑未完成时不能被新消息淘汰() {
    // 场景：原生交付已确认，解绑进程意外退出，队列写满后仍可按原编号恢复解绑（issue #024）。
    let (_dir, home) = new_home();
    let turn = format!("ccdt-{}", "c".repeat(64));
    send(
        &home,
        json!({"op":"native_ask","alias":"审片","session":"c1","turn":turn,"text":"确认？"}),
    );
    send(&home, json!({"op":"answer","id":"Q1","text":"同意"}));
    send(
        &home,
        json!({"op":"ack","alias":"审片","session":"c1","turn":turn,"id":"Q1"}),
    );
    bind(&home);
    let db = home.root.join("messages.json");
    let mut old: Value = serde_json::from_slice(&std::fs::read(&db).unwrap()).unwrap();
    let mut history = old["records"][0].clone();
    history["message"]["alias"] = json!("历史");
    history["target"] = json!("d".repeat(64));
    for i in 2..=512 {
        history["message"]["id"] = json!(format!("Q{i}"));
        old["records"].as_array_mut().unwrap().push(history.clone());
    }
    old["last_id"] = json!(512);
    std::fs::write(db, serde_json::to_vec(&old).unwrap()).unwrap();
    send(&home, question());
    let view = send(&home, json!({"op":"overview"}));
    assert_eq!(view["bindings"][0]["native_id"], "Q1");
    assert_eq!(view["messages"][511]["id"], "Q1");
    assert_eq!(view["messages"][511]["status"], "received");
}

fn script(source: &str, key: &str, text: &str) -> Value {
    json!({"op":"script_notify","source":source,"key":key,"text":text})
}

#[test]
fn 脚本通知与同名会话隔离且重启后可重试结算() {
    // 场景：无绑定脚本与同名会话发通知，脚本不占会话，失败重试后仍按原编号查询回执。
    let (_dir, home) = new_home();
    let request = script("输入法", "task-1", "生成完毕");
    assert_eq!(send(&home, request.clone()), json!({"id":"N1"}));
    let view = send(&home, json!({"op":"overview"}));
    assert_eq!(view["bindings"], json!([]));
    assert_eq!(view["messages"][0]["alias"], "脚本/输入法");
    assert_eq!(view["messages"][0]["kind"], "notify");
    bind(&home);
    assert_eq!(
        send(
            &home,
            json!({"op":"notify","alias":"输入法","session":"codex-a","turn":"run1","key":"task-1","text":"生成完毕"})
        )["id"],
        "N2"
    );
    assert!(dispatch(&home,json!({"op":"bind","provider":"codex","alias":"脚本/输入法","session":"codex-a","turn":"run1"})).is_err());
    assert!(
        dispatch(
            &home,
            json!({"op":"direct","alias":"脚本/输入法","text":"不能发送"})
        )
        .is_err()
    );
    assert!(
        dispatch(
            &home,
            json!({"op":"poll","alias":"脚本/输入法","session":"codex-a","turn":"run1"})
        )
        .is_err()
    );
    assert!(
        dispatch(
            &home,
            json!({"op":"ack","alias":"输入法","session":"codex-a","turn":"run1","id":"N1"})
        )
        .is_err()
    );
    assert!(dispatch(&home, json!({"op":"answer","id":"N1","text":"无效"})).is_err());
    assert_eq!(
        send(
            &home,
            json!({"op":"poll","alias":"输入法","session":"codex-a","turn":"run1"})
        ),
        json!({"message":null})
    );
    send(
        &home,
        json!({"op":"unbind","alias":"输入法","session":"codex-a","turn":"run1"}),
    );
    let first = send(&home, json!({"op":"claim"}));
    assert_eq!(first["message"]["id"], "N1");
    assert_eq!(first["attempt"], 1);
    send(
        &home,
        json!({"op":"settle","id":"N1","attempt":1,"delivery":"failed"}),
    );
    let home = Home::new(home.root);
    assert_eq!(send(&home, request.clone())["id"], "N1");
    assert_eq!(send(&home, json!({"op":"claim"})), json!({"message":null}));
    send(&home, json!({"op":"retry","id":"N1"}));
    let again = send(&home, json!({"op":"claim"}));
    assert_eq!(again["message"]["id"], "N1");
    assert_eq!(again["attempt"], 2);
    assert!(
        dispatch(
            &home,
            json!({"op":"settle","id":"N1","delivery":"failed","attempt":1})
        )
        .is_err()
    );
    send(
        &home,
        json!({"op":"settle","id":"N1","delivery":"sent","attempt":2}),
    );
    let view = send(&home, json!({"op":"overview"}));
    assert_eq!(view["messages"][1]["status"], "received");
    assert_eq!(view["messages"][1]["delivery"], "sent");
    assert_eq!(send(&home, request)["id"], "N1");
    assert_eq!(send(&home, json!({"op":"claim"})), json!({"message":null}));
}

#[test]
fn 多脚本并发写入同源同号只产生一条且正文冲突拒绝() {
    // 场景：各脚本同时发两条通知并重复写入，来源独立，同号同源不能修改正文。
    let (_dir, home) = new_home();
    let receipts = std::thread::scope(|s| {
        let handles: Vec<_> = (0..48)
            .map(|i| {
                let home = &home;
                s.spawn(move || {
                    dispatch(
                        home,
                        script(
                            &format!("任务{}", i % 8),
                            &format!("批次{}", i / 8 % 2),
                            "完成",
                        ),
                    )
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|h| {
                h.join().unwrap().unwrap()["id"]
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
            .collect::<std::collections::BTreeSet<_>>()
    });
    assert_eq!(receipts.len(), 16);
    assert!(dispatch(&home, script("任务0", "批次0", "失败")).is_err());
    let view = send(&home, json!({"op":"overview"}));
    assert_eq!(view["messages"].as_array().unwrap().len(), 16);
    assert_eq!(view["bindings"], json!([]));
    for _ in 0..16 {
        let msg = send(&home, json!({"op":"claim"}));
        assert_eq!(msg["message"]["text"], "完成");
    }
    assert_eq!(send(&home, json!({"op":"claim"})), json!({"message":null}));
}

#[test]
fn 脚本通知校验来源和负载且不能变成待领取消息() {
    // 场景：拒绝非法名称、空正文及超长内容，存档损坏的脚本记录不得作为待领取消息发送。
    let (_dir, home) = new_home();
    for name in ["", "伪装/会话", "换\n行", "@代发", "x\\y", "x y"] {
        assert!(dispatch(&home, script(name, "1", "完成")).is_err());
    }
    assert!(dispatch(&home, script("工具", "", "完成")).is_err());
    assert!(dispatch(&home, script("工具", "1", " ")).is_err());
    assert!(dispatch(&home, script("工具", "1", &"长".repeat(2001))).is_err());
    assert_eq!(send(&home, script("工具", "1", "完成"))["id"], "N1");
    let db = home.root.join("messages.json");
    let mut old: Value = serde_json::from_slice(&std::fs::read(&db).unwrap()).unwrap();
    old["records"][0]["message"]["status"] = json!("queued");
    std::fs::write(db, serde_json::to_vec(&old).unwrap()).unwrap();
    assert!(dispatch(&home, json!({"op":"overview"})).is_err());
}

#[test]
fn 会话绑定满额时脚本仍可通知但消息满额不覆盖未决记录() {
    // 场景：已有 64 个绑定仍可提交脚本通知，512 条消息均待发送时须拒绝继续写入。
    let (_dir, home) = new_home();
    for n in 0..64 {
        send(
            &home,
            json!({"op":"bind","provider":"codex","alias":format!("会话{n}"),"session":format!("s{n}"),"turn":"t1"}),
        );
    }
    assert_eq!(send(&home, script("工具", "1", "完成"))["id"], "N1");
    let db = home.root.join("messages.json");
    let mut old: Value = serde_json::from_slice(&std::fs::read(&db).unwrap()).unwrap();
    let mut copy = old["records"][0].clone();
    for i in 2..=512 {
        copy["message"]["id"] = json!(format!("N{i}"));
        old["records"].as_array_mut().unwrap().push(copy.clone());
    }
    old["last_id"] = json!(512);
    std::fs::write(&db, serde_json::to_vec(&old).unwrap()).unwrap();
    assert!(dispatch(&home, script("工具", "extra", "新任务")).is_err());
    assert_eq!(send(&home, script("工具", "1", "完成"))["id"], "N1");
    let view = send(&home, json!({"op":"overview"}));
    assert_eq!(view["bindings"].as_array().unwrap().len(), 64);
    assert_eq!(view["messages"].as_array().unwrap().len(), 512);
    assert_eq!(view["messages"][511]["id"], "N1");
}

#[test]
fn 并发进度只留最大序号且桥不能领取() {
    // 场景：并发上报同一运行，保留最新一条，桥的视图与发件箱不含进度。
    use super::{Stage, overview, report};
    let (_dir, home) = new_home();
    std::thread::scope(|scope| {
        for seq in 1..=8 {
            let home = &home;
            scope.spawn(move || {
                report(home, "课堂", "试讲", seq, Stage::Running, "本机内容").unwrap();
            });
        }
    });
    let data = overview(&home).unwrap();
    assert_eq!(data["progress"].as_array().unwrap().len(), 1);
    assert_eq!(data["progress"][0]["seq"], 8);
    assert!(
        !send(&home, json!({"op":"overview"}))
            .to_string()
            .contains("本机内容")
    );
    assert_eq!(send(&home, json!({"op":"claim"})), json!({"message":null}));
}

#[test]
fn 脚本列表保留百条且旧编号能单查() {
    // 场景：超过百次运行，旧记录仍可单查，项目筛选先于截断。
    use super::{Stage, progress, report};
    let (_dir, home) = new_home();
    let first = report(&home, "旧课", "第一课", 0, Stage::Done, "已归档").unwrap();
    for seq in 1..=100 {
        report(&home, "新课", &seq.to_string(), 1, Stage::Running, "录制中").unwrap();
    }
    assert_eq!(progress(&home, None, None).unwrap().len(), 100);
    let found = progress(&home, None, Some(first["id"].as_str().unwrap())).unwrap();
    assert_eq!(found[0].text, "已归档");
    assert_eq!(progress(&home, Some("旧课"), None).unwrap().len(), 1);
}

#[test]
fn 脚本进度拒绝异常字段和损坏旧库() {
    // 场景：字段不合法或原库损坏时，上报失败且不建立替代数据文件。
    use super::{Stage, report};
    let (dir, home) = new_home();
    for (project, job, seq, text) in [
        ("", "1", 0, "完成"),
        ("测试", "a\nb", 0, "完成"),
        ("测试", "1", -1, "完成"),
        ("测试", "1", 1, " "),
    ] {
        assert!(report(&home, project, job, seq, Stage::Done, text).is_err());
    }
    std::fs::create_dir(dir.path().join("desk")).unwrap();
    std::fs::write(dir.path().join("desk/tasks.json"), "{").unwrap();
    assert!(report(&home, "课程", "测试", 1, Stage::Done, "已完成").is_err());
    assert!(!dir.path().join("script-progress.json").exists());
}
