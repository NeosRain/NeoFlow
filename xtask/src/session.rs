//! 跨工作树共享的任务和资源。登记一直保留到 finish，互斥锁随进程退出而释放。
use crate::util::{Res, change_id, flag, main_root, repo_root, value};
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

fn directory(main: &Path, name: &str) -> Res<PathBuf> {
    let mut path = main.to_path_buf();
    for part in ["work", "sessions", name] {
        path.push(part);
        if !path.exists() {
            match fs::create_dir(&path) {
                Err(err) if err.kind() != std::io::ErrorKind::AlreadyExists => {
                    return Err(err.to_string());
                }
                _ => {}
            }
        }
        let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if !meta.is_dir()
            || meta.is_symlink()
            || !path
                .canonicalize()
                .map_err(|e| e.to_string())?
                .starts_with(main.canonicalize().map_err(|e| e.to_string())?)
        {
            return Err(format!("登记目录异常：{}", path.display()));
        }
    }
    Ok(path)
}

pub fn lock(main: &Path, key: &str) -> Res<File> {
    let path = directory(main, "locks")?.join(key);
    let f = File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)
        .map_err(|e| e.to_string())?;
    f.try_lock()
        .map_err(|e| format!("资源 {key} 正忙或不可用：{e}"))?;
    Ok(f)
}

fn scope(main: &Path, id: &str) -> Res<Vec<String>> {
    let file = main.join("openspec/changes").join(id).join("tasks.md");
    let text = fs::read_to_string(&file).map_err(|e| format!("{}：{e}", file.display()))?;
    let mut paths = Vec::new();
    let mut inside = false;
    for raw in text.lines() {
        let line = raw.trim();
        if line.starts_with("## ") {
            inside = line == "## 范围";
            continue;
        }
        if !inside || line.is_empty() {
            continue;
        }
        let item = line
            .strip_prefix("- ")
            .ok_or("范围每行用 - 开头，路径用反引号包裹")?;
        let parts: Vec<_> = item.split('\x60').collect();
        if parts.len() < 3 || parts.len().is_multiple_of(2) {
            return Err(format!("范围需要反引号路径：{line}"));
        }
        for p in parts.iter().skip(1).step_by(2) {
            let mut path = p.trim().replace('\\', "/").to_lowercase();
            if let Some(prefix) = path.strip_suffix("/**") {
                path = prefix.to_owned();
            }
            if path.contains([':', '*', '?', '{', '}'])
                || path.split('/').any(|s| {
                    s.is_empty() || s == "." || s == ".." || s == ".git" || s.ends_with([' ', '.'])
                })
            {
                return Err(format!("请登记仓库内文件或目录：{p}"));
            }
            paths.push(path);
        }
    }
    paths.sort();
    paths.dedup();
    if !(1..=16).contains(&paths.len()) {
        return Err("范围必须含 1 至 16 个路径".into());
    }
    Ok(paths)
}

fn read_rows(main: &Path) -> Res<Vec<(String, String)>> {
    let mut rows = Vec::new();
    for entry in fs::read_dir(directory(main, "active")?).map_err(|e| e.to_string())? {
        let p = entry.map_err(|e| e.to_string())?.path();
        if p.extension().is_none_or(|s| s != "task") {
            continue;
        }
        let id = p
            .file_stem()
            .and_then(|s| s.to_str())
            .ok_or("任务文件名异常")?
            .to_owned();
        let text = fs::read_to_string(p).map_err(|e| e.to_string())?;
        if !matches!(text.lines().next(), Some("main" | "worker")) || text.lines().count() < 2 {
            return Err(format!("登记损坏：{id}"));
        }
        rows.push((id, text));
    }
    rows.sort();
    Ok(rows)
}

pub fn begin(main: &Path, id: &str, host: bool) -> Res {
    let _guard = lock(main, "registry")?;
    let paths = scope(main, id)?;
    let role = if host { "main" } else { "worker" };
    let data = format!("{role}\n{}\n", paths.join("\n"));
    let mut count = 0;
    for (other, text) in read_rows(main)? {
        if other == id {
            if text != data {
                return Err("本任务的角色或范围已变化，先核对旧登记".into());
            }
            println!("沿用登记 {id}");
            return Ok(());
        }
        if text.lines().next() == Some(role) {
            count += 1;
        }
        for p in text.lines().skip(1) {
            if paths.iter().any(|s| {
                s == p || s.starts_with(&format!("{p}/")) || p.starts_with(&format!("{s}/"))
            }) {
                return Err(format!("路径与 {other} 冲突：{p}"));
            }
        }
    }
    if count >= if host { 1 } else { 3 } {
        return Err(format!("{role} 并发名额已满"));
    }
    let dir = directory(main, "active")?;
    let tmp = dir.join(format!("{id}.{}.tmp", std::process::id()));
    fs::write(&tmp, data).map_err(|e| e.to_string())?;
    fs::rename(tmp, dir.join(format!("{id}.task"))).map_err(|e| e.to_string())?;
    println!("已登记 {id} {role} {}", paths.join(", "));
    Ok(())
}

pub fn finish(main: &Path, id: &str, evidence: &str, optional: bool) -> Res {
    if evidence.trim().is_empty() || evidence.contains(['\r', '\n']) {
        return Err("需要单行验证证据".into());
    }
    let _guard = lock(main, "registry")?;
    let path = directory(main, "active")?.join(format!("{id}.task"));
    if optional && !path.try_exists().map_err(|e| e.to_string())? {
        return Ok(());
    }
    let text = fs::read_to_string(&path).map_err(|e| format!("未找到登记 {id}：{e}"))?;
    let mut file = File::options()
        .append(true)
        .create(true)
        .open(directory(main, "history")?.join("finished.log"))
        .map_err(|e| e.to_string())?;
    writeln!(
        file,
        "{} {id} {} {evidence}",
        crate::util::now(main)?.stamp,
        text.replace('\n', " ")
    )
    .map_err(|e| e.to_string())?;
    file.sync_data().map_err(|e| e.to_string())?;
    fs::remove_file(path).map_err(|e| e.to_string())?;
    println!("已释放 {id}");
    Ok(())
}

fn recall(main: &Path, words: &[String]) -> Res {
    if words.is_empty() {
        return Err("请提供检索词".into());
    }
    let docs = main.join("docs");
    let mut files = Vec::new();
    let logs = docs.join("logs");
    if logs.is_dir() {
        for item in fs::read_dir(logs).map_err(|e| e.to_string())? {
            let ent = item.map_err(|e| e.to_string())?;
            if ent.file_type().map_err(|e| e.to_string())?.is_file()
                && ent.path().extension().is_some_and(|e| e == "md")
            {
                files.push(ent.path())
            }
        }
    }
    files.sort();
    files.push(docs.join("BUGS.md"));
    let mut hits = 0;
    for path in files.into_iter().rev() {
        if path.is_symlink()
            || !path.is_file()
            || !path
                .canonicalize()
                .map_err(|e| e.to_string())?
                .starts_with(main.canonicalize().map_err(|e| e.to_string())?)
        {
            continue;
        }
        let data = fs::read_to_string(&path).map_err(|e| e.to_string())?;
        for (i, line) in data.lines().enumerate() {
            if words
                .iter()
                .any(|word| line.to_lowercase().contains(&word.to_lowercase()))
            {
                println!(
                    "{}:{} {}",
                    path.strip_prefix(main)
                        .map_err(|e| e.to_string())?
                        .display(),
                    i + 1,
                    line.chars().take(240).collect::<String>()
                );
                hits += 1;
                if hits >= 20 {
                    return Ok(());
                }
            }
        }
    }
    Ok(())
}

pub fn run(op: &str, args: &[String]) -> Res {
    let main = main_root(&repo_root()?)?;
    match op {
        "begin" => begin(&main, &change_id(args)?, flag(args, "--main")),
        "finish" => {
            let id = change_id(args)?;
            let _dispatch = lock(&main, &format!("dispatch-{id}"))?;
            crate::dispatch::ensure_idle(&main, &id)?;
            finish(
                &main,
                &change_id(args)?,
                &value(args, "--evidence").ok_or("缺 --evidence")?,
                false,
            )
        }
        "active" => {
            let _guard = lock(&main, "registry")?;
            let rows = read_rows(&main)?;
            println!("进行中 {}/4", rows.len());
            for (id, text) in rows {
                println!("{id} {}", text.replace('\n', " "))
            }
            Ok(())
        }
        "recall" => recall(&main, args),
        _ => Err("未知工作流操作".into()),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn 门禁互斥且句柄释放后可再用() {
        // 场景：两个工作树争用同一个门禁，释放后才可重新取得。
        let root = std::env::temp_dir().join(format!("neo-lock-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        let guard = super::lock(&root, "heavy-work").unwrap();
        assert!(super::lock(&root, "heavy-work").is_err());
        drop(guard);
        assert!(super::lock(&root, "heavy-work").is_ok());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
