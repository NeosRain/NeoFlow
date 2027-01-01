use serde_json::{Value, json};
use std::process::Command;

#[test]
fn 多次命令调用共享看板和排队结果() {
    // 场景：在临时根目录登记设备、建项目并借还，多次启动命令读到相同记录。
    let tmp = tempfile::tempdir().unwrap();
    let cli = |args: &[&str]| -> Value {
        let out = Command::new(env!("CARGO_BIN_EXE_neoflow"))
            .env("NEOFLOW_HOME", tmp.path())
            .arg("project")
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success(), "{out:?}");
        serde_json::from_slice(&out.stdout).unwrap()
    };
    cli(&[
        "edit",
        &json!({"action":"resource","kind":"device","name":"手机","target":"emulator-5554"})
            .to_string(),
    ]);
    cli(&[
        "edit",
        &json!({"action":"create","name":"日程","goal":"提醒","steps":["验收"],"resources":["r1"]})
            .to_string(),
    ]);
    let lease = cli(&["borrow", "p2", "r1", "session-1"]);
    assert_eq!(lease["position"], 0);
    assert_eq!(cli(&["list"])["queue"][0]["owner"], "session-1");
    cli(&["release", lease["ticket"].as_str().unwrap(), "session-1"]);
    assert_eq!(cli(&["list"])["queue"], json!([]));
}
