use crate::registry::{Result, checked_child, invalid, io_error};
use std::path::Path;
#[cfg(windows)]
mod windows;

#[cfg(windows)]
pub fn install(dir: &Path) -> Result<()> {
    install_with(&mut windows::Windows, dir)
}
#[cfg(windows)]
pub fn uninstall(dir: &Path) -> Result<()> {
    uninstall_with(&mut windows::Windows, dir)
}
#[cfg(windows)]
pub fn ensure_protocol(exe: &Path) -> Result<()> {
    ensure_with(&mut windows::Windows, exe)
}

#[cfg(test)]
mod tests;

#[derive(Clone, Debug, PartialEq)]
struct Protocol {
    name: Option<String>,
    marker: Option<String>,
    command: Option<String>,
}

impl Protocol {
    fn new(command: String) -> Self {
        Self {
            name: Some("URL:aineo".into()),
            marker: Some(String::new()),
            command: Some(command),
        }
    }

    fn points_to(&self, command: &str) -> bool {
        self.command
            .as_ref()
            .is_some_and(|s| s.to_lowercase() == command.to_lowercase())
    }
}

const SHORTCUT: &str = "NeoFlow.lnk";
const LEGACY: &str = "aineo.lnk";

trait System {
    fn path(&self) -> Result<String>;
    fn set_path(&mut self, value: &str) -> Result<()>;
    fn protocol(&self) -> Result<Option<Protocol>>;
    fn set_protocol(&mut self, protocol: Option<&Protocol>) -> Result<()>;
    fn shortcut(&self, name: &str) -> Result<Option<String>>;
    fn set_shortcut(&mut self, name: &str, target: Option<&str>) -> Result<()>;
}

fn text(path: &Path) -> Result<&str> {
    path.to_str()
        .ok_or_else(|| invalid(path, "NeoFlow 路径无法转换为文本"))
}

fn command(exe: &Path) -> Result<String> {
    Ok(format!(r#""{}" "%1""#, text(exe)?))
}

// 注册表的三个值可能只写入一部分。失败时连同原来缺失的值一起恢复。
fn change_protocol(sys: &mut dyn System, old: Option<&Protocol>, new: String) -> Result<()> {
    if let Err(e) = sys.set_protocol(Some(&Protocol::new(new))) {
        if let Err(undo) = sys.set_protocol(old) {
            return Err(invalid(
                Path::new("aineo"),
                format!("登记链接失败：{e}，恢复失败：{undo}"),
            ));
        }
        return Err(e);
    }
    Ok(())
}

fn ensure_with(sys: &mut dyn System, exe: &Path) -> Result<()> {
    let new = command(exe)?;
    let old = sys.protocol()?;
    if !old.as_ref().is_some_and(|p| p.points_to(&new)) {
        change_protocol(sys, old.as_ref(), new)?;
    }
    Ok(())
}

fn install_with(sys: &mut dyn System, dir: &Path) -> Result<()> {
    // 历史更新器和手动解压的发行包仅提供旧文件名。只在显式 setup 时补齐。
    let dir = crate::registry::canonicalize(dir).map_err(io_error(dir))?;
    let mut created = Vec::new();
    let result = (|| {
        for suffix in [".exe", "-desktop.exe"] {
            let target = dir.join(format!("neoflow{suffix}"));
            if let Some(meta) = checked_child(&target)? {
                if !meta.is_file() || meta.len() == 0 {
                    return Err(invalid(&target, "NeoFlow 程序文件无效"));
                }
                continue;
            }
            let source = dir.join(format!("aineo{suffix}"));
            if !checked_child(&source)?.is_some_and(|m| m.is_file() && m.len() > 0) {
                return Err(invalid(&source, "缺少可用的兼容程序，请重新安装 NeoFlow"));
            }
            let mut input = std::fs::File::open(&source).map_err(io_error(&source))?;
            let mut output = std::fs::File::create_new(&target).map_err(io_error(&target))?;
            created.push(target.clone());
            std::io::copy(&mut input, &mut output).map_err(io_error(&target))?;
        }
        register_with(sys, &dir)
    })();
    if let Err(error) = result {
        let mut errors = vec![error.to_string()];
        for path in created {
            if let Err(e) = std::fs::remove_file(&path) {
                errors.push(format!("清理「{}」失败：{e}", path.display()));
            }
        }
        return Err(invalid(&dir, errors.join("；")));
    }
    Ok(())
}

fn register_with(sys: &mut dyn System, dir: &Path) -> Result<()> {
    let legacy = dir.join("aineo-desktop.exe");
    let exe = dir.join("neoflow-desktop.exe");
    let target = text(&exe)?;
    let legacy_target = text(&legacy)?;
    let dir_name = text(dir)?;
    if dir_name.contains(';') {
        return Err(invalid(dir, "NeoFlow 根目录不能包含 PATH 分隔符"));
    }
    let path = sys.path()?;
    let next = add_path(&path, dir_name);
    let old = sys.protocol()?;
    let new = command(&exe)?;
    let change = !old.as_ref().is_some_and(|p| p.points_to(&new));
    let shortcut = sys.shortcut(SHORTCUT)?;
    if let Some(path) = &shortcut
        && !Path::new(path)
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| {
                name.eq_ignore_ascii_case("neoflow-desktop.exe")
                    || name.eq_ignore_ascii_case("aineo-desktop.exe")
            })
    {
        return Err(invalid(dir, "开始菜单的 NeoFlow 快捷方式已指向其他软件"));
    }
    let replace_legacy = sys
        .shortcut(LEGACY)?
        .is_some_and(|s| same(&s, legacy_target));
    let mut wrote = false;
    let mut wrote_shortcut = false;
    let result: Result<()> = (|| {
        if let Some(value) = &next {
            sys.set_path(value)?;
        }
        if change {
            change_protocol(sys, old.as_ref(), new)?;
            wrote = true;
        }
        if !shortcut.as_ref().is_some_and(|s| same(s, target)) {
            sys.set_shortcut(SHORTCUT, Some(target))?;
            wrote_shortcut = true;
        }
        if replace_legacy {
            sys.set_shortcut(LEGACY, None)?;
        }
        Ok(())
    })();
    if let Err(error) = result {
        let mut errors = vec![format!("安装 NeoFlow 入口失败：{error}")];
        if wrote_shortcut && let Err(e) = sys.set_shortcut(SHORTCUT, shortcut.as_deref()) {
            errors.push(format!("恢复快捷方式失败：{e}"));
        }
        if wrote && let Err(e) = sys.set_protocol(old.as_ref()) {
            errors.push(format!("恢复 aineo 链接失败：{e}"));
        }
        if next.is_some()
            && let Err(e) = sys.set_path(&path)
        {
            errors.push(format!("恢复 PATH 失败：{e}"));
        }
        return Err(invalid(dir, errors.join("；")));
    }
    Ok(())
}

fn uninstall_with(sys: &mut dyn System, dir: &Path) -> Result<()> {
    let exe = dir.join("neoflow-desktop.exe");
    let legacy = dir.join("aineo-desktop.exe");
    let target = text(&exe)?;
    let legacy_target = text(&legacy)?;
    let cmd = command(&exe)?;
    let legacy_cmd = command(&legacy)?;
    let path = (|| {
        if let Some(value) = remove_path(&sys.path()?, text(dir)?) {
            sys.set_path(&value)?;
        }
        Ok(())
    })();
    let protocol = sys.protocol().and_then(|old| {
        if old.is_some_and(|p| p.points_to(&cmd) || p.points_to(&legacy_cmd)) {
            sys.set_protocol(None)?;
        }
        Ok(())
    });
    let mut remove = |name: &str| {
        if sys
            .shortcut(name)?
            .is_some_and(|s| same(&s, target) || same(&s, legacy_target))
        {
            sys.set_shortcut(name, None)?;
        }
        Ok(())
    };
    let errors = [path, protocol, remove(SHORTCUT), remove(LEGACY)]
        .into_iter()
        .filter_map(|r| r.err())
        .map(|e| e.to_string())
        .collect::<Vec<_>>();
    if errors.is_empty() {
        Ok(())
    } else {
        Err(invalid(
            dir,
            format!("清理 NeoFlow 入口失败：{}", errors.join("；")),
        ))
    }
}

fn same(a: &str, b: &str) -> bool {
    a.trim_end_matches('\\').to_lowercase() == b.trim_end_matches('\\').to_lowercase()
}

pub fn add_path(current: &str, dir: &str) -> Option<String> {
    if current.split(';').any(|item| same(item, dir)) {
        return None;
    }
    let separator = if current.is_empty() || current.ends_with(';') {
        ""
    } else {
        ";"
    };
    Some(format!("{current}{separator}{dir}"))
}

pub fn remove_path(current: &str, dir: &str) -> Option<String> {
    let next = current
        .split(';')
        .filter(|item| !same(item, dir))
        .collect::<Vec<_>>()
        .join(";");
    (next != current).then_some(next)
}
