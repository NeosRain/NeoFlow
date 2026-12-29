//! 固定两个回环目标。任务请求不能提供地址、代理、路径或模型别名。
use super::field;
use serde_json::{Value, json};
use std::time::Duration;

#[derive(Clone, Copy)]
pub(super) struct Model {
    id: &'static str,
    pub name: &'static str,
    port: u16,
    alias: &'static str,
}

const MODELS: [Model; 2] = [
    Model {
        id: "9b",
        name: "千问 3.5 · 9B",
        port: 18771,
        alias: "qwen-local",
    },
    Model {
        id: "qwen4",
        name: "千问 4 · 35B",
        port: 18766,
        alias: "qwen4-abliterated",
    },
];

pub(super) fn local(target: &str) -> Option<Model> {
    MODELS.into_iter().find(|m| m.id == target)
}

pub(super) fn snapshot() -> Value {
    let mut models = Vec::new();
    for model in MODELS {
        let online = model.online();
        models.push(json!({"id":model.id,"name":model.name,"port":model.port,"online":online,"installed":online}));
    }
    for (id, name) in [("demo", "离线演练"), ("cc", "CC Desk · 手动交接")] {
        models.push(json!({"id":id,"name":name,"port":null,"online":true,"installed":true}));
    }
    Value::Array(models)
}

pub(super) fn config(timeout: Duration) -> ureq::config::Config {
    ureq::Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .http_status_as_error(false)
        .timeout_connect(Some(Duration::from_millis(250)))
        .timeout_global(Some(timeout))
        .build()
}

impl Model {
    fn request(&self, agent: &ureq::Agent, body: Option<Value>) -> Result<Value, String> {
        #[cfg(not(test))]
        let port = self.port;
        // 单测只能访问测试用例显式建立的临时 HTTP 服务。
        #[cfg(test)]
        let port = super::tests::PORT.get();
        if port == 0 {
            return Err("未启动测试服务".into());
        }
        let base = format!("http://127.0.0.1:{port}/v1");
        let mut response = match body {
            Some(body) => agent
                .post(format!("{base}/chat/completions"))
                .header("Connection", "close")
                .send_json(body),
            None => agent
                .get(format!("{base}/models"))
                .header("Connection", "close")
                .call(),
        }
        .map_err(|_| "本地推理服务连接中断，请检查后重试")?;
        if response.status() != 200 {
            return Err(format!(
                "本地推理服务返回 HTTP {}",
                response.status().as_u16()
            ));
        }
        response
            .body_mut()
            .with_config()
            .limit(1_048_576)
            .read_json()
            .map_err(|_| "本地服务响应无效或过长".into())
    }

    pub fn online(self) -> bool {
        self.request(
            &ureq::Agent::new_with_config(config(Duration::from_millis(1500))),
            None,
        )
        .is_ok_and(|v| {
            v["data"]
                .as_array()
                .is_some_and(|entries| entries.iter().any(|m| m["id"] == self.alias))
        })
    }

    pub fn answer(self, agent: &ureq::Agent, prompt: &str) -> Result<String, String> {
        let response = self.request(
            agent,
            Some(json!({
                "model": self.alias,
                "messages": [{"role": "user", "content": prompt}],
                "temperature": 0.25,
                "max_tokens": 512,
                "stream": false,
                "chat_template_kwargs": {"enable_thinking": false}
            })),
        )?;
        field(
            &response["choices"][0]["message"]["content"],
            32_000,
            "本地答复",
            false,
        )
        .map(str::to_owned)
    }
}
