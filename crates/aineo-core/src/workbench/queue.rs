use super::{
    Task, models,
    store::{Transaction, describe},
};
use std::{
    fs::File,
    path::{Path, PathBuf},
    thread,
};

pub(super) fn run(dir: PathBuf, owner: File, background: bool) -> Result<(), String> {
    if !background {
        return drain(&dir, owner);
    }
    #[cfg(test)]
    let port = super::tests::PORT.get();
    thread::Builder::new()
        .name("NeoFlow.Workbench".into())
        .spawn(move || {
            #[cfg(test)]
            super::tests::PORT.set(port);
            if let Err(error) = drain(&dir, owner) {
                eprintln!("工作台队列中断：{error}");
            }
        })
        .map_err(describe)?;
    Ok(())
}

fn drain(dir: &Path, owner: File) -> Result<(), String> {
    loop {
        let task = {
            let mut tx = Transaction::open(dir)?;
            let Some(task) = tx.state.tasks.iter_mut().find(|t| t.status == "queued") else {
                // 仍持有数据锁时释放队列锁，保证新请求一定能唤醒下一位 worker。
                drop(owner);
                return Ok(());
            };
            task.set("running", "检查本地服务");
            let task = task.clone();
            tx.save()?;
            task
        };
        let result = run_task(dir, &task);
        let mut tx = Transaction::open(dir)?;
        let current = tx.state.find_mut(&task.id)?;
        if current.status == "running" && current.attempt == task.attempt {
            let saved = result.and_then(|text| current.finish(dir, "done", "已完成", &text));
            if let Err(error) = saved {
                current.fail(error);
            }
            tx.save()?;
        }
        if !tx.state.queued() {
            drop(owner);
            return Ok(());
        }
    }
}

fn run_task(dir: &Path, task: &Task) -> Result<String, String> {
    if task.target == "demo" {
        return Ok(format!(
            "离线演练已完成，未调用模型。收到 {} 个字符。\n{}",
            task.prompt.chars().count(),
            task.prompt
        ));
    }
    let model = models::local(&task.target).ok_or("只允许本地模型推理")?;
    if !model.online() {
        return Err(format!(
            "{} 未就绪或模型名不匹配，请启动本机服务后重试",
            model.name
        ));
    }
    Transaction::open(dir)?.state.available(&task.target)?;
    model.answer(&super::cancel::agent(dir, task, model.name), &task.prompt)
}
