use aineo_core::{home::Home, runtime};
use clap::Subcommand;
use serde_json::{Value, json};
use std::{io::Read, path::PathBuf};

#[derive(Subcommand)]
pub enum Task {
    /// 查看额度、最近任务和模型状态
    Snapshot,
    /// 查看最近 100 条中的任务
    List {
        #[arg(long)]
        project: Option<String>,
    },
    /// 按编号查询完整记录
    Get {
        id: String,
    },
    /// 本地推理、离线演练或生成人工交接单。传入 - 从标准输入读取
    Submit {
        #[arg(long, default_value = "通用")]
        project: String,
        #[arg(long,value_parser=["demo","cc","9b","qwen4"])]
        target: String,
        #[arg(long)]
        key: Option<String>,
        prompt: String,
    },
    /// 上报外部脚本进度或终态，不执行外部命令
    Report {
        #[arg(long)]
        project: String,
        #[arg(long)]
        job: String,
        #[arg(long)]
        seq: u64,
        #[arg(value_parser=["running","done","failed","cancelled"])]
        status: String,
        message: String,
    },
    /// 手动导入 CC Desk 导出的会话，可按交接单编号回填
    ImportCc {
        file: PathBuf,
        #[arg(long)]
        id: Option<String>,
        #[arg(long, default_value = "通用")]
        project: String,
    },
    Receipt {
        id: String,
    },
    Cancel {
        id: String,
    },
    Retry {
        id: String,
    },
    /// 设置每日推理次数上限，0 暂停
    Quota {
        limit: u32,
    },
    /// 启停任务中心专用模型
    Model {
        #[arg(value_parser=["start","stop"])]
        action: String,
    },
    /// 读进度或最多 120 字，传 - 从标准输入读取
    Say {
        text: Option<String>,
    },
    StopVoice,
}

fn input(text: String) -> std::io::Result<String> {
    if text != "-" {
        return Ok(text);
    }
    let mut value = String::new();
    std::io::stdin().take(8193).read_to_string(&mut value)?;
    Ok(value)
}

pub fn run(home: &Home, command: Task) -> Result<(), Box<dyn std::error::Error>> {
    let mut filter = None;
    let body = match command {
        Task::List { project } => {
            filter = Some(project);
            json!({"op":"snapshot"})
        }
        Task::Snapshot => json!({"op":"snapshot"}),
        Task::Get { id } => json!({"op":"get","id":id}),
        Task::Submit {
            project,
            target,
            key,
            prompt,
        } => {
            let mut b =
                json!({"op":"submit","project":project,"target":target,"prompt":input(prompt)?});
            if let Some(k) = key {
                b["key"] = k.into()
            }
            b
        }
        Task::Report {
            project,
            job,
            seq,
            status,
            message,
        } => {
            json!({"op":"report","project":project,"job":job,"seq":seq,"status":status,"message":message})
        }
        Task::ImportCc { file, id, project } => {
            let mut text = String::new();
            std::fs::File::open(file)?
                .take(4_000_001)
                .read_to_string(&mut text)?;
            if text.len() > 4_000_000 {
                return Err("会话文件过大".into());
            }
            let mut b = json!({"op":"import","text":text,"project":project});
            if let Some(id) = id {
                b["id"] = id.into()
            }
            b
        }
        Task::Receipt { id } => json!({"op":"receipt","id":id}),
        Task::Cancel { id } => json!({"op":"cancel","id":id}),
        Task::Retry { id } => json!({"op":"retry","id":id}),
        Task::Quota { limit } => json!({"op":"quota","limit":limit}),
        Task::Model { action } => json!({"op":action}),
        Task::Say { text } => json!({"op":"say","text":input(text.unwrap_or_default())?}),
        Task::StopVoice => json!({"op":"silence"}),
    };
    let mut result = runtime::execute_cli(home, body)?;
    if let Some(project) = filter {
        let mut tasks = result["tasks"].take();
        if let (Some(value), Value::Array(rows)) = (project, &mut tasks) {
            rows.retain(|row| row["project"] == value);
        }
        result = tasks;
    }
    println!("{}", serde_json::to_string(&result)?);
    Ok(())
}
