use serde_json::{Value, json};
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn 脚本命令从标准输入读取中文且兼容旧程序和旧根目录() {
    // 场景：旧环境使用 AINEO_HOME 写入，升级入口按相同 key 重试，内容一致且不要求会话。
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("兼容 根目录");
    let notify = |legacy: bool, body: &str| {
        let exe = if legacy {
            env!("CARGO_BIN_EXE_aineo")
        } else {
            env!("CARGO_BIN_EXE_neoflow")
        };
        let mut cmd = Command::new(exe);
        cmd.env_remove("NEOFLOW_HOME")
            .env_remove("AINEO_HOME")
            .env_remove("CODEX_THREAD_ID")
            .env_remove("CLAUDE_CODE_SESSION_ID");
        cmd.env(if legacy { "AINEO_HOME" } else { "NEOFLOW_HOME" }, &root);
        let mut child = cmd
            .args(["message", "notify", "--source", "生成器", "--key", "日报-1"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(body.as_bytes())
            .unwrap();
        child.wait_with_output().unwrap()
    };
    for legacy in [true, false] {
        let out = notify(legacy, "\u{feff}结果\r\n完成\r\n");
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&out.stdout).unwrap(),
            json!({"id":"N1"})
        );
    }
    let bad = notify(false, "冲突正文");
    assert!(!bad.status.success());
    assert!(!String::from_utf8_lossy(&bad.stderr).contains("冲突正文"));
    let out = Command::new(env!("CARGO_BIN_EXE_neoflow"))
        .env("NEOFLOW_HOME", &root)
        .args(["message", "overview"])
        .output()
        .unwrap();
    assert!(out.status.success());
    let result: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(result["bindings"], json!([]));
    assert_eq!(result["messages"].as_array().unwrap().len(), 1);
    assert_eq!(result["messages"][0]["text"], "结果\r\n完成");
    assert_eq!(result["messages"][0]["alias"], "脚本/生成器");
}
