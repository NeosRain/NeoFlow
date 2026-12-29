use super::{State, Task, field, models, receipt};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::Path;

/// 与旧库的 json.dumps(parts, ensure_ascii=False) 一致，避免迁移后重复执行。
fn key(parts: &[&str]) -> String {
    let items = parts
        .iter()
        .map(|s| Value::String((*s).into()).to_string())
        .collect::<Vec<_>>()
        .join(", ");
    hex::encode(Sha256::digest(format!("[{items}]").as_bytes()))
}

fn ack(id: &str, message: &str) -> Value {
    json!({"ok":true,"id":id,"message":message})
}

impl State {
    fn new_task(
        &self,
        project: &str,
        prompt: &str,
        target: &str,
        dedup: String,
    ) -> Result<Task, String> {
        let id = key(&[&dedup, &chrono::Local::now().to_rfc3339()])[..16].to_owned();
        if self.tasks.iter().any(|t| t.id == id) {
            return Err("任务编号冲突，请重新提交".into());
        }
        Ok(Task {
            id,
            dedup,
            project: project.into(),
            prompt: prompt.into(),
            target: target.into(),
            status: "queued".into(),
            attempt: 1,
            step: "等待执行".into(),
            result: String::new(),
            error: String::new(),
            updated: super::now(),
            path: String::new(),
            seq: None,
        })
    }

    fn check_submit(&self, target: &str, allow_9b: bool) -> Result<(), String> {
        if target == "9b" && !allow_9b {
            return Err("请先启动任务中心的 9B 模型".into());
        }
        self.available(target)?;
        Ok(())
    }

    pub(super) fn change(
        &mut self,
        dir: &Path,
        op: &str,
        body: &Value,
        allow_9b: bool,
    ) -> Result<Value, String> {
        match op {
            "quota" => {
                self.limit = body["limit"]
                    .as_u64()
                    .filter(|n| *n <= 1000)
                    .ok_or("每日上限应为 0 到 1000 的整数")?;
                Ok(json!({"ok":true,"message":"已更新本地每日推理上限"}))
            }
            "report" => self.report(dir, body),
            "submit" | "demo" | "cc" | "import" => self.create(dir, op, body, allow_9b),
            "cancel" | "retry" => {
                let id = body["id"].as_str().ok_or("找不到任务")?;
                let row = self.find(id)?;
                if row.target == "script" {
                    return Err("脚本上报是只读记录，请在原项目中操作".into());
                }
                if op == "retry" {
                    if row.status != "failed"
                        || (row.target != "demo" && models::local(&row.target).is_none())
                    {
                        return Err("只能重试失败的本地任务".into());
                    }
                    self.check_submit(&row.target, allow_9b)?;
                    let row = self.find_mut(id)?;
                    row.attempt = row.attempt.checked_add(1).ok_or("尝试次数过多")?;
                    row.set("queued", "等待重试");
                    Ok(ack(id, "已重新排队"))
                } else {
                    let step = if row.status == "handoff" {
                        "交接已撤回"
                    } else if row.active() {
                        "已取消"
                    } else {
                        return Err("任务已经结束".into());
                    };
                    self.find_mut(id)?.set("cancelled", step);
                    Ok(ack(id, "已取消本地任务"))
                }
            }
            _ => Err("未知工作台操作".into()),
        }
    }

    fn create(
        &mut self,
        dir: &Path,
        op: &str,
        body: &Value,
        allow_9b: bool,
    ) -> Result<Value, String> {
        let project = if body["project"].is_null() || body["project"] == "" {
            "通用"
        } else {
            field(&body["project"], 50, "项目名", true)?
        };
        let imported = if op == "import" {
            let (title, result) = receipt::last_answer(&body["text"])?;
            if !body["id"].is_null() && body["id"] != "" {
                let id = body["id"].as_str().ok_or("找不到任务")?;
                let row = self.find_mut(id)?;
                if row.target == "cc" && row.status == "done" && row.result == result {
                    return Ok(ack(id, "答复已留档"));
                }
                if row.target != "cc" || row.status != "handoff" {
                    return Err("请选择尚未完成的 CC Desk 交接任务".into());
                }
                row.finish(dir, "done", "已导入答复", &result)?;
                return Ok(ack(id, "已回填 CC Desk 答复"));
            }
            Some((title, result))
        } else {
            None
        };

        let (prompt, target, dedup) = if let Some((title, result)) = &imported {
            (
                title.as_str(),
                "cc",
                key(&["archive", project, title, result]),
            )
        } else {
            let prompt = field(&body["prompt"], 2000, "任务", false)?;
            let target = if op == "submit" {
                body["target"].as_str().unwrap_or_default()
            } else {
                op
            };
            if !matches!(target, "demo" | "cc") && models::local(target).is_none() {
                return Err("只接受本地模型、演练和手动交接".into());
            }
            let dedup = match body.get("key") {
                Some(k) => key(&["client", field(k, 128, "请求编号", true)?]),
                None => key(&["auto", project, prompt, target]),
            };
            (prompt, target, dedup)
        };
        if let Some(old) = self.tasks.iter().find(|t| t.dedup == dedup) {
            if old.project != project || old.prompt != prompt || old.target != target {
                return Err("请求编号已用于其他任务".into());
            }
            return Ok(ack(&old.id, "已返回原任务，未重复执行"));
        }
        self.check_submit(target, allow_9b)?;
        let mut row = self.new_task(project, prompt, target, dedup)?;
        let message = if let Some((_, result)) = imported {
            row.finish(dir, "done", "已导入答复", &result)?;
            "已导入 CC Desk 最后答复"
        } else if target == "cc" {
            row.finish(
                dir,
                "handoff",
                "待人工交接",
                "等候人工交接，未发送给任何模型。",
            )?;
            "已生成本地交接单，未发送"
        } else {
            "任务已排队"
        };
        let response = ack(&row.id, message);
        self.tasks.push(row);
        Ok(response)
    }

    fn report(&mut self, dir: &Path, body: &Value) -> Result<Value, String> {
        let project = field(&body["project"], 50, "项目", true)?;
        let job = field(&body["job"], 128, "运行编号", true)?;
        let message = field(&body["message"], 2000, "进度", false)?;
        let seq = body["seq"]
            .as_i64()
            .filter(|n| *n >= 0)
            .ok_or("检查上报状态和事件序号")?;
        let (status, label) = match body["status"].as_str() {
            Some("running") => ("reported", "最近进度"),
            Some("done") => ("done", "完成"),
            Some("failed") => ("failed", "执行失败"),
            Some("cancelled") => ("cancelled", "已取消"),
            _ => return Err("检查上报状态和事件序号".into()),
        };
        let dedup = key(&["script", project, job]);
        let row = match self.tasks.iter_mut().find(|t| t.dedup == dedup) {
            Some(row) if row.status != "reported" || row.seq >= Some(seq) => {
                return Ok(ack(&row.id, "忽略重复、迟到或已结束的事件"));
            }
            Some(row) => row,
            None => {
                let row = self.new_task(project, job, "script", dedup)?;
                self.tasks.push(row);
                self.tasks.last_mut().ok_or("创建上报记录失败")?
            }
        };
        row.seq = Some(seq);
        let step = format!("脚本报告{label} · 事件 {seq}");
        if status == "reported" {
            row.set(status, &step);
            row.result = message.into();
        } else {
            row.finish(dir, status, &step, message)?;
        }
        Ok(ack(&row.id, &step))
    }
}
