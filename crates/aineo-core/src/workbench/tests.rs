use super::*;
use serde_json::json;
use std::fs;

fn setup() -> (tempfile::TempDir, Home) {
    let dir = tempfile::tempdir().unwrap();
    let home = Home::new(dir.path());
    (dir, home)
}

fn task(home: &Home, id: &Value) -> Value {
    execute(home, json!({"op":"get", "id":id})).unwrap()
}

#[test]
fn 演练幂等持久化回执并校验请求编号() {
    // 场景：CLI 反复提交同一演练，界面读取持久化回执，复用编号改任务应报错。
    let (dir, home) = setup();
    let body = json!({"op":"submit","target":"demo","prompt":"故事结尾","key":"故事"});
    let id = execute_cli(&home, body.clone()).unwrap()["id"].clone();
    let reopened = Home::new(dir.path());
    assert_eq!(execute(&reopened, body).unwrap()["id"], id);
    let row = task(&reopened, &id);
    assert_eq!(row["status"], "done");
    assert_eq!(row["project"], "通用");
    assert_eq!(
        row["result"],
        "离线演练已完成，未调用模型。收到 4 个字符。\n故事结尾"
    );
    assert_eq!(row["attempt"], 1);
    assert!(row.get("dedup").is_none());
    let md = execute(&home, json!({"op":"receipt","id":id})).unwrap();
    assert_eq!(
        md["text"],
        fs::read_to_string(row["path"].as_str().unwrap()).unwrap()
    );
    assert!(md["text"].as_str().unwrap().contains("    故事结尾"));
    assert!(
        execute(
            &home,
            json!({"op":"submit","target":"demo","prompt":"换题","key":"故事"})
        )
        .is_err()
    );
    assert!(execute(&home, json!({"op":"cancel","id":id})).is_err());
    assert!(execute(&home, json!({"op":"retry","id":id})).is_err());
    let snap = execute(&home, json!({"op":"snapshot"})).unwrap();
    assert_eq!(snap["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(snap["quota"]["limit"], 20);
    assert_eq!(snap["quota"]["used"], 0);
    assert_eq!(snap["models"][0]["port"], 18771);
    assert_eq!(snap["models"][1]["port"], 18766);
}

#[test]
fn 脚本进度只读且迟到事件和终态后事件被忽略() {
    // 场景：同一项目同一次运行的事件乱序重送，按序号更新，终态后不可更改。
    let (_dir, home) = setup();
    let emit = |project: &str, seq: u64, status: &str, message: &str| {
        execute(&home,json!({"op":"report","project":project,"job":"CI-1","seq":seq,"status":status,"message":message})).unwrap()["id"].clone()
    };
    let id = emit("构建", 2, "running", "编译");
    assert_eq!(emit("构建", 1, "running", "迟到"), id);
    assert_eq!(emit("构建", 2, "running", "重复"), id);
    let row = task(&home, &id);
    assert_eq!(row["status"], "reported");
    assert_eq!(row["result"], "编译");
    assert!(!busy(&home, None).unwrap());
    assert_eq!(emit("构建", 4, "done", "成功"), id);
    emit("构建", 5, "failed", "覆盖");
    assert_eq!(task(&home, &id)["result"], "成功");
    let failed = emit("校验", 1, "failed", "失败");
    assert_ne!(failed, id);
    assert!(execute(&home, json!({"op":"retry","id":failed})).is_err());
    assert!(execute(&home, json!({"op":"cancel","id":failed})).is_err());
}

const DOC: &str = "# 标题\n\n- 项目：`X`\n- 导出时间：今天\n\n## 你 · 今天\n问题\n## Claude Code\n旧答复\n## 你 · 昨天\n另一问\n## Claude Code\n<details>\n隐藏\n<details>\n## Claude Code\n</details>\n</details>\n最终答复\n";

#[test]
fn 手动交接只导入最后一轮可见答复() {
    // 场景：撤回、回填、重复回填和独立留档时，拒绝未完成的答复和覆写。
    let (_dir, home) = setup();
    let id = execute(
        &home,
        json!({"op":"submit","target":"cc","prompt":"修改标题","project":"文章"}),
    )
    .unwrap()["id"]
        .clone();
    let note = task(&home, &id);
    assert_eq!(note["status"], "handoff");
    assert!(
        fs::read_to_string(note["path"].as_str().unwrap())
            .unwrap()
            .contains("修改标题")
    );
    let import = |id: &Value, doc: &str| execute(&home, json!({"op":"import","id":id,"text":doc}));
    for bad in [
        "## Claude Code\nbad",
        &DOC.replace("</details>", ""),
        &format!("{DOC}## 你 · 今天\n另一个问题"),
    ] {
        assert!(import(&id, bad).is_err());
    }
    assert_eq!(import(&id, &DOC.replace('\n', "\r\n")).unwrap()["id"], id);
    assert_eq!(import(&id, DOC).unwrap()["id"], id);
    assert!(import(&id, &DOC.replace("最终答复", "覆盖")).is_err());
    let result = task(&home, &id);
    assert_eq!(result["result"], "最终答复");
    assert_eq!(result["status"], "done");
    assert_eq!(result["project"], "文章");
    assert!(!result.to_string().contains("隐藏"));
    let archived = import(&Value::Null, DOC).unwrap()["id"].clone();
    assert_ne!(archived, id);
    assert_eq!(import(&Value::Null, DOC).unwrap()["id"], archived);
    let cancelled = execute(&home, json!({"op":"cc","prompt":"准备撤回"})).unwrap()["id"].clone();
    execute(&home, json!({"op":"cancel","id":cancelled})).unwrap();
    assert!(import(&cancelled, DOC).is_err());
    let saved = execute(&home, json!({"op":"receipt","id":cancelled})).unwrap();
    assert!(saved["name"].as_str().unwrap().ends_with(".handoff.md"));
}

#[test]
fn 拒绝不合法的输入且不覆盖损坏的历史() {
    // 场景：任意 URL、非法额度、恶意 ID、损坏的持久化记录都不能写入或触发推理。
    let (dir, home) = setup();
    for body in [
        json!({"op":"quota","limit":true}),
        json!({"op":"quota","limit":-1}),
        json!({"op":"quota","limit":1001}),
        json!({"op":"get","id":"../"}),
        json!({"op":"submit","target":"https://example.org","prompt":"x"}),
        json!({"op":"submit","target":"demo","project":"A\nB","prompt":"x"}),
        json!({"op":"submit","target":"demo","prompt":"文".repeat(2001)}),
        json!({"op":"report","project":"A","job":"B","status":"running","seq":-1,"message":"x"}),
    ] {
        assert!(execute(&home, body).is_err());
    }
    execute(&home, json!({"op":"quota","limit":0})).unwrap();
    assert!(execute(&home, json!({"op":"submit","target":"9b","prompt":"x"})).is_err());
    execute_cli(&home, json!({"op":"demo","prompt":"仍可演练"})).unwrap();
    let path = dir.path().join("desk/tasks.json");
    fs::write(&path, "损坏").unwrap();
    assert!(execute(&home, json!({"op":"quota","limit":10})).is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), "损坏");
}

#[test]
fn 重启发现旧任务中断只标失败且保留幂等键() {
    // 场景：旧库迁入时存在未完成任务和外部路径，查询或重发只恢复失败状态，绝不重放和越界读取。
    let (dir, home) = setup();
    fs::create_dir(dir.path().join("desk")).unwrap();
    let mut row = json!({"project":"通用","target":"9b","prompt":"旧记录","status":"running","id":"1234567890abcdef",
        "dedup":"7dd93151683cb97dffe6f390238dda2ce0de73f148eaa53fde42d249757cef4c",
        "attempt":1,"step":"检查本地服务","result":"","error":"","updated":"2025-01-01T10:00:00+08:00","path":""});
    let first = row.clone();
    row["id"] = json!("fedcba0987654321");
    row["dedup"] = json!("test2");
    row["status"] = json!("queued");
    let second = row.clone();
    row["id"] = json!("2222222222222222");
    row["dedup"] = json!("test3");
    row["status"] = json!("done");
    row["path"] = json!(dir.path().join("desk/tasks.json"));
    fs::write(
        dir.path().join("desk/tasks.json"),
        json!({"tasks":[first,second,row],"limit":2,"usage":{}}).to_string(),
    )
    .unwrap();
    let duplicate = execute(
        &home,
        json!({"op":"submit","target":"9b","prompt":"旧记录"}),
    )
    .unwrap();
    assert_eq!(duplicate["id"], "1234567890abcdef");
    for id in ["1234567890abcdef", "fedcba0987654321"] {
        let failed = task(&home, &json!(id));
        assert_eq!(failed["status"], "failed");
        assert!(failed["error"].as_str().unwrap().contains("中断"));
    }
    assert!(!busy(&home, None).unwrap());
    assert!(execute(&home, json!({"op":"receipt","id":"2222222222222222"})).is_err());
}

use std::{
    cell::Cell,
    thread,
    time::{Duration, Instant},
};
use tiny_http::{Request, Response, Server};

thread_local! {
    pub(super) static PORT: Cell<u16> = const { Cell::new(0) };
}

fn model_server() -> Server {
    let server = Server::http("127.0.0.1:0").unwrap();
    PORT.set(server.server_addr().to_ip().unwrap().port());
    server
}

fn request(server: &Server) -> Request {
    server
        .recv_timeout(Duration::from_secs(4))
        .unwrap()
        .expect("本机模拟服务没有收到请求")
}

fn infer(server: &Server, alias: &str) -> Request {
    let probe = request(server);
    assert_eq!(probe.url(), "/v1/models");
    probe
        .respond(Response::from_string(
            json!({"data":[{"id":alias}]}).to_string(),
        ))
        .unwrap();
    let mut post = request(server);
    assert_eq!(post.url(), "/v1/chat/completions");
    let data: Value = serde_json::from_reader(post.as_reader()).unwrap();
    assert_eq!(data["model"], alias);
    assert_eq!(data["messages"][0]["content"], "测试");
    assert_eq!(data["stream"], false);
    post
}

fn answer(req: Request) {
    req.respond(Response::from_string(
        r#"{"choices":[{"message":{"content":"收到"}}]}"#,
    ))
    .unwrap();
}

fn wait_status(home: &Home, id: &Value, status: &str) -> Value {
    let until = Instant::now() + Duration::from_secs(5);
    loop {
        let row = task(home, id);
        if row["status"] == status {
            return row;
        }
        assert!(Instant::now() < until, "{row}");
        thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn 断线计入真实用量且手动重试受当日额度约束() {
    // 场景：本地模型接收请求后断线，扣一次额度，上调上限才能重试，成功后禁止重试。
    let (_dir, home) = setup();
    let server = model_server();
    execute(&home, json!({"op":"quota","limit":1})).unwrap();
    let id =
        execute(&home, json!({"op":"submit","target":"9b","prompt":"测试"})).unwrap()["id"].clone();
    drop(infer(&server, "qwen-local").into_writer());
    let failed = wait_status(&home, &id, "failed");
    assert_ne!(failed["error"], "");
    assert_eq!(failed["result"], "");
    assert!(execute(&home, json!({"op":"retry","id":id})).is_err());
    execute(&home, json!({"op":"quota","limit":2})).unwrap();
    execute(&home, json!({"op":"retry","id":id})).unwrap();
    answer(infer(&server, "qwen-local"));
    let row = wait_status(&home, &id, "done");
    assert_eq!(row["attempt"], 2);
    assert_eq!(row["result"], "收到");
    assert!(execute(&home, json!({"op":"retry","id":id})).is_err());
    PORT.set(0);
    let snapshot = execute(&home, json!({"op":"snapshot"})).unwrap();
    assert_eq!(snapshot["quota"]["used"], 2);
}

#[test]
fn 并发投递只计一次且取消后迟到响应不覆盖() {
    // 场景：重复投递和追加任务时队列由同一进程管理，取消排队和运行中的任务后不写入迟到回执。
    let (_dir, home) = setup();
    let server = model_server();
    let port = PORT.get();
    let ids: Vec<_> = thread::scope(|s| {
        let jobs: Vec<_> = (0..8)
            .map(|_| {
                s.spawn(|| {
                    PORT.set(port);
                    execute(
                        &home,
                        json!({"op":"submit","target":"qwen4","prompt":"测试","key":"一次"}),
                    )
                    .unwrap()["id"]
                        .clone()
                })
            })
            .collect();
        jobs.into_iter().map(|j| j.join().unwrap()).collect()
    });
    let id = &ids[0];
    assert!(ids.iter().all(|tid| tid == id));
    let ongoing = infer(&server, "qwen4-abliterated");
    assert!(busy(&home, Some("qwen4")).unwrap());
    assert!(!busy(&home, Some("9b")).unwrap());
    let second = execute(
        &home,
        json!({"op":"submit","target":"9b","prompt":"第二个"}),
    )
    .unwrap()["id"]
        .clone();
    assert_eq!(task(&home, &second)["status"], "queued");
    for tid in [&second, id] {
        execute(&home, json!({"op":"cancel","id":tid})).unwrap();
    }
    let demo = execute(&home, json!({"op":"demo","prompt":"验证队列"})).unwrap()["id"].clone();
    answer(ongoing);
    wait_status(&home, &demo, "done");
    for tid in [&second, id] {
        let row = task(&home, tid);
        assert_eq!(row["status"], "cancelled");
        assert_eq!(row["result"], "");
    }
    PORT.set(0);
    let snapshot = execute(&home, json!({"op":"snapshot"})).unwrap();
    assert_eq!(snapshot["quota"]["used"], 1);
}

#[test]
fn 模型名称不符或重定向不发送提示也不扣费() {
    // 场景：模型服务返回其他别名或 HTTP 重定向，直接标记失败，不发往其他地址。
    let (_dir, home) = setup();
    let server = model_server();
    let id =
        execute(&home, json!({"op":"submit","target":"9b","prompt":"测试"})).unwrap()["id"].clone();
    request(&server)
        .respond(Response::from_string(r#"{"data":[{"id":"other"}]}"#))
        .unwrap();
    wait_status(&home, &id, "failed");
    execute(&home, json!({"op":"retry","id":id})).unwrap();
    request(&server)
        .respond(
            Response::empty(302)
                .with_header(tiny_http::Header::from_bytes("Location", "/other").unwrap()),
        )
        .unwrap();
    wait_status(&home, &id, "failed");
    assert!(
        server
            .recv_timeout(Duration::from_millis(50))
            .unwrap()
            .is_none()
    );
    PORT.set(0);
    let snapshot = execute(&home, json!({"op":"snapshot"})).unwrap();
    assert_eq!(snapshot["quota"]["used"], 0);
}

#[test]
fn 未接管专用模型只允许返回已存在的旧回执() {
    // 场景：专用模型已经停止时，重复请求可查旧回执，但不能新建或重试专用模型任务。
    let (_dir, home) = setup();
    let body = json!({"op":"submit","target":"9b","prompt":"测试"});
    let id = execute_guarded(&home, body.clone(), false, true).unwrap()["id"].clone();
    assert_eq!(task(&home, &id)["status"], "failed");
    assert_eq!(
        execute_guarded(&home, body, false, false).unwrap()["id"],
        id
    );
    assert!(execute_guarded(&home, json!({"op":"retry","id":id}), false, false).is_err());
    assert!(
        execute_guarded(
            &home,
            json!({"op":"submit","target":"9b","prompt":"另一个"}),
            false,
            false
        )
        .is_err()
    );
    assert_eq!(task(&home, &id)["attempt"], 1);
    assert!(execute_guarded(&home, json!({"op":"demo","prompt":"测试"}), false, false).is_ok());
}

#[test]
fn 模型迟迟不回包取消也能继续排空队列() {
    // 场景：模型已经接收提示但一直不回包，其他入口取消后，不等待原请求超时即可完成后续任务。
    let (dir, home) = setup();
    let server = model_server();
    let id =
        execute(&home, json!({"op":"submit","target":"9b","prompt":"测试"})).unwrap()["id"].clone();
    let stalled = infer(&server, "qwen-local");
    let next = execute(&home, json!({"op":"demo","prompt":"后续演练"})).unwrap()["id"].clone();
    let other = Home::new(dir.path());
    execute_cli(&other, json!({"op":"cancel","id":id})).unwrap();
    let before = Instant::now();
    while task(&other, &next)["status"] != "done" && before.elapsed() < Duration::from_secs(2) {
        thread::sleep(Duration::from_millis(20));
    }
    let status = task(&other, &next)["status"].clone();
    drop(stalled.into_writer());
    assert_eq!(status, "done");
    assert_eq!(task(&other, &id)["status"], "cancelled");
    assert!(!busy(&home, None).unwrap());
}

#[test]
fn 延迟回复不重发且排队期间降低上限按发送时额度执行() {
    // 场景：推理跨过多个取消检查点时只处理一次，后续排队任务在发出前再次检查额度。
    let (_dir, home) = setup();
    let server = model_server();
    let first =
        execute(&home, json!({"op":"submit","target":"9b","prompt":"测试"})).unwrap()["id"].clone();
    let pending = infer(&server, "qwen-local");
    let second = execute(
        &home,
        json!({"op":"submit","target":"9b","prompt":"测试","key":"另一个"}),
    )
    .unwrap()["id"]
        .clone();
    execute(&home, json!({"op":"quota","limit":1})).unwrap();
    thread::sleep(Duration::from_millis(480));
    answer(pending);
    assert_eq!(wait_status(&home, &first, "done")["result"], "收到");
    let probe = request(&server);
    assert_eq!(probe.url(), "/v1/models");
    probe
        .respond(Response::from_string(r#"{"data":[{"id":"qwen-local"}]}"#))
        .unwrap();
    assert_eq!(
        wait_status(&home, &second, "failed")["error"],
        "今日本地推理次数已达上限"
    );
    PORT.set(0);
    let snapshot = execute(&home, json!({"op":"snapshot"})).unwrap();
    assert_eq!(snapshot["quota"]["used"], 1);
}

#[test]
fn 快照保留最近百项并能查询更早回执() {
    // 场景：迁入的历史超过快照容量后，按编号仍然能取得原始回执。
    let (dir, home) = setup();
    fs::create_dir(dir.path().join("desk")).unwrap();
    let tasks: Vec<_>=(0..101).map(|n|json!({
        "project":"通用","target":"demo","prompt":format!("第{n}项"),"status":"done","id":format!("{n:016x}"),
        "dedup":format!("键{n}"),"attempt":1,"step":"已完成","result":"就绪","path":"",
        "error":"","updated":"2025-01-01T10:00:00+08:00"
    })).collect();
    fs::write(
        dir.path().join("desk/tasks.json"),
        json!({"tasks":tasks,"limit":12,"usage":{"1999-01-01":8}}).to_string(),
    )
    .unwrap();
    let snapshot = execute(&home, json!({"op":"snapshot"})).unwrap();
    assert_eq!(snapshot["tasks"].as_array().unwrap().len(), 100);
    assert_eq!(snapshot["tasks"][0]["prompt"], "第100项");
    assert_eq!(snapshot["tasks"][99]["prompt"], "第1项");
    assert_eq!(snapshot["quota"]["used"], 0);
    assert_eq!(task(&home, &json!("0000000000000000"))["prompt"], "第0项");
}

#[test]
fn 探测成功但发送前端口关闭不占推理次数() {
    // 场景：服务探测成功却已停止监听，推理连接未建立时不应扣费。
    let (_dir, home) = setup();
    let server = model_server();
    let id =
        execute(&home, json!({"op":"submit","target":"9b","prompt":"测试"})).unwrap()["id"].clone();
    let probe = request(&server);
    let addr = server.server_addr().to_ip().unwrap();
    drop(server);
    let until = Instant::now() + Duration::from_secs(1);
    while std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(100)).is_ok() {
        assert!(Instant::now() < until);
        thread::sleep(Duration::from_millis(10));
    }
    probe
        .respond(Response::from_string(r#"{"data":[{"id":"qwen-local"}]}"#))
        .unwrap();
    wait_status(&home, &id, "failed");
    PORT.set(0);
    assert_eq!(
        execute(&home, json!({"op":"snapshot"})).unwrap()["quota"]["used"],
        0
    );
}
