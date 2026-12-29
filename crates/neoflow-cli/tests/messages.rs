use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdout, Command, Stdio};
fn command(dir: &Path) -> Command {
    let mut c = Command::new(env!("CARGO_BIN_EXE_neoflow"));
    c.env("NEOFLOW_HOME", dir)
        .arg("message")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    c
}
fn rpc(dir: &Path, request: Value) -> Value {
    let mut child = command(dir).arg("rpc").spawn().unwrap();
    writeln!(child.stdin.take().unwrap(), "{request}").unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success(), "message rpc 未成功");
    serde_json::from_slice(&out.stdout).unwrap()
}
struct Client(Child, BufReader<ChildStdout>);
impl Drop for Client {
    fn drop(&mut self) {
        drop(self.0.stdin.take());
        self.0.wait().unwrap();
    }
}
impl Client {
    fn connect(dir: &Path, alias: &str, sid: &str) -> Self {
        let mut child = command(dir)
            .args(["mcp", "--alias", alias, "--session", sid, "--turn", "r1"])
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let mut this = Self(child, BufReader::new(stdout));
        let info=this.req("initialize",json!({"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}));
        assert_eq!(info["result"]["serverInfo"]["name"], "neoflow-messages");
        this.send(json!({"jsonrpc":"2.0","method":"notifications/initialized"}));
        let tools = this.req("tools/list", json!({}));
        assert_eq!(tools["result"]["tools"].as_array().unwrap().len(), 4);
        this
    }
    fn send(&mut self, d: Value) {
        writeln!(self.0.stdin.as_mut().unwrap(), "{d}").unwrap();
    }
    fn req(&mut self, method: &str, params: Value) -> Value {
        self.send(json!({"jsonrpc":"2.0","method":method,"id":1,"params":params}));
        let mut buf = String::new();
        self.1.read_line(&mut buf).unwrap();
        serde_json::from_str(&buf).unwrap()
    }
    fn call(&mut self, name: &str, args: Value) -> Value {
        self.req("tools/call", json!({"name":name,"arguments":args}))
    }
    fn ok(&mut self, name: &str, args: Value) -> Value {
        let response = self.call(name, args);
        assert_ne!(response["result"]["isError"], true, "{response}");
        serde_json::from_str(response["result"]["content"][0]["text"].as_str().unwrap()).unwrap()
    }
}
#[test]
fn 两个真实工具进程交叉发问且领取隔离() {
    // 场景：主持绑定两个不同会话，倒序答复并主动追加，领取前断开、重连后精确确认。
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    for (alias, provider, session) in [
        ("输入法", "codex", "test-code"),
        ("桌面", "claude", "test-cc"),
    ] {
        rpc(
            dir,
            json!({"op":"bind","alias":alias,"provider":provider,"session":session,"turn":"r1"}),
        );
    }
    let mut a = Client::connect(dir, "输入法", "test-code");
    let mut b = Client::connect(dir, "桌面", "test-cc");
    let qa = a.ok("ask_owner", json!({"text":"先做什么","key":"k1"}));
    let qb = b.ok("ask_owner", json!({"text":"推送吗","key":"k1"}));
    assert_ne!(qa["id"], qb["id"]);
    for (q, text) in [(&qb, "只汇总"), (&qa, "离线语音")] {
        rpc(dir, json!({"op":"answer","id":q["id"],"text":text}));
    }
    let attack = a.call("poll_answer", json!({"alias":"桌面","session":"test-cc"}));
    assert!(
        attack["error"].is_object() || attack["result"]["isError"] == true,
        "{attack}"
    );
    assert_eq!(
        a.ok("poll_answer", json!({}))["message"]["answer"],
        "离线语音"
    );
    assert_eq!(
        b.ok("poll_answer", json!({}))["message"]["answer"],
        "只汇总"
    );
    drop(a);
    let mut a = Client::connect(dir, "输入法", "test-code");
    assert_eq!(a.ok("poll_answer", json!({}))["message"]["id"], qa["id"]);
    a.ok("ack_message", json!({"id":qa["id"]}));
    assert!(a.ok("poll_answer", json!({}))["message"].is_null());
    rpc(
        dir,
        json!({"op":"direct","alias":"输入法","text":"手柄确认"}),
    );
    assert_eq!(
        a.ok("poll_answer", json!({}))["message"]["text"],
        "手柄确认"
    );
    assert!(b.ok("notify_owner", json!({"text":"已完成","key":"done"}))["id"].is_string());
    rpc(
        dir,
        json!({"op":"unbind","alias":"桌面","session":"test-cc","turn":"r1"}),
    );
    let late = b.call("notify_owner", json!({"text":"迟到","key":"stale"}));
    assert!(late["error"].is_object() || late["result"]["isError"] == true);
}
#[test]
fn 错误绑定不能连接工具() {
    // 场景：未在消息中心登记的会话不得自行注册并发送。
    let tmp = tempfile::tempdir().unwrap();
    let status = command(tmp.path())
        .args([
            "mcp",
            "--alias",
            "桌面",
            "--session",
            "unknown",
            "--turn",
            "r2",
        ])
        .stdin(Stdio::null())
        .status()
        .unwrap();
    assert!(!status.success());
}
