use neoflow_core::{
    home::Home,
    projects::{self, Board},
};
use serde_json::{Value, json};
use std::fs;

fn change(h: &Home, v: Value) -> Result<Board, Box<dyn std::error::Error>> {
    Ok(projects::edit(
        h,
        Some(projects::load(h)?.revision),
        serde_json::from_value(v)?,
    )?)
}
fn create(name: &str, resources: Value) -> Value {
    json!({"action":"create","name":name,"goal":"收到通知","steps":["构建","验收"],"resources":resources})
}

#[test]
fn 新项目复用同一技能和步骤() {
    // 场景：两次建项引用同一个本地 Skill，工作流和指引可从磁盘重读。
    let tmp = tempfile::tempdir().unwrap();
    let h = Home::new(tmp.path());
    let skill = tmp.path().join("SKILL.md");
    fs::write(&skill, "原始技能").unwrap();
    change(
        &h,
        json!({"action":"resource","name":"审查","kind":"skill","target":skill}),
    )
    .unwrap();
    change(
        &h,
        json!({"action":"template","name":"手机","steps":["构建","验收"],"resources":["r1"]}),
    )
    .unwrap();
    change(&h, create("甲", json!(["r1"]))).unwrap();
    change(&h, create("乙", json!(["r1"]))).unwrap();
    let saved = projects::load(&h).unwrap();
    assert_eq!(saved.resources.len(), 1);
    assert_eq!(saved.templates[0].steps, ["构建", "验收"]);
    for p in saved.projects {
        assert_eq!(p.resources, ["r1"]);
        for name in ["AGENTS.md", "CLAUDE.md"] {
            let text = fs::read_to_string(p.path.join(name)).unwrap();
            assert!(text.contains("SKILL.md") && text.contains("验收"));
            assert!(!text.contains("原始技能"));
        }
    }
    assert_eq!(fs::read_to_string(&skill).unwrap(), "原始技能");
}

#[test]
fn 管理项目只改变登记() {
    // 场景：登记已有目录，合并、恢复、归档和移除都保留用户文件。
    let tmp = tempfile::tempdir().unwrap();
    let h = Home::new(tmp.path());
    let path = tmp.path().join("repo");
    fs::create_dir(&path).unwrap();
    fs::write(path.join("AGENTS.md"), "自有指引").unwrap();
    let mut import = create("甲", json!([]));
    import["path"] = json!(path);
    change(&h, import.clone()).unwrap();
    import["name"] = json!("同一路径");
    assert!(change(&h, import).is_err());
    change(&h, create("乙", json!([]))).unwrap();
    change(&h, json!({"action":"merge","project":"p1","into":"p2"})).unwrap();
    assert_eq!(
        projects::load(&h)
            .unwrap()
            .projects
            .iter()
            .find(|p| p.id == "p1")
            .unwrap()
            .parent
            .as_deref(),
        Some("p2")
    );
    for stage in ["later", "archived"] {
        change(&h, json!({"action":"move","project":"p1","stage":stage})).unwrap();
    }
    change(&h, json!({"action":"remove","project":"p1"})).unwrap();
    assert_eq!(
        fs::read_to_string(path.join("AGENTS.md")).unwrap(),
        "自有指引"
    );
}

#[test]
fn 同一根目录串行借还() {
    // 场景：多个会话抢用同一台设备，重试不重排，旧票不能释放下一位。
    let tmp = tempfile::tempdir().unwrap();
    let h = Home::new(tmp.path());
    change(
        &h,
        json!({"action":"resource","kind":"device","name":"模拟器","target":"Pixel_35"}),
    )
    .unwrap();
    change(&h, create("甲", json!(["r1"]))).unwrap();
    change(&h, create("乙", json!(["r1"]))).unwrap();
    let first = projects::borrow(&h, "p2", "r1", "worker-a").unwrap();
    assert_eq!(first.position, 0);
    let again = projects::borrow(&h, "p2", "r1", "worker-a").unwrap();
    assert_eq!(again.ticket, first.ticket);
    let other = projects::borrow(&h, "p3", "r1", "worker-b").unwrap();
    assert_eq!(other.position, 1);
    assert!(
        change(
            &h,
            json!({"action":"move","project":"p2","stage":"archived"})
        )
        .is_err()
    );
    assert!(projects::release(&h, &first.ticket, "worker-b").is_err());
    projects::release(&h, &first.ticket, "worker-a").unwrap();
    assert!(projects::release(&h, &first.ticket, "worker-a").is_err());
    assert_eq!(
        projects::borrow(&h, "p3", "r1", "worker-b")
            .unwrap()
            .position,
        0
    );
}

#[test]
fn 想法转为项目或待办时只消费一次() {
    // 场景：以想法立项时创建失败，想法保留；并入待办后同一操作不能再次追加。
    let tmp = tempfile::tempdir().unwrap();
    let h = Home::new(tmp.path());
    change(&h, json!({"action":"note","text":"增加组件"})).unwrap();
    let mut input = create("../bad", json!([]));
    input["idea"] = json!("i1");
    assert!(change(&h, input).is_err());
    change(&h, create("甲", json!([]))).unwrap();
    let add = json!({"action":"attach","idea":"i1","project":"p2"});
    change(&h, add.clone()).unwrap();
    assert!(change(&h, add).is_err());
    let board = projects::load(&h).unwrap();
    assert_eq!(board.projects[0].later, "增加组件");
    assert!(board.ideas.is_empty());
}

#[test]
fn 并发借用只有一个使用者() {
    // 场景：不同会话并发申请同一台设备，每个位置只出现一次，队首之外不返回设备目标。
    let tmp = tempfile::tempdir().unwrap();
    let h = Home::new(tmp.path());
    change(
        &h,
        json!({"action":"resource","name":"手机","target":"existing","kind":"device"}),
    )
    .unwrap();
    change(&h, create("项目", json!(["r1"]))).unwrap();
    let mut positions = std::thread::scope(|scope| {
        let jobs = (0..4)
            .map(|n| {
                let home = &h;
                scope.spawn(move || {
                    projects::borrow(home, "p2", "r1", &format!("session-{n}")).unwrap()
                })
            })
            .collect::<Vec<_>>();
        jobs.into_iter()
            .map(|job| {
                let lease = job.join().unwrap();
                assert_eq!(lease.target.is_some(), lease.position == 0);
                lease.position
            })
            .collect::<Vec<_>>()
    });
    positions.sort();
    assert_eq!(positions, [0, 1, 2, 3]);
}

#[test]
fn 排期上限和重复完成受保护() {
    // 场景：两个项目争取同一名额，首项完成时拒绝旧步骤重放，并释放名额。
    let tmp = tempfile::tempdir().unwrap();
    let h = Home::new(tmp.path());
    change(&h, create("甲", json!([]))).unwrap();
    change(&h, create("乙", json!([]))).unwrap();
    change(&h, json!({"action":"limit","limit":1})).unwrap();
    let schedule = |id: &str| change(&h, json!({"action":"move","project":id,"stage":"active"}));
    schedule("p1").unwrap();
    assert!(schedule("p2").is_err());
    let advance = |step: usize| change(&h, json!({"action":"advance","project":"p1","step":step}));
    advance(0).unwrap();
    assert!(advance(0).is_err());
    advance(1).unwrap();
    schedule("p2").unwrap();
    assert!(
        projects::load(&h)
            .unwrap()
            .brief("p1")
            .unwrap()
            .contains("[x] 验收")
    );
}

#[test]
fn 拒绝越界和过期写入() {
    // 场景：越界建项、覆盖已有目录、引用缺失或旧版本提交应失败，原始记录保留。
    let tmp = tempfile::tempdir().unwrap();
    let h = Home::new(tmp.path());
    for name in ["../out", "a/b", "..", "a:b"] {
        assert!(change(&h, create(name, json!([]))).is_err());
    }
    assert!(change(&h, create("甲", json!(["r9"]))).is_err());
    change(&h, create("甲", json!([]))).unwrap();
    assert!(
        projects::edit(
            &h,
            Some(0),
            serde_json::from_value(create("乙", json!([]))).unwrap()
        )
        .is_err()
    );
    assert!(change(&h, create("甲", json!([]))).is_err());
    assert_eq!(projects::load(&h).unwrap().projects.len(), 1);
    assert!(!tmp.path().join("projects/乙").exists());
}

#[test]
fn 一句话开工和排期一起提交() {
    // 场景：从首页设目标，排期成功同步默认验收，满额则不留下半次修改（issue #031）
    let tmp = tempfile::tempdir().unwrap();
    let h = Home::new(tmp.path());
    change(&h, create("甲", json!([]))).unwrap();
    change(&h, create("乙", json!([]))).unwrap();
    change(&h, json!({"action":"limit","limit":1})).unwrap();
    let start =
        |id: &str, goal: &str| change(&h, json!({"action":"start","project":id,"goal":goal}));
    let board = start("p1", "修复重复提醒").unwrap();
    let p = &board.projects[0];
    assert_eq!(p.id, "p1");
    assert_eq!(p.stage, projects::Stage::Active);
    assert_eq!(p.acceptance, "修复重复提醒");
    assert!(start("p2", "不应保存").is_err());
    assert!(start("p1", " ").is_err());
    let saved = projects::load(&h).unwrap();
    assert_eq!(saved.revision, board.revision);
    assert_eq!(saved.projects[1].goal, "收到通知");
    change(&h, json!({"action":"update","project":"p1","goal":"修复重复提醒","acceptance":"一天只响一次","later":"下轮","agent":"AI","blocker":"","steps":["构建","验收"],"resources":[]})).unwrap();
    change(&h, json!({"action":"advance","project":"p1","step":0})).unwrap();
    let board = start("p1", "完成验收").unwrap();
    let p = &board.projects[0];
    assert_eq!(p.acceptance, "一天只响一次");
    assert_eq!(p.goal, "完成验收");
    assert_eq!(p.completed, 1);
    assert_eq!(p.later, "下轮");
    change(
        &h,
        json!({"action":"move","project":"p1","stage":"archived"}),
    )
    .unwrap();
    assert!(start("p1", "恢复").is_err());
}

#[test]
fn 只看登记仓库最近提交() {
    // 场景：已有工程显示本地提交，普通子目录不继承上级仓库，缺失目录独立报错（issue #031）
    let tmp = tempfile::tempdir().unwrap();
    let h = Home::new(tmp.path());
    let board = change(&h, create("甲", json!([]))).unwrap();
    let p = &board.projects[0];
    let git = |args: &[&str]| {
        let result = std::process::Command::new("git")
            .current_dir(&p.path)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", tmp.path().join("no-user-config"))
            .env("GIT_COMMITTER_DATE", "2026-12-31T12:00:00+0800")
            .args([
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.org",
                "-c",
                "core.hooksPath=/dev/null",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(result.status.success(), "{:?}", result.status);
    };
    git(&["init"]);
    assert_eq!(p.latest_commit().unwrap(), None);
    git(&["commit", "--allow-empty", "-m", "第一版"]);
    git(&["commit", "--allow-empty", "-m", "修复提醒"]);
    assert_eq!(
        p.latest_commit().unwrap().as_deref(),
        Some("2026-12-31 修复提醒")
    );
    let dir = p.path.join("子目录");
    fs::create_dir(&dir).unwrap();
    let mut sub = create("乙", json!([]));
    sub["path"] = json!(dir);
    let saved = change(&h, sub).unwrap();
    assert_eq!(saved.projects[0].latest_commit().unwrap(), None);
    fs::remove_dir(&dir).unwrap();
    assert!(saved.projects[0].latest_commit().is_err());
    assert_eq!(
        saved.projects[1].latest_commit().unwrap().as_deref(),
        Some("2026-12-31 修复提醒")
    );
}
