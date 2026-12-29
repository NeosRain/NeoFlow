//! 独立的单会话 stdio 服务。工具入参不接受路由目标，禁止经此连接调用软件管理接口。
use neoflow_core::{home::Home, messages};
use rmcp::{
    ServerHandler, ServiceExt,
    handler::server::{router::tool::ToolRouter, wrapper::Parameters},
    model::{Implementation, ServerCapabilities, ServerConfig},
    service::QuitReason,
    tool, tool_handler, tool_router, transport,
};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

#[derive(Clone)]
pub struct Channel {
    home: Home,
    alias: String,
    session: String,
    turn: String,
}

impl Channel {
    pub fn new(home: Home, alias: String, session: String, turn: String) -> Self {
        Self {
            home,
            alias,
            session,
            turn,
        }
    }
    fn send(&self, op: &str, mut fields: Value) -> Result<Value, String> {
        fields["op"] = json!(op);
        fields["alias"] = json!(self.alias);
        fields["session"] = json!(self.session);
        fields["turn"] = json!(self.turn);
        messages::dispatch(&self.home, fields)
    }
    pub fn post(&self, question: bool, key: &str, text: &str) -> Result<Value, String> {
        self.send(
            if question { "ask" } else { "notify" },
            json!({"key":key,"text":text}),
        )
    }
    pub fn poll(&self, seconds: u16) -> Result<Value, String> {
        let deadline = Instant::now() + Duration::from_secs(seconds.into());
        loop {
            let result = self.send("poll", json!({}))?;
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() || !result["message"].is_null() {
                return Ok(result);
            }
            std::thread::sleep(remaining.min(Duration::from_millis(700)));
        }
    }
    pub fn ack(&self, id: &str) -> Result<Value, String> {
        self.send("ack", json!({"id":id}))
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Post {
    /// 本次请求的唯一编号。同一请求重试时复用。
    key: String,
    /// 只输入给主人的简短文本，不含凭据、日志或私密文件内容。
    text: String,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Poll {
    /// 最多等待 20 秒。默认立即返回。
    wait_seconds: Option<u16>,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Ack {
    /// 已经读到的消息编号。
    id: String,
}
struct Mailbox {
    channel: Channel,
    tool_router: ToolRouter<Self>,
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for Mailbox {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
        .with_server_info(Implementation::new("neoflow-messages",neoflow_core::version()))
        .with_instructions("当前连接只服务一个会话。经用户授权才发问或通知。发送仅表示本机已登记；在检查点取回留言，确认阅读后 ack_message。QQ 文本不能替代工具审批或授权付款。")
    }
}

#[tool_router]
impl Mailbox {
    #[tool(description = "向主人提出一个需要决定的问题，返回 Q 编号。避免发送敏感内容。")]
    async fn ask_owner(&self, Parameters(p): Parameters<Post>) -> Result<String, String> {
        let c = self.channel.clone();
        execute(move || c.post(true, &p.key, &p.text)).await
    }
    #[tool(description = "向主人发送简短通知，无需回复。")]
    async fn notify_owner(&self, Parameters(p): Parameters<Post>) -> Result<String, String> {
        let c = self.channel.clone();
        execute(move || c.post(false, &p.key, &p.text)).await
    }
    #[tool(
        description = "领取当前会话最早的一条答复或主动留言，确认前可重读。无新消息时 message 为 null。",
        annotations(read_only_hint = true)
    )]
    async fn poll_answer(&self, Parameters(p): Parameters<Poll>) -> Result<String, String> {
        let seconds = p.wait_seconds.unwrap_or(0);
        if seconds > 20 {
            return Err("单次最多等 20 秒".into());
        }
        let c = self.channel.clone();
        execute(move || c.poll(seconds)).await
    }
    #[tool(description = "仅在已读取并接收该条答复或留言后确认其编号。")]
    async fn ack_message(&self, Parameters(p): Parameters<Ack>) -> Result<String, String> {
        let c = self.channel.clone();
        execute(move || c.ack(&p.id)).await
    }
}

async fn execute(
    f: impl FnOnce() -> Result<Value, String> + Send + 'static,
) -> Result<String, String> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|_| "消息服务异常".to_string())?
        .map(|v| v.to_string())
}

pub async fn serve(channel: Channel) -> Result<(), Box<dyn std::error::Error>> {
    channel.poll(0)?;
    let service = Mailbox {
        channel,
        tool_router: Mailbox::tool_router(),
    }
    .serve(transport::stdio())
    .await?;
    if let QuitReason::JoinError(err) = service.waiting().await? {
        return Err(format!("消息工具退出异常：{err}").into());
    }
    Ok(())
}
