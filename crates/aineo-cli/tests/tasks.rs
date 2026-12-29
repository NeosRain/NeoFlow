use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    process::{Command, Output},
};

fn cli(home: &Path, args: &[&str]) -> Output {
    let bin = if args[0] == "task" {
        env!("CARGO_BIN_EXE_aineo")
    } else {
        env!("CARGO_BIN_EXE_neoflow")
    };
    Command::new(bin)
        .env("NEOFLOW_HOME", home)
        .env("AINEO_HOME", home)
        .args(args)
        .output()
        .unwrap()
}

fn run(home: &Path, args: &[&str]) -> Value {
    let out = cli(home, args);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    serde_json::from_slice(&out.stdout).unwrap()
}

fn report(home: &Path, cmd: &str, project: &str, seq: &str, status: &str, text: &str) -> Value {
    run(
        home,
        &[
            cmd,
            "report",
            "--project",
            project,
            "--job",
            "课件-1",
            "--seq",
            seq,
            status,
            text,
        ],
    )
}

#[test]
fn 新旧上报共用编号且进度不外发() {
    // 场景：新旧脚本交替上报，重复、乱序和终态后事件不覆盖记录，也不新增 QQ 消息。
    let d = tempfile::tempdir().unwrap();
    let h = d.path();
    let id = report(h, "task", "课程", "2", "running", "排版")["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        report(h, "message", "课程", "2", "failed", "重复")["id"],
        id
    );
    report(h, "message", "课程", "1", "done", "迟到");
    let row = run(h, &["message", "progress", "--id", &id]);
    assert_eq!(row["status"], "running");
    assert_eq!(row["text"], "排版");
    assert_eq!(report(h, "message", "课程", "3", "done", "完成")["id"], id);
    report(h, "task", "课程", "4", "running", "重开");
    report(h, "message", "数学", "1", "failed", "失败");
    let rows = run(h, &["message", "progress", "--project", "课程"]);
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["text"], "完成");
    assert_eq!(rows[0]["status"], "done");
    assert_eq!(rows[0]["seq"], 3);
    let overview = run(h, &["message", "overview"]);
    assert_eq!(overview["progress"].as_array().unwrap().len(), 2);
    assert_eq!(overview["messages"], json!([]));
    assert!(!h.join("desk").exists());
}

#[test]
fn 旧脚本保留编号且原库不变() {
    // 场景：原库混有模型任务、结束和未结束脚本，首次上报只迁移脚本且不改变终态。
    let d = tempfile::tempdir().unwrap();
    let h = d.path();
    fs::create_dir(h.join("desk")).unwrap();
    let db = h.join("desk/tasks.json");
    let old=json!({"limit":20,"usage":{},"tasks":[
        {"id":"0000000000000001","target":"9b","result":"私人答复"},
        {"id":"0000000000000002","target":"script","project":"课程","prompt":"课件-1","status":"reported","updated":"2026-01-01T10:02:00+08:00","result":"生成中","seq":3},
        {"id":"0000000000000003","target":"script","project":"数学","prompt":"课件-1","status":"cancelled","updated":"2026-01-01T10:01:00+08:00","result":"已停止","seq":5}
    ]}).to_string();
    fs::write(&db, &old).unwrap();
    let view = run(h, &["message", "overview"]);
    assert_eq!(view["progress"][0]["status"], "running");
    assert_eq!(view["progress"][0]["job"], "课件-1");
    assert!(!view.to_string().contains("私人答复"));
    assert_eq!(
        report(h, "task", "课程", "4", "done", "已完成")["id"],
        "0000000000000002"
    );
    report(h, "message", "数学", "6", "done", "覆盖");
    let rows = run(h, &["message", "progress"]);
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[0]["text"], "已完成");
    assert_eq!(rows[1]["status"], "cancelled");
    assert_eq!(rows[1]["id"], "0000000000000003");
    assert_eq!(fs::read_to_string(db).unwrap(), old);
    assert!(
        !fs::read_to_string(h.join("script-progress.json"))
            .unwrap()
            .contains("私人答复")
    );
}

#[test]
fn 进度损坏不影响消息() {
    // 场景：进度库损坏，消息仍可读，上报明确失败且不覆盖文件。
    let d = tempfile::tempdir().unwrap();
    let db = d.path().join("script-progress.json");
    fs::write(&db, "{").unwrap();
    let view = run(d.path(), &["message", "overview"]);
    assert!(view["progress_error"].as_str().unwrap().contains("进度"));
    assert_eq!(view["messages"], json!([]));
    assert!(
        !cli(
            d.path(),
            &[
                "message",
                "report",
                "--project",
                "课程",
                "--job",
                "1",
                "--seq",
                "1",
                "done",
                "结束"
            ]
        )
        .status
        .success()
    );
    assert_eq!(fs::read_to_string(db).unwrap(), "{");
}

#[test]
fn 任务中心命令退役() {
    // 场景：帮助只展示消息中心，旧任务提交、配置、模型和导入等入口已移除。
    let d = tempfile::tempdir().unwrap();
    let help = cli(d.path(), &["--help"]);
    assert!(help.status.success());
    let help = String::from_utf8(help.stdout).unwrap();
    assert!(help.contains("message"));
    assert!(!help.contains("任务中心"));
    assert!(!help.contains("  task "));
    for op in [
        "submit",
        "snapshot",
        "get",
        "receipt",
        "cancel",
        "retry",
        "quota",
        "model",
        "import-cc",
    ] {
        assert!(
            !cli(d.path(), &["task", op, "--help"]).status.success(),
            "{op}"
        );
    }
}

#[test]
fn 按键继续读取脚本进度() {
    // 场景：按键旧命令能读到新上报的脚本，仍能停止播报，不需要旧任务服务。
    let d = tempfile::tempdir().unwrap();
    report(d.path(), "message", "课程", "1", "running", "生成中");
    let rows = run(d.path(), &["task", "list"]);
    assert_eq!(rows[0]["status"], "reported");
    assert_eq!(rows[0]["prompt"], "课件-1");
    assert_eq!(rows[0]["result"], "生成中");
    assert_eq!(
        run(d.path(), &["task", "stop-voice"])["message"],
        "已停止朗读"
    );
}
