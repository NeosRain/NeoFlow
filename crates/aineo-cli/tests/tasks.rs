use serde_json::Value;
use std::process::Command;

fn task(home: &std::path::Path, args: &[&str]) -> Value {
    let out = Command::new(env!("CARGO_BIN_EXE_aineo"))
        .env("AINEO_HOME", home)
        .env("NEOFLOW_HOME", home)
        .arg("task")
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    serde_json::from_slice(&out.stdout).unwrap()
}

#[test]
fn 跨进程脚本只登记一次并可取回回执() {
    // 场景：同一外部任务重复提交终态，不推理也不丢记录。
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path();
    let args = [
        "report",
        "--project",
        "课程",
        "--job",
        "课件-1",
        "--seq",
        "7",
        "done",
        "两版都完成了",
    ];
    let a = task(home, &args);
    assert_eq!(a["id"], task(home, &args)["id"]);
    let row = task(home, &["get", a["id"].as_str().unwrap()]);
    assert_eq!(row["status"], "done");
    assert_eq!(row["result"], "两版都完成了");
    assert_eq!(task(home, &["snapshot"])["quota"]["used"], 0);
    assert_eq!(
        task(home, &["list", "--project", "课程"])
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn 演练不依赖模型且未登记时不能启动() {
    // 场景：全新目录只做离线演练，状态可查询，没有隐式启动本机模型。
    let d = tempfile::tempdir().unwrap();
    let id = task(d.path(), &["submit", "--target", "demo", "整理课堂笔记"])["id"].clone();
    assert_eq!(
        task(d.path(), &["get", id.as_str().unwrap()])["status"],
        "done"
    );
    assert_eq!(task(d.path(), &["snapshot"])["engine"]["installed"], false);
    let out = Command::new(env!("CARGO_BIN_EXE_aineo"))
        .env("AINEO_HOME", d.path())
        .env("NEOFLOW_HOME", d.path())
        .args(["task", "model", "start"])
        .output()
        .unwrap();
    assert!(!out.status.success());
}
