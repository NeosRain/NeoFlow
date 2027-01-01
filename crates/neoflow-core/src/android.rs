//! 本机 Android 工作台。只对用户选中的这次 ADB 连接操作。
pub mod stream;
use serde::{Deserialize, Serialize};
use std::process::Command;

#[derive(Serialize)]
pub struct Device {
    pub serial: String,
    pub model: String,
    pub state: String,
    pub transport: u64,
}

#[derive(Clone, Deserialize)]
pub struct Target {
    serial: String,
    transport: u64,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Input {
    Tap {
        x: u16,
        y: u16,
    },
    Swipe {
        x: u16,
        y: u16,
        end_x: u16,
        end_y: u16,
        ms: u16,
    },
    Back,
    Home,
    Enter,
    Delete,
    Text {
        text: String,
    },
}

pub fn parse_devices(output: &str) -> Vec<Device> {
    output
        .lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            let serial = fields.next()?;
            if line.starts_with("List of devices") || serial == "*" {
                return None;
            }
            let state = fields.next()?.to_owned();
            let mut model = String::new();
            let mut transport = 0;
            for field in fields {
                if let Some(value) = field.strip_prefix("model:") {
                    model = value.replace('_', " ");
                }
                if let Some(value) = field.strip_prefix("transport_id:") {
                    transport = value.parse().unwrap_or_default();
                }
            }
            Some(Device {
                serial: serial.into(),
                state,
                model,
                transport,
            })
        })
        .collect()
}

pub fn connected(devices: &[Device], serial: &str, transport: u64) -> bool {
    transport != 0
        && devices
            .iter()
            .any(|d| d.state == "device" && d.serial == serial && d.transport == transport)
}

fn adb() -> Result<Command, String> {
    let path = which::which("adb")
        .map_err(|_| "未找到 adb，请将 Android SDK 的 platform-tools 加入 PATH")?;
    let mut cmd = Command::new(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    Ok(cmd)
}
fn run(cmd: &mut Command) -> Result<Vec<u8>, String> {
    let out = cmd.output().map_err(|e| format!("启动 adb 失败：{e}"))?;
    if !out.status.success() {
        return Err(format!(
            "设备操作失败：{}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(out.stdout)
}
pub fn devices() -> Result<Vec<Device>, String> {
    let bytes = run(adb()?.args(["devices", "-l"]))?;
    Ok(parse_devices(&String::from_utf8_lossy(&bytes)))
}

fn select(target: Target) -> Result<Command, String> {
    if !connected(&devices()?, &target.serial, target.transport) {
        return Err("设备已断开或重新连接，请重新选择".into());
    }
    let mut cmd = adb()?;
    cmd.arg("-t").arg(target.transport.to_string());
    Ok(cmd)
}
pub fn frame(target: Target) -> Result<Vec<u8>, String> {
    let data = run(select(target)?.args(["exec-out", "screencap", "-p"]))?;
    if !data.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("设备未返回有效画面，请检查连接和屏幕状态".into());
    }
    Ok(data)
}
pub fn input(target: Target, action: Input) -> Result<(), String> {
    let mut cmd = select(target)?;
    cmd.args(["shell", "input"]);
    match action {
        Input::Tap { x, y } => {
            cmd.arg("tap").args([x.to_string(), y.to_string()]);
        }
        Input::Swipe {
            x,
            y,
            end_x,
            end_y,
            ms,
        } => {
            cmd.arg("swipe")
                .args([x, y, end_x, end_y, ms.clamp(80, 2000)].map(|v| v.to_string()));
        }
        Input::Back => {
            cmd.args(["keyevent", "4"]);
        }
        Input::Home => {
            cmd.args(["keyevent", "3"]);
        }
        Input::Enter => {
            cmd.args(["keyevent", "66"]);
        }
        Input::Delete => {
            cmd.args(["keyevent", "67"]);
        }
        Input::Text { text } => {
            if text.is_empty()
                || text.len() > 200
                || !text
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || " ._@-".contains(c))
            {
                return Err("支持 1–200 个英文字母、数字、空格及 . _ @ -".into());
            }
            cmd.arg("text").arg(text.replace(' ', "%s"));
        }
    }
    run(&mut cmd)?;
    Ok(())
}

const AGENT: &str = concat!(
    include_str!("../../../integrations/qq/providers.mjs"),
    "\n",
    include_str!("../../../apps/desktop/src/androidAgent.mjs"),
    "\nawait runAndroidAgent(codex, ccdesk);"
);

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Platform {
    Codex,
    Ccdesk,
}

pub fn agent(
    home: &crate::home::Home,
    project: String,
    platform: Platform,
    delivery: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    use std::{io::Write, process::Stdio};
    let board = crate::projects::load(home).map_err(|e| e.to_string())?;
    let p = board
        .projects
        .iter()
        .find(|p| p.id == project && p.stage != crate::projects::Stage::Archived)
        .ok_or("请重新选择项目")?;
    if !crate::registry::checked_child(&p.path)
        .map_err(|e| e.to_string())?
        .is_some_and(|m| m.is_dir())
    {
        return Err("原项目目录已变化".into());
    }
    let directory = dunce::canonicalize(&home.root)
        .map_err(|e| e.to_string())?
        .join("android-feedback");
    if delivery.is_some() {
        if crate::registry::checked_child(&directory)
            .map_err(|e| e.to_string())?
            .is_none()
        {
            std::fs::create_dir(&directory).map_err(|e| e.to_string())?;
        }
        if !crate::registry::checked_child(&directory)
            .map_err(|e| e.to_string())?
            .is_some_and(|m| m.is_dir())
        {
            return Err("反馈目录不可用".into());
        }
    }
    let mut cmd = Command::new(which::which("node").map_err(|_| "需要本机 Node.js 24")?);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let platform = match platform {
        Platform::Codex => "codex",
        Platform::Ccdesk => "ccdesk",
    };
    let request = serde_json::json!({
        "project": p.path, "directory": directory, "platform": platform, "delivery": delivery,
        "ccdt": which::which("ccdt.cmd").or_else(|_| which::which("ccdt")).ok()
    });
    let mut child = cmd
        .args(["--input-type=module", "--eval", AGENT])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let write = child
        .stdin
        .take()
        .ok_or("无法连接会话服务")?
        .write_all(request.to_string().as_bytes());
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    if write.is_err() || !output.status.success() {
        return Err(if delivery.is_some() {
            "投递未确认。请核对原会话与项目绑定，避免重复发送。"
        } else {
            "读取会话失败，请检查 Node.js 24 和所选平台的连接。"
        }
        .into());
    }
    serde_json::from_slice(&output.stdout).map_err(|_| "未收到有效会话回执".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn 重连不能沿用原连接() {
        // 场景：多设备、未授权和重连并存，只允许命中原序列号和连接编号的在线设备
        let devices = parse_devices(
            "List of devices attached\nphone device model:Demo transport_id:8\ntab offline transport_id:3\nunknown unauthorized transport_id:7\n",
        );
        assert_eq!(devices.len(), 3);
        assert_eq!(devices[0].model, "Demo");
        assert!(connected(&devices, "phone", 8));
        assert!(!connected(&devices, "phone", 3));
        assert!(!connected(&devices, "tab", 3));
        assert!(!connected(&devices, "unknown", 7));
        assert!(!connected(&devices, "phone", 9));
    }
}
