//! 每次事务持有短期数据锁。worker 另持一把跨进程锁，网络等待期间仍可查询和取消。
use super::{Home, State};
use crate::{prefs::atomic_write_bytes, registry::checked_child};
use std::{
    collections::{BTreeMap, HashSet},
    fmt::Display,
    fs::{self, File, TryLockError},
    path::{Path, PathBuf},
};

pub(super) fn describe(error: impl Display) -> String {
    error.to_string()
}

pub(super) fn directory(home: &Home) -> Result<PathBuf, String> {
    fs::create_dir_all(&home.root).map_err(describe)?;
    let dir = dunce::canonicalize(&home.root)
        .map_err(describe)?
        .join("desk");
    if checked_child(&dir).map_err(describe)?.is_none() {
        fs::create_dir_all(&dir).map_err(describe)?;
    }
    if !checked_child(&dir)
        .map_err(describe)?
        .is_some_and(|m| m.is_dir())
    {
        return Err("工作台目录无效".into());
    }
    Ok(dir)
}

pub(super) fn file(dir: &Path, name: &str) -> Result<PathBuf, String> {
    checked_child(dir).map_err(describe)?;
    let path = dir.join(name);
    if checked_child(&path)
        .map_err(describe)?
        .is_some_and(|m| !m.is_file())
    {
        return Err("工作台数据必须是普通文件".into());
    }
    Ok(path)
}

fn lock_file(dir: &Path, name: &str) -> Result<File, String> {
    File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(file(dir, name)?)
        .map_err(describe)
}

pub(super) struct Transaction {
    _lock: File,
    path: PathBuf,
    pub state: State,
}

impl Transaction {
    pub fn open(dir: &Path) -> Result<Self, String> {
        let lock = lock_file(dir, "tasks.lock")?;
        lock.lock().map_err(describe)?;
        let path = file(dir, "tasks.json")?;
        let state = match fs::read(&path) {
            Ok(bytes) => {
                let state: State = serde_json::from_slice(&bytes).map_err(|e| {
                    format!(
                        "工作台记录格式错误，请先核对备份（第 {} 行，第 {} 列）",
                        e.line(),
                        e.column()
                    )
                })?;
                let mut ids = HashSet::new();
                let mut keys = HashSet::new();
                if state.limit > 1000
                    || state.tasks.iter().any(|t| {
                        t.id.len() != 16
                            || !t.id.bytes().all(|b| b.is_ascii_hexdigit())
                            || !ids.insert(&t.id)
                            || !keys.insert(&t.dedup)
                    })
                {
                    return Err("工作台记录编号或额度无效，请先核对备份".into());
                }
                state
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => State {
                limit: 20,
                usage: BTreeMap::new(),
                tasks: Vec::new(),
            },
            Err(e) => return Err(describe(e)),
        };
        Ok(Self {
            _lock: lock,
            path,
            state,
        })
    }

    pub fn save(&self) -> Result<(), String> {
        let bytes = serde_json::to_vec(&self.state).map_err(describe)?;
        atomic_write_bytes(&self.path, &bytes).map_err(describe)
    }

    /// 只在数据锁内尝试获得队列所有权。成功意味着没有活着的 worker，
    /// 任何遗留请求都可能已经计费，必须交由用户决定是否重试。
    pub fn claim(&mut self, dir: &Path) -> Result<Option<File>, String> {
        let worker = lock_file(dir, "queue.lock")?;
        match worker.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => return Ok(None),
            Err(TryLockError::Error(e)) => return Err(describe(e)),
        }
        let mut dirty = false;
        for task in self.state.tasks.iter_mut().filter(|t| t.active()) {
            task.fail("上次退出时任务中断，请核对后重试".into());
            dirty = true;
        }
        if dirty {
            self.save()?;
        }
        Ok(Some(worker))
    }
}
