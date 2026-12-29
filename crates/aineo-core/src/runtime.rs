//! 桌面和命令行共享本机引擎、朗读与任务接口。调用方不能传程序路径或服务地址。
use crate::{
    activity,
    home::Home,
    launch,
    registry::{self, App, checked_child, invalid, io_error},
    workbench,
};
use serde_json::{Value, json};
use std::{
    fs,
    net::TcpListener,
    path::{Path, PathBuf},
};

fn desk(home: &Home) -> registry::Result<PathBuf> {
    fs::create_dir_all(&home.root).map_err(io_error(&home.root))?;
    let p = dunce::canonicalize(&home.root)
        .map_err(io_error(&home.root))?
        .join("desk");
    checked_child(&p)?;
    fs::create_dir_all(&p).map_err(io_error(&p))?;
    checked_child(&p)?;
    Ok(p)
}

// 从原地登记的 local-ai 取程序和权重，明确重建专用参数，绝不继承原服务的凭据和端口。
fn engine(home: &Home) -> registry::Result<App> {
    let mut app = registry::info(home, "local-ai")?;
    let entry = launch::entry_path(&app)?;
    let weight = app
        .manifest
        .run
        .args
        .windows(2)
        .find(|p| matches!(p[0].as_str(), "-m" | "--model"))
        .map(|p| app.dir.join(&app.manifest.run.cwd).join(&p[1]))
        .ok_or_else(|| invalid(&app.dir, "local-ai 未指定模型"))?;
    if !entry
        .file_name()
        .is_some_and(|s| s.eq_ignore_ascii_case("llama-server.exe"))
        || !weight.is_file()
        || !weight
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("gguf"))
    {
        return Err(invalid(
            &app.dir,
            "请检查 local-ai 的 llama-server 和 GGUF 权重",
        ));
    }
    app.dir = desk(home)?;
    app.manifest.id = "neoflow-engine".into();
    app.manifest.api = None;
    app.manifest.tray = false;
    let run = &mut app.manifest.run;
    run.program = entry.to_string_lossy().into_owned();
    run.cwd = entry
        .parent()
        .ok_or_else(|| invalid(&entry, "缺少程序目录"))?
        .to_owned();
    run.args = [
        "-m",
        &weight.to_string_lossy(),
        "--host",
        "127.0.0.1",
        "--port",
        "18771",
        "--alias",
        "qwen-local",
        "-c",
        "4096",
        "-np",
        "1",
        "-ngl",
        "14",
        "-t",
        "4",
        "-b",
        "256",
        "-ub",
        "128",
        "--jinja",
        "--reasoning",
        "off",
        "--no-ui",
        "--no-slots",
        "--sleep-idle-seconds",
        "180",
        "--log-disable",
    ]
    .into_iter()
    .map(String::from)
    .collect();
    Ok(app)
}

fn status(home: &Home) -> Value {
    match engine(home) {
        Ok(app) => match launch::tracked_engine(&app, false) {
            Ok(owned) => json!({"installed":true,"owned":owned,"error":""}),
            Err(e) => json!({"installed":true,"owned":false,"error":e.to_string()}),
        },
        Err(e) => json!({"installed":false,"owned":false,"error":e.to_string()}),
    }
}

fn model(home: &Home, start: bool) -> registry::Result<()> {
    let app = engine(home)?;
    if start {
        if launch::tracked_engine(&app, false)? {
            return Ok(());
        }
        TcpListener::bind(("127.0.0.1", 18771))
            .map_err(|_| invalid(&app.dir, "专用端口已占用，未启动其他进程"))?;
        launch::direct(home, &app, launch::Mode::Detached)?;
    } else {
        if workbench::busy(home, Some("9b")).map_err(|e| invalid(&app.dir, e))? {
            return Err(invalid(&app.dir, "请先结束或取消正在运行的 9B 任务"));
        }
        launch::tracked_engine(&app, true)?;
    }
    Ok(())
}

fn progress(snapshot: &Value) -> String {
    let mut counts = [0; 6];
    if let Some(rows) = snapshot["tasks"].as_array() {
        for row in rows {
            let index = match row["status"].as_str() {
                Some("done") => 0,
                Some("running" | "queued") => 1,
                Some("failed") => 2,
                Some("handoff") => 3,
                Some("cancelled") => 4,
                _ => 5,
            };
            counts[index] += 1;
        }
    }
    let words = counts
        .into_iter()
        .zip([
            "已完成",
            "处理中",
            "失败",
            "等待交接",
            "已取消",
            "有进度上报",
        ])
        .filter(|(n, _)| *n > 0)
        .map(|(n, s)| format!("{n} 项{s}"))
        .collect::<Vec<_>>();
    if words.is_empty() {
        "还没有任务。".into()
    } else {
        format!("近期任务，{}。", words.join("，"))
    }
}

fn speak(home: &Home, text: Option<&str>, silent_test: bool) -> Result<Value, String> {
    let flag = desk(home).map_err(|e| e.to_string())?.join("speech.run");
    checked_child(&flag).map_err(|e| e.to_string())?;
    if text.is_none() {
        fs::write(&flag, "").map_err(|e| e.to_string())?;
        return Ok(json!({"message":"已停止朗读"}));
    }
    let text = text.unwrap_or_default();
    if text.chars().count() > 120 || text.contains('\0') {
        return Err("朗读内容限 120 字".into());
    }
    let current = if text.trim().is_empty() {
        progress(&workbench::execute(home, json!({"op":"snapshot"}))?)
    } else {
        text.to_owned()
    };
    let token = format!("{}-{:?}", std::process::id(), std::time::SystemTime::now());
    fs::write(&flag, &token).map_err(|e| e.to_string())?;
    voice(&flag, &token, &current, silent_test)?;
    Ok(json!({"message":"朗读结束"}))
}

#[cfg(windows)]
fn voice(flag: &Path, token: &str, text: &str, silent: bool) -> Result<(), String> {
    let mut cmd = crate::toggle::system::utility(r"WindowsPowerShell\v1.0\powershell.exe")
        .map_err(|e| e.to_string())?;
    let out = cmd
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            include_str!("voice.ps1"),
        ])
        .env("NF_FLAG", flag)
        .env("NF_RUN", token)
        .env("NF_TEXT", text)
        .env("NF_SILENT_TEST", if silent { "1" } else { "0" })
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err("无法朗读，请检查 Windows 普通话离线语音与音频设备".into());
    }
    Ok(())
}
#[cfg(not(windows))]
fn voice(_: &Path, _: &str, _: &str, _: bool) -> Result<(), String> {
    Err("系统朗读仅适用于 Windows".into())
}

pub fn execute_cli(home: &Home, body: Value) -> Result<Value, String> {
    dispatch(home, body, true)
}
pub fn execute(home: &Home, body: Value) -> Result<Value, String> {
    dispatch(home, body, false)
}

fn dispatch(home: &Home, body: Value, cli: bool) -> Result<Value, String> {
    let op = body["op"].as_str().ok_or("缺少操作")?;
    match op {
        "start" | "stop" => {
            let start = op == "start";
            activity::record_result(home, "local-ai", op, model(home, start))
                .map_err(|e| e.to_string())?;
            Ok(json!({"message":if start{"正在加载专用模型"}else{"专用模型已停止"}}))
        }
        "say" => speak(home, Some(body["text"].as_str().unwrap_or("")), false),
        "silence" => speak(home, None, false),
        "snapshot" => {
            let mut snapshot = workbench::execute(home, body)?;
            let engine = status(home);
            if let Some(models) = snapshot["models"].as_array_mut() {
                for m in models.iter_mut().filter(|m| m["id"] == "9b") {
                    m["installed"] = engine["installed"].clone();
                    if engine["owned"] != true {
                        m["online"] = false.into()
                    }
                }
            }
            snapshot["engine"] = engine;
            Ok(snapshot)
        }
        _ => {
            let allow = matches!(op, "submit" | "retry") && status(home)["owned"] == true;
            workbench::execute_guarded(home, body, !cli, allow)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn 读进度不包含任务正文() {
        // 场景：只听任务状态时，不念出私人内容。
        assert_eq!(
            progress(&json!({"tasks":[{"status":"done","result":"隐私"},{"status":"queued"}]})),
            "近期任务，1 项已完成，1 项处理中。"
        );
    }
    #[test]
    fn 朗读过长不启动播放器() {
        // 场景：超出 120 字时拒绝请求。
        let d = tempfile::tempdir().unwrap();
        assert!(
            execute(
                &Home::new(d.path()),
                json!({"op":"say","text":"测".repeat(121)})
            )
            .is_err()
        );
    }
    #[cfg(windows)]
    #[test]
    #[ignore = "需要 Windows 离线中文语音"]
    fn 系统语音静音演练() {
        // 场景：合成包含特殊字符的文本，音频不外放。
        let d = tempfile::tempdir().unwrap();
        speak(
            &Home::new(d.path()),
            Some("你好，今天的任务完成了。$'"),
            true,
        )
        .unwrap();
    }
}
