//! 旧按键外设的离线播报。未指定文字时只汇总脚本状态。
use super::{Progress, Stage, progress};
use crate::home::Home;
use serde_json::{Value, json};
use std::{fs, path::Path};

fn summary(rows: &[Progress]) -> String {
    let mut counts = [0; 4];
    for row in rows {
        counts[match row.status {
            Stage::Done => 0,
            Stage::Running => 1,
            Stage::Failed => 2,
            Stage::Cancelled => 3,
        }] += 1;
    }
    let words = counts
        .into_iter()
        .zip(["已完成", "处理中", "失败", "已取消"])
        .filter(|(n, _)| *n > 0)
        .map(|(n, s)| format!("{n} 项{s}"))
        .collect::<Vec<_>>();
    if words.is_empty() {
        "还没有脚本进度。".into()
    } else {
        format!("近期脚本，{}。", words.join("，"))
    }
}

pub fn speak(home: &Home, text: Option<&str>) -> Result<Value, String> {
    perform(home, text, false)
}

fn perform(home: &Home, text: Option<&str>, silent_test: bool) -> Result<Value, String> {
    let flag = super::store::path(&super::store::root(home)?, "speech.run")?;
    if text.is_none() {
        fs::write(&flag, "").map_err(|e| e.to_string())?;
        return Ok(json!({"message":"已停止朗读"}));
    }
    let text = text.unwrap_or_default();
    if text.chars().count() > 120 || text.contains('\0') {
        return Err("朗读内容限 120 字".into());
    }
    let current = if text.trim().is_empty() {
        summary(&progress(home, None, None)?)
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
            include_str!("../voice.ps1"),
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn 读进度不包含脚本正文() {
        // 场景：按键只听进度时，朗读脚本状态数量，省略正文。
        let d = tempfile::tempdir().unwrap();
        let home = Home::new(d.path());
        crate::messages::report(&home, "课程", "排版", 1, Stage::Done, "隐私").unwrap();
        crate::messages::report(&home, "课程", "配图", 1, Stage::Running, "私人信息").unwrap();
        assert_eq!(
            summary(&progress(&home, None, None).unwrap()),
            "近期脚本，1 项已完成，1 项处理中。"
        );
    }
    #[test]
    fn 朗读过长不启动播放器() {
        // 场景：超出 120 字时拒绝请求。
        let d = tempfile::tempdir().unwrap();
        assert!(speak(&Home::new(d.path()), Some(&"测".repeat(121))).is_err());
    }
    #[cfg(windows)]
    #[test]
    #[ignore = "需要 Windows 离线中文语音"]
    fn 系统语音静音演练() {
        // 场景：合成包含特殊字符的文本，音频不外放。
        let d = tempfile::tempdir().unwrap();
        perform(
            &Home::new(d.path()),
            Some("你好，今天的任务完成了。$'"),
            true,
        )
        .unwrap();
    }
}
