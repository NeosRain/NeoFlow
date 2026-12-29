use aineo_core::{home::Home, messages};
use aineo_mcp::mailbox::{self, Channel};
use clap::{Args, Subcommand};
use serde_json::json;
use std::io::{self, Read};

#[derive(Args)]
pub struct Target {
    #[arg(long)]
    alias: String,
    /// 目标会话的完整标识。未提供时只取当前宿主导出的会话 ID。
    #[arg(long)]
    session: Option<String>,
    /// 本次绑定的唯一轮次标签
    #[arg(long)]
    turn: String,
}

impl Target {
    fn resolve(&self, provider: Option<&str>) -> Result<String, String> {
        if let Some(s) = &self.session {
            return Ok(s.clone());
        }
        let ids: Vec<_> = [
            ("codex", "CODEX_THREAD_ID"),
            ("claude", "CLAUDE_CODE_SESSION_ID"),
        ]
        .into_iter()
        .filter(|(name, _)| provider.is_none_or(|p| p == *name))
        .filter_map(|(_, key)| std::env::var(key).ok().filter(|s| !s.is_empty()))
        .collect();
        if let [id] = &ids[..] {
            Ok(id.clone())
        } else {
            Err("无法唯一识别宿主，请用 --session 指定完整会话 ID".into())
        }
    }
    fn channel(self, home: Home) -> Result<Channel, String> {
        let id = self.resolve(None)?;
        Ok(Channel::new(home, self.alias, id, self.turn))
    }
}

#[derive(Subcommand)]
pub enum Message {
    /// 查看消息与会话，仅供本机主人使用
    Overview,
    /// 脚本通知，不占用会话。从标准输入读取正文，同一来源重试时保持 key 不变
    Notify {
        /// 脚本名，最多 64 个字符
        #[arg(long)]
        source: String,
        /// 同一来源下唯一的任务编号
        #[arg(long)]
        key: String,
    },
    /// 登记受信任的本地会话
    Bind {
        #[command(flatten)]
        target: Target,
        #[arg(long,value_parser=["claude","codex"])]
        provider: String,
    },
    /// 关闭当前绑定
    Unbind(Target),
    /// 启动专用 MCP stdio 服务，只服务这一个已绑定会话
    Mcp(Target),
    /// 通过标准输入向主人提问或通知，重试同一请求时保持 key 不变
    Post {
        #[command(flatten)]
        target: Target,
        #[arg(long)]
        key: String,
        /// 只通知，无需答复
        #[arg(long)]
        notify: bool,
    },
    /// 等待本会话下一条消息，收到后用 ack 确认
    Poll {
        #[command(flatten)]
        target: Target,
        #[arg(long,default_value_t=0,value_parser=clap::value_parser!(u16).range(0..=600))]
        wait: u16,
    },
    /// 确认已领取指定消息
    Ack {
        #[command(flatten)]
        target: Target,
        #[arg(long)]
        id: String,
    },
    /// 本机可信桥接进程专用。标准输入一份 JSON，标准输出一份 JSON
    Rpc,
}
fn input() -> Result<String, Box<dyn std::error::Error>> {
    let mut data = String::new();
    io::stdin().take(65537).read_to_string(&mut data)?;
    if data.len() > 65536 {
        return Err("消息输入不能超过 64 KiB".into());
    }
    Ok(data.trim_start_matches('\u{feff}').trim().to_owned())
}

pub fn run(home: Home, action: Message) -> Result<(), Box<dyn std::error::Error>> {
    let result = match action {
        Message::Overview => messages::dispatch(&home, json!({"op":"overview"}))?,
        Message::Notify { source, key } => messages::dispatch(
            &home,
            json!({"op":"script_notify","source":source,"key":key,"text":input()?}),
        )?,
        Message::Rpc => {
            let request = serde_json::from_str(&input()?).map_err(|_| "请输入有效的消息 JSON")?;
            messages::dispatch(&home, request)?
        }
        Message::Bind { target, provider } => messages::dispatch(
            &home,
            json!({"op":"bind","alias":target.alias,"provider":provider,"turn":target.turn,"session":target.resolve(Some(&provider))?}),
        )?,
        Message::Unbind(target) => messages::dispatch(
            &home,
            json!({"op":"unbind","alias":target.alias,"turn":target.turn,"session":target.resolve(None)?}),
        )?,
        Message::Post {
            target,
            key,
            notify,
        } => target.channel(home)?.post(!notify, &key, &input()?)?,
        Message::Poll { target, wait } => target.channel(home)?.poll(wait)?,
        Message::Ack { target, id } => target.channel(home)?.ack(&id)?,
        Message::Mcp(target) => {
            return tokio::runtime::Runtime::new()?.block_on(mailbox::serve(target.channel(home)?));
        }
    };
    println!("{result}");
    Ok(())
}
