use super::{Kind, Stage, line, store::Store};
use crate::{
    activity,
    home::Home,
    registry::{Result, invalid},
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
pub struct Ticket {
    pub ticket: String,
    pub project: String,
    pub resource: String,
    pub owner: String,
}
#[derive(Debug, Serialize)]
pub struct Lease {
    pub ticket: String,
    pub position: usize,
    pub target: Option<String>,
}

pub fn borrow(home: &Home, project: &str, resource: &str, owner: &str) -> Result<Lease> {
    line(&home.root, owner, 120)?;
    let mut store = Store::open(home, None)?;
    let board = &mut store.board;
    let i = board.index(&home.root, project)?;
    if matches!(board.projects[i].stage, Stage::Archived | Stage::Done)
        || !board.uses(project, resource)
    {
        return Err(invalid(&home.root, "请先将设备关联到可用的项目"));
    }
    let device = board
        .resources
        .iter()
        .find(|r| r.id == resource && r.kind == Kind::Device)
        .ok_or_else(|| invalid(&home.root, "请选择已登记的设备"))?;
    let target = device.target.clone();
    // 整个根目录共用一个槽位。同一会话轮询已有票据时不改变次序或修订号。
    if let Some((position, t)) = board
        .queue
        .iter()
        .enumerate()
        .find(|(_, t)| t.owner == owner)
    {
        if t.project != project || t.resource != resource {
            return Err(invalid(&home.root, "该会话已经申请了其他设备或项目"));
        }
        return Ok(Lease {
            ticket: t.ticket.clone(),
            position,
            target: (position == 0).then_some(target),
        });
    }
    let ticket = board.allocate("q");
    let position = board.queue.len();
    board.queue.push(Ticket {
        ticket: ticket.clone(),
        project: project.into(),
        resource: resource.into(),
        owner: owner.into(),
    });
    activity::record_result(home, "neoflow", "borrow_device", store.commit(None))?;
    Ok(Lease {
        ticket,
        position,
        target: (position == 0).then_some(target),
    })
}

pub fn release(home: &Home, ticket: &str, owner: &str) -> Result<()> {
    let mut store = Store::open(home, None)?;
    let index = store
        .board
        .queue
        .iter()
        .position(|t| t.ticket == ticket && t.owner == owner)
        .ok_or_else(|| invalid(&home.root, "票据不存在或会话不匹配，请刷新队列"))?;
    store.board.queue.remove(index);
    activity::record_result(home, "neoflow", "release_device", store.commit(None))
}
