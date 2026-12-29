//! GUI 和 CLI 共用本地任务文件。旧任务只能显式重试，外部上报只记录状态。
use crate::home::Home;
use chrono::{Local, SecondsFormat};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use store::{Transaction, directory};

mod cancel;
mod commands;
mod models;
mod queue;
mod receipt;
mod store;

#[cfg(test)]
mod tests;

#[derive(Serialize, Deserialize)]
struct State {
    tasks: Vec<Task>,
    usage: BTreeMap<String, u64>,
    limit: u64,
}

#[derive(Clone, Serialize, Deserialize)]
struct Task {
    id: String,
    dedup: String,
    project: String,
    prompt: String,
    target: String,
    status: String,
    attempt: u32,
    step: String,
    result: String,
    error: String,
    path: String,
    updated: String,
    seq: Option<i64>,
}

fn now() -> String {
    Local::now().to_rfc3339_opts(SecondsFormat::Millis, false)
}

fn today() -> String {
    Local::now().date_naive().to_string()
}

fn field<'a>(
    value: &'a Value,
    length: usize,
    label: &str,
    single: bool,
) -> Result<&'a str, String> {
    let s = value.as_str().unwrap_or_default().trim();
    if s.is_empty() || s.chars().count() > length {
        return Err(format!("{label}应为 1 到 {length} 个字符"));
    }
    if s.contains('\0')
        || (single
            && s.contains([
                '\n', '\r', '\u{000b}', '\u{000c}', '\u{001c}', '\u{001d}', '\u{001e}', '\u{0085}',
                '\u{2028}', '\u{2029}',
            ]))
    {
        return Err(format!("{label}格式错误"));
    }
    Ok(s)
}

impl Task {
    fn public(&self) -> Value {
        json!({"id":self.id,"project":self.project,"prompt":self.prompt,"target":self.target,
            "status":self.status,"attempt":self.attempt,"step":self.step,"result":self.result,
            "error":self.error,"path":self.path,"updated":self.updated})
    }

    fn active(&self) -> bool {
        matches!(self.status.as_str(), "running" | "queued")
    }

    fn set(&mut self, status: &str, step: &str) {
        self.status = status.into();
        self.step = step.into();
        self.updated = now();
        self.error.clear();
    }

    fn fail(&mut self, message: String) {
        self.set("failed", "执行失败");
        self.error = message;
    }
}

impl State {
    fn find(&self, id: &str) -> Result<&Task, String> {
        self.tasks
            .iter()
            .find(|t| t.id == id)
            .ok_or_else(|| "找不到任务".into())
    }

    fn find_mut(&mut self, id: &str) -> Result<&mut Task, String> {
        self.tasks
            .iter_mut()
            .find(|t| t.id == id)
            .ok_or_else(|| "找不到任务".into())
    }

    fn queued(&self) -> bool {
        self.tasks.iter().any(|t| t.status == "queued")
    }

    fn available(&self, target: &str) -> Result<String, String> {
        let day = today();
        if models::local(target).is_some()
            && self.usage.get(&day).copied().unwrap_or_default() >= self.limit
        {
            return Err("今日本地推理次数已达上限".into());
        }
        Ok(day)
    }

    fn snapshot(&self) -> Value {
        let mut tasks: Vec<_> = self.tasks.iter().rev().collect();
        tasks.sort_by(|a, b| b.updated.cmp(&a.updated));
        let day = today();
        let used = self.usage.get(&day).copied().unwrap_or_default();
        json!({
            "tasks":tasks.into_iter().take(100).map(Task::public).collect::<Vec<_>>(),
            "quota":{"day":day,"limit":self.limit,"used":used}
        })
    }
}

/// GUI 提交立即返回，独占队列的后台线程负责本地模型请求。
pub fn execute(home: &Home, body: Value) -> Result<Value, String> {
    execute_guarded(home, body, true, true)
}

/// CLI 若获得队列锁，先排空队列再退出。已有 worker 时只提交。
pub fn execute_cli(home: &Home, body: Value) -> Result<Value, String> {
    execute_guarded(home, body, false, true)
}

/// 运行时在 Rust 内部传入是否已接管专用模型，客户端不能通过 JSON 指定。
pub fn execute_guarded(
    home: &Home,
    body: Value,
    background: bool,
    allow_9b: bool,
) -> Result<Value, String> {
    let op = body["op"].as_str().ok_or("请求格式错误")?;
    let dir = directory(home)?;
    let mut tx = Transaction::open(&dir)?;
    let owner = tx.claim(&dir)?;
    match op {
        "snapshot" => {
            let mut snapshot = tx.state.snapshot();
            drop(owner);
            drop(tx);
            snapshot["models"] = models::snapshot();
            Ok(snapshot)
        }
        "get" | "receipt" => {
            let task = tx.state.find(body["id"].as_str().ok_or("找不到任务")?)?;
            if op == "get" {
                Ok(task.public())
            } else {
                task.receipt(&dir)
            }
        }
        _ => {
            let response = tx.state.change(&dir, op, &body, allow_9b)?;
            tx.save()?;
            if let Some(owner) = owner
                && tx.state.queued()
            {
                drop(tx);
                queue::run(dir, owner, background)?;
            }
            Ok(response)
        }
    }
}

/// 停止模型前核对该目标是否仍有排队或执行中的任务。
pub fn busy(home: &Home, target: Option<&str>) -> Result<bool, String> {
    if let Some(id) = target
        && models::local(id).is_none()
        && !matches!(id, "cc" | "demo")
    {
        return Err("未知任务目标".into());
    }
    let dir = directory(home)?;
    let mut tx = Transaction::open(&dir)?;
    let _owner = tx.claim(&dir)?;
    Ok(tx
        .state
        .tasks
        .iter()
        .any(|t| t.active() && target.is_none_or(|id| id == t.target)))
}
