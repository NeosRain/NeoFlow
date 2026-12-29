//! 本机脚本上报与 QQ 消息分开存放。桥不能领取、投递或重试进度。
use super::{
    digest,
    store::{describe, locked_root, path},
    validate_text,
};
use crate::{home::Home, prefs::atomic_write_bytes, registry::checked_child};
use chrono::{Local, SecondsFormat};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashSet, fs, io::ErrorKind, path::Path};

#[derive(Serialize, Deserialize, PartialEq, Eq, Copy, Clone)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    #[serde(alias = "reported")]
    Running,
    Done,
    Failed,
    Cancelled,
}

#[derive(Serialize, Deserialize)]
pub struct Progress {
    pub id: String,
    pub project: String,
    #[serde(alias = "prompt")]
    pub job: String,
    pub seq: i64,
    pub status: Stage,
    #[serde(alias = "result")]
    pub text: String,
    pub updated: String,
}

fn validate(project: &str, job: &str, seq: i64, text: &str) -> Result<(), String> {
    for (name, value, max) in [("项目", project, 50), ("运行编号", job, 128)] {
        if value.trim().is_empty()
            || value.chars().count() > max
            || value
                .chars()
                .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
        {
            return Err(format!("{name}应为 1 到 {max} 个字符的单行文字"));
        }
    }
    if seq < 0 {
        return Err("脚本事件序号不能为负数".into());
    }
    validate_text(text)
}

// 旧模型答复、交接单和文件路径不进入进度记录。只有新库还不存在时才读取旧库。
fn legacy(root: &Path) -> Result<Vec<Progress>, String> {
    #[derive(Deserialize)]
    struct Desk {
        tasks: Vec<Row>,
    }
    #[derive(Deserialize)]
    #[serde(tag = "target")]
    enum Row {
        #[serde(rename = "script")]
        Script(Progress),
        #[serde(other)]
        Other,
    }
    let desk = root.join("desk");
    if checked_child(&desk).map_err(describe)?.is_none() {
        return Ok(vec![]);
    }
    let bytes = match fs::read(path(&desk, "tasks.json")?) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(describe(e)),
    };
    let data: Desk =
        serde_json::from_slice(&bytes).map_err(|_| "旧脚本进度无法读取，请检查原始记录")?;
    Ok(data
        .tasks
        .into_iter()
        .filter_map(|row| match row {
            Row::Script(p) => Some(p),
            Row::Other => None,
        })
        .collect())
}

fn load(root: &Path, db: &Path) -> Result<Vec<Progress>, String> {
    let rows: Vec<Progress> = match fs::read(db) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "脚本进度记录损坏，请核对备份")?,
        Err(e) if e.kind() == ErrorKind::NotFound => legacy(root)?,
        Err(e) => return Err(describe(e)),
    };
    let mut ids = HashSet::new();
    let mut jobs = HashSet::new();
    for row in &rows {
        if row.id.len() != 16
            || !row.id.bytes().all(|b| b.is_ascii_hexdigit())
            || !ids.insert(&row.id)
            || !jobs.insert((&row.project, &row.job))
            || validate(&row.project, &row.job, row.seq, &row.text).is_err()
            || chrono::DateTime::parse_from_rfc3339(&row.updated).is_err()
        {
            return Err("脚本进度数据无效或重复，请核对备份".into());
        }
    }
    Ok(rows)
}

/// 同一项目和运行编号只保留最新事件。终态不可重开，重跑需另取运行编号。
pub fn report(
    home: &Home,
    project: &str,
    job: &str,
    seq: i64,
    status: Stage,
    text: &str,
) -> Result<Value, String> {
    let (project, job, text) = (project.trim(), job.trim(), text.trim());
    validate(project, job, seq, text)?;
    let (root, _lock) = locked_root(home, "script-progress.lock")?;
    let db = path(&root, "script-progress.json")?;
    let mut rows = load(&root, &db)?;
    let index = rows
        .iter()
        .position(|row| row.project == project && row.job == job);
    let id = if let Some(i) = index {
        let old = &rows[i];
        if old.status != Stage::Running || seq <= old.seq {
            return Ok(json!({"ok":true,"id":old.id,"message":"忽略重复、迟到或已结束的事件"}));
        }
        rows.remove(i).id
    } else {
        let id = digest([project, job])?[..16].to_string();
        if rows.iter().any(|row| row.id == id) {
            return Err("脚本进度编号冲突，请更换运行编号".into());
        }
        id
    };
    let label = match status {
        Stage::Running => "最近进度",
        Stage::Done => "完成",
        Stage::Failed => "失败",
        Stage::Cancelled => "取消",
    };
    rows.push(Progress {
        id: id.clone(),
        project: project.into(),
        job: job.into(),
        seq,
        status,
        text: text.into(),
        updated: Local::now().to_rfc3339_opts(SecondsFormat::Millis, false),
    });
    atomic_write_bytes(&db, &serde_json::to_vec(&rows).map_err(describe)?).map_err(describe)?;
    Ok(json!({"ok":true,"id":id,"message":format!("脚本报告{label} · 事件 {seq}")}))
}

/// 桌面和列表只显示最近百条。按编号查询可查看更早的记录。
pub fn progress(
    home: &Home,
    project: Option<&str>,
    id: Option<&str>,
) -> Result<Vec<Progress>, String> {
    let (root, _lock) = locked_root(home, "script-progress.lock")?;
    let mut rows = load(&root, &path(&root, "script-progress.json")?)?;
    rows.retain(|r| project.is_none_or(|p| r.project == p) && id.is_none_or(|s| r.id == s));
    rows.reverse();
    rows.sort_by_cached_key(|r| {
        std::cmp::Reverse(chrono::DateTime::parse_from_rfc3339(&r.updated).ok())
    });
    rows.truncate(100);
    Ok(rows)
}
