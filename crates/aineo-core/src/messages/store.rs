//! 锁住独立的文件，数据替换不会换掉锁。空轮询不重写消息正文。
use super::{
    Delivery, Home, Kind, Request, SCRIPT_PREFIX, State, Status, Value, digest, validate_source,
};
use crate::{prefs::atomic_write_bytes, registry::checked_child};
use std::{
    collections::{HashMap, HashSet},
    fmt::Display,
    fs::{self, File},
    io::ErrorKind,
    path::{Path, PathBuf},
};

pub(super) fn describe(error: impl Display) -> String {
    error.to_string()
}

pub(super) fn path(root: &Path, name: &str) -> Result<PathBuf, String> {
    let p = root.join(name);
    if checked_child(&p)
        .map_err(describe)?
        .is_some_and(|m| !m.is_file())
    {
        return Err("消息中心数据必须为普通文件".into());
    }
    Ok(p)
}

fn load(path: &Path) -> Result<State, String> {
    match fs::read(path) {
        Ok(bytes) => {
            let mut state: State = serde_json::from_slice(&bytes)
                .map_err(|_| "消息中心记录损坏，请核对备份".to_owned())?;
            // 旧版本只保留完整目标摘要，无法反推曾经使用过哪些别名。
            state.retired_unknown |= !state.retired.is_empty() && state.retired_aliases.is_empty();
            for binding in &mut state.bindings {
                if binding.bound_ms == 0 {
                    binding.bound_ms = binding.bound_at.saturating_mul(1000).saturating_add(999);
                }
            }
            // 升级前已发出的记录必须算作一次；超时后的重试不能再接收无编号回执。
            for e in &mut state.records {
                if e.attempt == 0
                    && !matches!(e.message.delivery, Delivery::Pending | Delivery::None)
                {
                    e.attempt = 1;
                }
            }
            validate(&state)?;
            Ok(state)
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(State::default()),
        Err(e) => Err(describe(e)),
    }
}

/// 不从损坏的历史记录中猜测目标或重置编号。
fn validate(state: &State) -> Result<(), String> {
    let mut aliases = HashSet::new();
    let mut targets = HashMap::new();
    for binding in &state.bindings {
        let key = digest(&binding.route)?;
        if !aliases.insert(binding.route.alias.to_lowercase()) || state.retired.contains(&key) {
            return Err("消息中心绑定记录冲突，请核对备份".into());
        }
        targets.insert(key, &binding.route.alias);
    }
    let mut ids = HashSet::new();
    let mut refs = HashSet::new();
    for entry in &state.records {
        let m = &entry.message;
        let prefix = match m.kind {
            Kind::Ask => 'Q',
            Kind::Notify => 'N',
            Kind::Direct => 'M',
        };
        let n =
            m.id.strip_prefix(prefix)
                .and_then(|v| v.parse::<u64>().ok())
                .ok_or("消息中心编号无效")?;
        let valid_target = if let Some(source) = m.alias.strip_prefix(SCRIPT_PREFIX) {
            validate_source(source)?;
            m.kind == Kind::Notify
                && entry.target == m.alias
                && entry.order == 0
                && m.answer.is_none()
                && matches!(m.status, Status::Pending | Status::Received | Status::Stale)
        } else {
            !entry.target.starts_with(SCRIPT_PREFIX)
                && (matches!(m.status, Status::Received | Status::Stale)
                    || targets.get(&entry.target) == Some(&&m.alias))
        };
        if n == 0
            || n > state.last_id
            || !ids.insert(n)
            || entry.reference.as_ref().is_some_and(|r| !refs.insert(r))
            || (m.delivery == Delivery::Sending) != entry.sending_since.is_some()
            || !valid_target
        {
            return Err("消息中心编号、回执或目标冲突，请核对备份".into());
        }
    }
    Ok(())
}

fn online(path: &Path, now: i64) -> Result<bool, String> {
    let pulse = match fs::read_to_string(path) {
        Ok(s) => s.trim().parse::<i64>().map_err(|_| "消息桥心跳无效")?,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(describe(e)),
    };
    Ok((0..30).contains(&now.saturating_sub(pulse)))
}

pub(super) fn root(home: &Home) -> Result<PathBuf, String> {
    fs::create_dir_all(&home.root).map_err(describe)?;
    dunce::canonicalize(&home.root).map_err(describe)
}

pub(super) fn locked_root(home: &Home, name: &str) -> Result<(PathBuf, File), String> {
    let root = root(home)?;
    let lock = File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path(&root, name)?)
        .map_err(describe)?;
    lock.lock().map_err(describe)?;
    Ok((root, lock))
}

pub(super) fn execute(home: &Home, request: Request) -> Result<Value, String> {
    let (root, _lock) = locked_root(home, "messages.lock")?;
    let db = path(&root, "messages.json")?;
    let mut state = load(&db)?;
    let now_ms = chrono::Utc::now().timestamp_millis();
    let now = now_ms / 1000;
    let mut dirty = false;
    for e in &mut state.records {
        dirty |= e.maintain(now);
    }
    let live = match request {
        Request::Claim => {
            atomic_write_bytes(&path(&root, "messages.pulse")?, now.to_string().as_bytes())
                .map_err(describe)?;
            true
        }
        Request::Overview => online(&path(&root, "messages.pulse")?, now)?,
        _ => false,
    };
    let read_only = matches!(
        request,
        Request::Overview | Request::Poll { .. } | Request::Resolve { .. }
    );
    let claim = matches!(request, Request::Claim);
    let result = state.apply(request, now_ms, live)?;
    if dirty || (!read_only && (!claim || !result["message"].is_null())) {
        let bytes = serde_json::to_vec(&state).map_err(describe)?;
        atomic_write_bytes(&db, &bytes).map_err(describe)?;
    }
    Ok(result)
}
