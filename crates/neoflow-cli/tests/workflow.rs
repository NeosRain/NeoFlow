//! 每个测试建独立 Git 仓库，覆盖实际的 neoflow dev 命令和跨树登记。
use std::fs;
use std::path::PathBuf;
use std::process::Command;

struct Repo(PathBuf);
impl Repo {
    fn new(case: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "neo-{}-{case}-{:?}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&path).unwrap();
        let repo = Self(path);
        repo.git(&["init", "-q", "-b", "main"]);
        repo.git(&[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=dev@example.invalid",
            "commit",
            "--allow-empty",
            "-m",
            "init",
        ]);
        repo
    }
    fn git(&self, args: &[&str]) {
        assert!(
            Command::new("git")
                .current_dir(&self.0)
                .args(args)
                .status()
                .unwrap()
                .success()
        );
    }
    fn task(&self, args: &[&str], pass: bool) -> String {
        let r = Command::new(env!("CARGO_BIN_EXE_neoflow"))
            .arg("dev")
            .current_dir(&self.0)
            .args(args)
            .output()
            .unwrap();
        assert_eq!(
            r.status.success(),
            pass,
            "{args:?} {}",
            String::from_utf8_lossy(&r.stderr)
        );
        String::from_utf8(r.stdout).unwrap()
    }
    fn spec(&self, id: &str, scope: &str) {
        let dir = self.0.join("openspec/changes").join(id);
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("tasks.md"),
            format!("## 范围\n- \x60{scope}\x60\n## 验收\n- 测试\n"),
        )
        .unwrap();
    }
}
impl Drop for Repo {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn 跨树冲突和证据释放() {
    // 场景：同一任务可续接，其他工作树不能抢文件，只有登记释放后才可开工。
    let repo = Repo::new("scope");
    repo.spec("first", "apps/client");
    repo.spec("second", "APPS/client/a.txt");
    repo.spec("escape", "../x");
    repo.spec("unsafe", "A:/code");
    repo.spec("bracket", "ui/[id].vue");
    repo.task(&["begin", "first"], true);
    repo.task(&["begin", "first"], true);
    repo.task(&["begin", "escape"], false);
    repo.task(&["begin", "unsafe"], false);
    repo.task(&["begin", "bracket"], true);
    repo.git(&["worktree", "add", "-q", "-b", "ai/other", "tree"]);
    let tree = Repo(repo.0.join("tree"));
    assert!(tree.task(&["active"], true).contains("first"));
    tree.task(&["begin", "second"], false);
    repo.task(&["finish", "first"], false);
    let run = repo.0.join("work/ai-runs/first/001");
    fs::create_dir_all(&run).unwrap();
    fs::write(run.join("status.txt"), "running pid=123").unwrap();
    repo.task(&["finish", "first", "--evidence", "premature"], false);
    fs::write(run.join("status.txt"), "finished exit=0").unwrap();
    repo.task(
        &["finish", "first", "--evidence", "cargo test passed"],
        true,
    );
    tree.task(&["begin", "second"], true);
    assert!(!repo.task(&["active"], true).contains("first"));
}

#[test]
fn 三个派单与一个主会话() {
    // 场景：已开三单时拒绝第四单，仍保留一个主会话。
    let repo = Repo::new("slots");
    for id in ["one", "two", "three", "four", "host", "another"] {
        repo.spec(id, id);
    }
    for id in ["one", "two", "three"] {
        repo.task(&["begin", id], true);
    }
    repo.task(&["begin", "four"], false);
    repo.task(&["begin", "host", "--main"], true);
    repo.task(&["begin", "another", "--main"], false);
    repo.spec("one", "changed");
    repo.task(&["begin", "one"], false);
}

#[test]
fn 召回只列问题和日志() {
    // 场景：日志、问题和私有目录都有同一关键词，仅显示前两处匹配行。
    let repo = Repo::new("recall");
    fs::create_dir_all(repo.0.join("docs/logs")).unwrap();
    fs::write(repo.0.join("docs/logs/day.md"), "回归测试\n无关").unwrap();
    fs::write(repo.0.join("docs/BUGS.md"), "回归索引").unwrap();
    fs::write(repo.0.join("docs/other.md"), "回归私有").unwrap();
    let got = repo.task(&["recall", "回归"], true);
    assert!(got.contains("回归测试") && got.contains("回归索引"));
    assert!(!got.contains("私有") && !got.contains("无关"));
}
