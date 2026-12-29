use super::{
    Task, field,
    store::{describe, file},
};
use crate::prefs::atomic_write;
use serde_json::{Value, json};
use std::{fs, path::Path};

fn indent(text: &str) -> String {
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .lines()
        .map(|line| format!("    {line}"))
        .collect::<Vec<_>>()
        .join("\n")
}

impl Task {
    fn filename(&self) -> String {
        let suffix =
            if self.status == "handoff" || (self.status == "cancelled" && self.target == "cc") {
                "handoff.md"
            } else {
                "md"
            };
        format!("{}.{suffix}", self.id)
    }

    pub(super) fn receipt(&self, dir: &Path) -> Result<Value, String> {
        if self.path.is_empty()
            || !matches!(
                self.status.as_str(),
                "handoff" | "done" | "failed" | "cancelled"
            )
        {
            return Err("此任务尚无回执".into());
        }
        // 旧库路径只作展示。下载固定从当前工作台的受检目录读取。
        let name = self.filename();
        let text = fs::read_to_string(file(dir, &name)?).map_err(describe)?;
        Ok(json!({"name":name,"text":text}))
    }

    pub(super) fn finish(
        &mut self,
        dir: &Path,
        status: &str,
        step: &str,
        result: &str,
    ) -> Result<(), String> {
        self.set(status, step);
        let usage = if super::models::local(&self.target).is_some() {
            "本地推理"
        } else {
            "无自动模型调用"
        };
        let mut doc = format!(
            "# NeoFlow · {}\n\n- 项目　{}\n- 目标　{}\n- 时间　{}\n- 状态　{}\n- 尝试　{}\n- 用量　{}\n\n## 任务\n\n{}\n\n## 回执\n\n{}\n",
            self.id,
            self.project,
            self.target,
            self.updated,
            self.step,
            self.attempt,
            usage,
            indent(&self.prompt),
            indent(result)
        );
        if status == "handoff" {
            doc.push_str("\n在 CC Desk 核对项目与任务后手动处理，使用“导出会话”保存 Markdown，在 NeoFlow 选择对应任务回填最后答复。\n");
        }
        let path = file(dir, &self.filename())?;
        atomic_write(&path, &doc).map_err(describe)?;
        self.result = result.into();
        self.path = path.to_string_lossy().into_owned();
        Ok(())
    }
}

/// 只识别 CC Desk「导出会话」的固定标题和轮次分隔符，忽略嵌套折叠区。
pub(super) fn last_answer(text: &Value) -> Result<(String, String), String> {
    let text = field(text, 1_000_000, "会话文件", false)?
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n");
    let mut lines = text.lines();
    let title = lines
        .next()
        .and_then(|s| s.strip_prefix("# "))
        .unwrap_or_default()
        .trim();
    if title.is_empty()
        || lines.next() != Some("")
        || lines
            .next()
            .and_then(|s| s.strip_prefix("- 项目：`"))
            .and_then(|s| s.strip_suffix('`'))
            .is_none()
        || !lines
            .next()
            .and_then(|s| s.strip_prefix("- 导出时间："))
            .is_some_and(|s| !s.trim().is_empty())
    {
        return Err("请选择 CC Desk 桌面端导出的 Markdown 会话".into());
    }
    let mut depth = 0usize;
    let mut question = false;
    let mut answering = false;
    let mut answer = Vec::new();
    for line in lines {
        match line.trim() {
            "<details>" => depth += 1,
            "</details>" => depth = depth.checked_sub(1).ok_or("会话折叠区不完整")?,
            _ if depth > 0 => {}
            _ if line.starts_with("## 你 · ") => {
                question = true;
                answering = false;
            }
            _ if line == "## Claude Code" && question => {
                answering = true;
                answer.clear();
            }
            _ if answering => answer.push(line),
            _ => {}
        }
    }
    if depth != 0 || !answering {
        return Err("未找到完整的 CC Desk 最后一轮答复".into());
    }
    let result = Value::String(answer.join("\n"));
    Ok((
        title.chars().take(200).collect(),
        field(&result, 32000, "最后一轮答复", false)?.into(),
    ))
}
