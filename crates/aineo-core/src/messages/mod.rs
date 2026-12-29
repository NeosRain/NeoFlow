//! 单用户消息中心。QQ 平台连接只在桥内，CLI、桌面和工具通过同一事务共享状态。
use crate::home::Home;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, VecDeque};

mod speech;
pub use speech::speak;
mod progress;
pub use progress::{Progress, Stage, progress, report};
mod store;
#[cfg(test)]
mod tests;

const EXPIRY: i64 = 7 * 24 * 3600;
const SEND_TIMEOUT: i64 = 120;
const MAX_RECORDS: usize = 512;
const MAX_DEDUP: usize = 4096;
const MAX_RETIRED: usize = 32768;
const NATIVE_KEY: &str = "native-question";
// 会话别名禁止斜杠，脚本标识不会和会话别名或路由摘要重叠。
const SCRIPT_PREFIX: &str = "脚本/";

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Request {
    Overview,
    Bind {
        #[serde(flatten)]
        route: Route,
        provider: Provider,
    },
    Unbind {
        #[serde(flatten)]
        route: Route,
    },
    Ask {
        #[serde(flatten)]
        route: Route,
        text: String,
        key: String,
    },
    Notify {
        #[serde(flatten)]
        route: Route,
        text: String,
        key: String,
    },
    ScriptNotify {
        source: String,
        key: String,
        text: String,
    },
    NativeAsk {
        #[serde(flatten)]
        route: Route,
        text: String,
    },
    NativeHold {
        #[serde(flatten)]
        route: Route,
        id: String,
    },
    Poll {
        #[serde(flatten)]
        route: Route,
    },
    Ack {
        #[serde(flatten)]
        route: Route,
        id: String,
    },
    Answer {
        id: String,
        text: String,
        event: Option<String>,
    },
    Direct {
        alias: String,
        session: Option<String>,
        turn: Option<String>,
        text: String,
        event: Option<String>,
    },
    Resolve {
        #[serde(rename = "ref")]
        reference: String,
    },
    Claim,
    Settle {
        id: String,
        attempt: Option<u32>,
        delivery: Delivery,
        #[serde(rename = "ref")]
        reference: Option<String>,
    },
    Retry {
        id: String,
    },
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Provider {
    Claude,
    Codex,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq)]
struct Route {
    alias: String,
    session: String,
    turn: String,
}

#[derive(Serialize, Deserialize)]
struct Binding {
    #[serde(flatten)]
    route: Route,
    provider: Provider,
    bound_at: i64,
    #[serde(default)]
    bound_ms: i64,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Ask,
    Notify,
    Direct,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Status {
    Pending,
    Queued,
    Held,
    Received,
    Stale,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Delivery {
    Pending,
    Sending,
    Sent,
    Failed,
    Unknown,
    None,
}

/// 公开视图不包含 QQ 引用、事件或会话标识。
#[derive(Serialize, Deserialize)]
struct Message {
    id: String,
    alias: String,
    kind: Kind,
    text: String,
    answer: Option<String>,
    status: Status,
    delivery: Delivery,
    created_at: i64,
}

#[derive(Serialize, Deserialize)]
struct Entry {
    message: Message,
    target: String,
    order: u64,
    #[serde(default)]
    attempt: u32,
    sending_since: Option<i64>,
    reference: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Receipt {
    key: String,
    payload: String,
    id: String,
}

#[derive(Serialize, Deserialize, Default)]
struct State {
    last_id: u64,
    queue_order: u64,
    bindings: Vec<Binding>,
    retired: BTreeSet<String>,
    #[serde(default)]
    retired_aliases: BTreeSet<String>,
    #[serde(default)]
    retired_unknown: bool,
    records: Vec<Entry>,
    receipts: VecDeque<Receipt>,
}

fn digest(value: impl Serialize) -> Result<String, String> {
    let data = serde_json::to_vec(&value).map_err(|_| "消息标识无效")?;
    Ok(hex::encode(Sha256::digest(data)))
}

fn alias_digest(alias: &str) -> String {
    hex::encode(Sha256::digest(alias.to_lowercase().as_bytes()))
}

fn validate_tag(s: &str, max: usize) -> Result<(), String> {
    if s.is_empty()
        || s.chars().count() > max
        || s.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(format!("标识必须为 1 到 {max} 个字符，不含空白或控制符"));
    }
    Ok(())
}

fn validate_text(text: &str) -> Result<(), String> {
    if text.trim().is_empty() || text.chars().count() > 2000 || text.contains('\0') {
        return Err("消息正文须为 1 到 2000 个字符".to_owned());
    }
    Ok(())
}

fn validate_source(source: &str) -> Result<(), String> {
    validate_tag(source, 64)?;
    if source.contains(['@', '/', '\\']) {
        return Err("脚本名不能包含 @ 或斜杠".into());
    }
    Ok(())
}

fn native_question(provider: Provider, turn: &str) -> bool {
    provider == Provider::Claude
        && turn.strip_prefix("ccdt-").is_some_and(|digest| {
            digest.len() == 64
                && digest
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
}

impl State {
    fn locate(&self, alias: &str) -> Result<&Binding, String> {
        self.bindings
            .iter()
            .find(|b| b.route.alias == alias)
            .ok_or_else(|| "未绑定此别名".to_owned())
    }

    fn verify(&self, route: &Route) -> Result<String, String> {
        if self.locate(&route.alias)?.route != *route {
            return Err("会话或轮次已变更，请重新选择".into());
        }
        digest(route)
    }

    fn bind(&mut self, route: Route, provider: Provider, now_ms: i64) -> Result<Value, String> {
        validate_tag(&route.alias, 32)?;
        validate_tag(&route.session, 128)?;
        validate_tag(&route.turn, 128)?;
        if route.alias.contains(['@', '/', '\\']) {
            return Err("别名不能包含 @ 或斜杠".into());
        }
        if let Some(old) = self
            .bindings
            .iter()
            .find(|b| b.route.alias.to_lowercase() == route.alias.to_lowercase())
        {
            if old.route == route && old.provider == provider {
                return Ok(json!({"ok":true}));
            }
            return Err("别名已在使用，请先核对并解绑".into());
        }
        if native_question(provider, &route.turn)
            && self
                .bindings
                .iter()
                .any(|b| b.provider == provider && b.route.turn == route.turn)
        {
            return Err("该 CC Desk 问题已有专用会话，请查看待答编号".into());
        }
        if self.bindings.len() >= 64 || self.retired.len() + self.bindings.len() >= MAX_RETIRED {
            return Err("绑定容量已满，请先整理会话".into());
        }
        if self.retired.contains(&digest(&route)?) {
            return Err("旧绑定已失效，请使用新轮次".into());
        }
        self.bindings.push(Binding {
            route,
            provider,
            bound_at: now_ms / 1000,
            bound_ms: now_ms,
        });
        Ok(json!({"ok":true}))
    }

    fn unbind(&mut self, route: Route) -> Result<Value, String> {
        let target = self.verify(&route)?;
        self.bindings.retain(|b| b.route != route);
        for entry in self.records.iter_mut().filter(|e| e.target == target) {
            entry.expire();
        }
        self.retired.insert(target);
        self.retired_aliases.insert(alias_digest(&route.alias));
        Ok(json!({"ok":true}))
    }

    fn next_order(&mut self) -> Result<u64, String> {
        self.queue_order = self.queue_order.checked_add(1).ok_or("消息队列已满")?;
        Ok(self.queue_order)
    }

    fn create(
        &mut self,
        kind: Kind,
        alias: String,
        target: String,
        text: String,
        now: i64,
    ) -> Result<String, String> {
        validate_text(&text)?;
        if self.records.len() >= MAX_RECORDS {
            let reserved = self.reserved_questions()?;
            let index = self
                .records
                .iter()
                .position(|e| {
                    matches!(e.message.status, Status::Received | Status::Stale)
                        && e.message.delivery != Delivery::Sending
                        && !reserved.contains(&e.message.id)
                })
                .ok_or("消息积压，请先处理待回复和待领取消息")?;
            self.records.remove(index);
        }
        self.last_id = self.last_id.checked_add(1).ok_or("消息编号已耗尽")?;
        let prefix = match kind {
            Kind::Ask => "Q",
            Kind::Notify => "N",
            Kind::Direct => "M",
        };
        let id = format!("{prefix}{}", self.last_id);
        let (status, delivery, order) = if kind == Kind::Direct {
            (Status::Queued, Delivery::None, self.next_order()?)
        } else {
            (Status::Pending, Delivery::Pending, 0)
        };
        self.records.push(Entry {
            message: Message {
                id: id.clone(),
                alias,
                kind,
                text,
                answer: None,
                status,
                delivery,
                created_at: now,
            },
            target,
            order,
            attempt: 0,
            sending_since: None,
            reference: None,
        });
        Ok(id)
    }

    fn entry(&mut self, id: &str) -> Result<&mut Entry, String> {
        self.records
            .iter_mut()
            .find(|e| e.message.id == id)
            .ok_or_else(|| "没有这个编号".to_owned())
    }

    fn head(&self, target: &str) -> Option<&Message> {
        self.records
            .iter()
            .filter(|e| e.target == target && e.message.status == Status::Queued)
            .min_by_key(|e| e.order)
            .map(|e| &e.message)
    }

    fn ack(&mut self, route: Route, id: String) -> Result<Value, String> {
        let target = self.verify(&route)?;
        let head = self.head(&target).is_some_and(|m| m.id == id);
        let entry = self.entry(&id)?;
        if entry.target != target
            || entry.message.kind == Kind::Notify
            || (!head && entry.message.status != Status::Received)
        {
            return Err("只能确认此会话队首的待领取消息".into());
        }
        entry.message.status = Status::Received;
        Ok(json!({"id":id}))
    }

    fn answer(&mut self, id: String, text: String) -> Result<String, String> {
        validate_text(&text)?;
        let order = self.next_order()?;
        let entry = self.entry(&id)?;
        let m = &mut entry.message;
        if m.kind != Kind::Ask || m.status != Status::Pending {
            return Err("问题已回答、已失效或编号不是问题".into());
        }
        m.answer = Some(text);
        m.status = Status::Queued;
        if m.delivery == Delivery::Pending {
            m.delivery = Delivery::None;
        }
        entry.order = order;
        Ok(id)
    }

    /// 幂等号和目标内容都匹配才复用。只存摘要，不存平台事件正文。
    fn once(
        &mut self,
        key: Option<String>,
        payload: String,
        apply: impl FnOnce(&mut Self) -> Result<String, String>,
    ) -> Result<Value, String> {
        let Some(key) = key else {
            return Ok(json!({"id":apply(self)?}));
        };
        if let Some(r) = self.receipts.iter().find(|r| r.key == key) {
            if r.payload != payload {
                return Err("重复编号指向不同内容或会话".into());
            }
            return Ok(json!({"id":r.id}));
        }
        let id = apply(self)?;
        if self.receipts.len() >= MAX_DEDUP {
            let reserved = self.reserved_questions()?;
            // 不淘汰仍在等待答复、重试或领取的消息。
            let index = self
                .receipts
                .iter()
                .position(|r| {
                    !reserved.contains(&r.id)
                        && !self.records.iter().any(|e| {
                            e.message.id == r.id
                                && matches!(
                                    e.message.status,
                                    Status::Pending | Status::Queued | Status::Held
                                )
                        })
                })
                .ok_or("消息回执容量已满")?;
            self.receipts.remove(index);
        }
        self.receipts.push_back(Receipt {
            key,
            payload,
            id: id.clone(),
        });
        Ok(json!({"id":id}))
    }

    fn post(
        &mut self,
        kind: Kind,
        route: Route,
        key: String,
        text: String,
        now: i64,
    ) -> Result<Value, String> {
        let target = self.verify(&route)?;
        if native_question(self.locate(&route.alias)?.provider, &route.turn)
            && (kind != Kind::Ask || key != NATIVE_KEY)
        {
            return Err("临时接问仅允许一条原生问题".into());
        }
        validate_tag(&key, 256)?;
        let token = digest(("request", &route, key))?;
        self.once(Some(token), digest((kind, &text))?, |s| {
            s.create(kind, route.alias, target, text, now)
        })
    }

    fn script_notify(
        &mut self,
        source: String,
        key: String,
        text: String,
        now: i64,
    ) -> Result<Value, String> {
        validate_source(&source)?;
        validate_tag(&key, 256)?;
        let token = digest(("script_notify", &source, key))?;
        let name = format!("{SCRIPT_PREFIX}{source}");
        self.once(Some(token), digest((Kind::Notify, &text))?, |s| {
            s.create(Kind::Notify, name.clone(), name, text, now)
        })
    }

    fn claim(&mut self, now: i64) -> Result<Value, String> {
        let entry = self.records.iter_mut().find(|e| {
            e.message.status == Status::Pending && e.message.delivery == Delivery::Pending
        });
        if let Some(e) = entry {
            e.attempt = e.attempt.checked_add(1).ok_or("发送尝试次数已耗尽")?;
            e.message.delivery = Delivery::Sending;
            e.sending_since = Some(now);
            return Ok(json!({"message":e.message,"attempt":e.attempt}));
        }
        Ok(json!({"message":null}))
    }

    fn settle(
        &mut self,
        id: String,
        attempt: Option<u32>,
        delivery: Delivery,
        reference: Option<String>,
    ) -> Result<Value, String> {
        if !matches!(
            delivery,
            Delivery::Sent | Delivery::Failed | Delivery::Unknown
        ) {
            return Err("发送结果无效".into());
        }
        if let Some(r) = &reference {
            validate_tag(r, 256)?;
            if delivery != Delivery::Sent
                || self.records.iter().any(|e| e.reference.as_ref() == Some(r))
            {
                return Err("引用索引无效或重复".into());
            }
        }
        let e = self.entry(&id)?;
        if e.message.delivery != Delivery::Sending {
            return Err("该消息未在发送中".into());
        }
        if attempt.unwrap_or(1) != e.attempt {
            return Err("此回执不属于当前发送尝试".into());
        }
        e.message.delivery = delivery;
        e.sending_since = None;
        e.reference = reference;
        if e.message.kind == Kind::Notify
            && delivery == Delivery::Sent
            && e.message.status == Status::Pending
        {
            e.message.status = Status::Received;
        }
        Ok(json!({"id":id}))
    }

    fn native_id(&self, binding: &Binding) -> Result<Option<&str>, String> {
        if !native_question(binding.provider, &binding.route.turn) {
            return Ok(None);
        }
        let key = digest(("request", &binding.route, NATIVE_KEY))?;
        Ok(self
            .receipts
            .iter()
            .find(|r| r.key == key)
            .map(|r| r.id.as_str()))
    }

    /// 原端已接收但本地尚未解绑时，保留问题及其幂等回执供重启恢复。
    fn reserved_questions(&self) -> Result<BTreeSet<String>, String> {
        let mut ids = BTreeSet::new();
        for b in &self.bindings {
            if let Some(id) = self.native_id(b)? {
                ids.insert(id.to_owned());
            }
        }
        Ok(ids)
    }

    fn native_hold(&mut self, route: Route, id: String) -> Result<Value, String> {
        let target = self.verify(&route)?;
        if self.native_id(self.locate(&route.alias)?)? != Some(&id) {
            return Err("只能暂停本会话的原生问题".into());
        }
        let entry = self.entry(&id)?;
        if entry.target != target
            || entry.message.kind != Kind::Ask
            || !matches!(entry.message.status, Status::Queued | Status::Held)
        {
            return Err("只能暂停已排队的原生答复".into());
        }
        entry.message.status = Status::Held;
        Ok(json!({"id":id}))
    }

    fn overview(&self, online: bool) -> Result<Value, String> {
        let mut bindings = Vec::with_capacity(self.bindings.len());
        for b in &self.bindings {
            let mut row = json!(b);
            row["rebound"] = json!(
                self.retired_unknown
                    || self.retired_aliases.contains(&alias_digest(&b.route.alias))
            );
            row["native_id"] = json!(self.native_id(b)?);
            bindings.push(row);
        }
        let messages: Vec<_> = self.records.iter().rev().map(|e| &e.message).collect();
        Ok(
            json!({"online":online,"bindings":bindings,"messages":messages,
            "retired_aliases":self.retired_aliases,"retired_unknown":self.retired_unknown}),
        )
    }

    fn apply(&mut self, request: Request, now_ms: i64, online: bool) -> Result<Value, String> {
        let now = now_ms / 1000;
        match request {
            Request::Overview => self.overview(online),
            Request::Bind { route, provider } => self.bind(route, provider, now_ms),
            Request::NativeAsk { route, text } => {
                if !native_question(Provider::Claude, &route.turn) {
                    return Err("请核对 CC Desk 原生问题标识".into());
                }
                self.bind(route.clone(), Provider::Claude, now_ms)?;
                self.post(Kind::Ask, route, NATIVE_KEY.into(), text, now)
            }
            Request::NativeHold { route, id } => self.native_hold(route, id),
            Request::Unbind { route } => self.unbind(route),
            Request::Ask { route, text, key } => self.post(Kind::Ask, route, key, text, now),
            Request::Notify { route, text, key } => self.post(Kind::Notify, route, key, text, now),
            Request::ScriptNotify { source, key, text } => {
                self.script_notify(source, key, text, now)
            }
            Request::Poll { route } => Ok(json!({"message":self.head(&self.verify(&route)?)})),
            Request::Ack { route, id } => self.ack(route, id),
            Request::Answer { id, text, event } => {
                self.once(event_key(event)?, digest(("answer", &id, &text))?, |s| {
                    s.answer(id, text)
                })
            }
            Request::Direct {
                alias,
                session,
                turn,
                text,
                event,
            } => {
                let binding = self.locate(&alias)?;
                if native_question(binding.provider, &binding.route.turn) {
                    return Err("临时接问仅支持回答原问题，请按编号回复".into());
                }
                let route = &binding.route;
                if (session.is_some() || turn.is_some())
                    && (session.as_ref() != Some(&route.session)
                        || turn.as_ref() != Some(&route.turn))
                {
                    return Err("直发目标已变更，请重新选择".into());
                }
                let target = self.verify(route)?;
                self.once(event_key(event)?, digest(("direct", route, &text))?, |s| {
                    s.create(Kind::Direct, alias, target, text, now)
                })
            }
            Request::Resolve { reference } => {
                validate_tag(&reference, 256)?;
                let e = self
                    .records
                    .iter()
                    .find(|e| {
                        e.message.kind == Kind::Ask && e.reference.as_ref() == Some(&reference)
                    })
                    .ok_or("未找到引用的问题，请用 Q 编号回答")?;
                Ok(json!({"id":e.message.id}))
            }
            Request::Claim => self.claim(now),
            Request::Settle {
                id,
                attempt,
                delivery,
                reference,
            } => self.settle(id, attempt, delivery, reference),
            Request::Retry { id } => {
                let e = self.entry(&id)?;
                if e.message.status != Status::Pending
                    || !matches!(e.message.delivery, Delivery::Failed | Delivery::Unknown)
                {
                    return Err("只可重试待发送且失败或结果不明的消息".into());
                }
                e.message.delivery = Delivery::Pending;
                Ok(json!({"id":id}))
            }
        }
    }
}

fn event_key(event: Option<String>) -> Result<Option<String>, String> {
    event
        .map(|event| {
            validate_tag(&event, 256)?;
            digest(("event", event))
        })
        .transpose()
}

impl Entry {
    fn expire(&mut self) {
        if matches!(
            self.message.status,
            Status::Pending | Status::Queued | Status::Held
        ) {
            self.message.status = Status::Stale;
            if self.message.delivery == Delivery::Pending {
                self.message.delivery = Delivery::None;
            }
        }
    }

    fn maintain(&mut self, now: i64) -> bool {
        let mut changed = false;
        if self
            .sending_since
            .is_some_and(|ts| now.saturating_sub(ts) >= SEND_TIMEOUT)
        {
            self.sending_since = None;
            self.message.delivery = Delivery::Unknown;
            changed = true;
        }
        if self.message.status == Status::Pending
            && now.saturating_sub(self.message.created_at) >= EXPIRY
        {
            self.expire();
            changed = true;
        }
        changed
    }
}

/// 在当前根目录内原子执行单条消息请求。错误不会回显用户的正文。
pub fn dispatch(home: &Home, request: Value) -> Result<Value, String> {
    let request: Request = serde_json::from_value(request).map_err(|_| "消息操作或字段无效")?;
    store::execute(home, request)
}

/// 主人本机视图。桥的 overview 只读会话，进度格式错误也不阻断问答。
pub fn overview(home: &Home) -> Result<Value, String> {
    let mut data = store::execute(home, Request::Overview)?;
    match progress(home, None, None) {
        Ok(rows) => data["progress"] = json!(rows),
        Err(e) => data["progress_error"] = e.into(),
    }
    Ok(data)
}
