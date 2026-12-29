//! Windows 上 shutdown 不能可靠地唤醒正在等待响应的 read。仅给 ureq 的 TCP
//! 传输层增加取消检查点，保留原连接、原全局超时，不重试或重发 HTTP 请求。
use super::{Task, store::Transaction};
use std::{
    io,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use ureq::{
    Agent, Error, Timeout,
    unversioned::{
        resolver::DefaultResolver,
        transport::{
            Buffers, ConnectionDetails, Connector, NextTimeout, TcpConnector, Transport, time,
        },
    },
};

const INTERVAL: Duration = Duration::from_millis(200);

pub(super) fn agent(dir: &Path, task: &Task, name: &'static str) -> Agent {
    let config = super::models::config(Duration::from_secs(120));
    let check = Check {
        dir: dir.to_owned(),
        id: task.id.clone(),
        attempt: task.attempt,
        name,
    };
    Agent::with_parts(
        config,
        ().chain(TcpConnector::default()).chain(check),
        DefaultResolver::default(),
    )
}

#[derive(Clone, Debug)]
struct Check {
    name: &'static str,
    dir: PathBuf,
    id: String,
    attempt: u32,
}

impl Check {
    // 仅当推理 TCP 已建立才扣费，先持久化再发送。发送后断线仍保留用量。
    fn charge(&self) -> Result<(), String> {
        let mut tx = Transaction::open(&self.dir)?;
        let row = tx.state.find(&self.id)?;
        let day = tx.state.available(&row.target)?;
        if row.status != "running" || row.attempt != self.attempt {
            return Err("已取消".into());
        }
        tx.state
            .find_mut(&self.id)?
            .set("running", &format!("{} 推理中", self.name));
        *tx.state.usage.entry(day).or_default() += 1;
        tx.save()
    }

    fn active(&self) -> Result<(), Error> {
        let tx = Transaction::open(&self.dir).map_err(io::Error::other)?;
        let row = tx.state.find(&self.id).map_err(io::Error::other)?;
        if row.status != "running" || row.attempt != self.attempt {
            return Err(io::Error::new(io::ErrorKind::ConnectionAborted, "已取消").into());
        }
        Ok(())
    }
}

impl<T: Transport> Connector<T> for Check {
    type Out = Checked<T>;
    fn connect(
        &self,
        _: &ConnectionDetails,
        transport: Option<T>,
    ) -> Result<Option<Self::Out>, Error> {
        if transport.is_some() {
            self.charge().map_err(io::Error::other)?;
        }
        Ok(transport.map(|inner| Checked {
            inner,
            check: self.clone(),
            last: Instant::now(),
        }))
    }
}

#[derive(Debug)]
struct Checked<T> {
    inner: T,
    check: Check,
    last: Instant,
}

impl<T: Transport> Transport for Checked<T> {
    fn buffers(&mut self) -> &mut dyn Buffers {
        self.inner.buffers()
    }
    fn is_open(&mut self) -> bool {
        self.inner.is_open()
    }
    fn transmit_output(&mut self, amount: usize, timeout: NextTimeout) -> Result<(), Error> {
        self.inner.transmit_output(amount, timeout)
    }
    fn await_input(&mut self, mut timeout: NextTimeout) -> Result<bool, Error> {
        timeout.per_read = Some(INTERVAL.into());
        let started = Instant::now();
        let budget = timeout.after;
        loop {
            if self.last.elapsed() >= INTERVAL {
                self.check.active()?;
                self.last = Instant::now();
            }
            if let time::Duration::Exact(limit) = budget {
                timeout.after = limit.saturating_sub(started.elapsed()).into();
            }
            match self.inner.await_input(timeout) {
                Err(Error::Timeout(Timeout::PerRead)) => continue,
                other => return other,
            }
        }
    }
}
