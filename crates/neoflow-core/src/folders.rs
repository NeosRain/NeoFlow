//! 「我的软件」的项目文件夹。只保存软件 ID，扫描暂时缺失时也保留归属。
use crate::{
    home::Home,
    id::is_valid_id,
    prefs::atomic_write,
    registry::{Result, checked_child, invalid, io_error},
};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, fs, path::Path};

const FILE: &str = "library-folders.json";

#[derive(Debug, Serialize, Deserialize)]
pub struct Folder {
    pub name: String,
    pub apps: Vec<String>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Edit {
    Save {
        original: Option<String>,
        name: String,
        apps: Vec<String>,
    },
    Move {
        id: String,
        target: Option<String>,
    },
    Remove {
        name: String,
    },
}

fn validate(path: &Path, folders: &[Folder]) -> Result<()> {
    let mut names = HashSet::new();
    let mut members = HashSet::new();
    for folder in folders {
        let name = &folder.name;
        if name.is_empty() || name.trim() != name || name.chars().any(char::is_control) {
            return Err(invalid(path, "请填写有效的文件夹名称"));
        }
        if !names.insert(name) {
            return Err(invalid(path, format!("文件夹「{name}」已存在")));
        }
        for id in &folder.apps {
            if !is_valid_id(id) || !members.insert(id) {
                return Err(invalid(
                    path,
                    format!("文件夹「{name}」中的软件 ID「{id}」无效或重复"),
                ));
            }
        }
    }
    Ok(())
}

pub fn load(home: &Home) -> Result<Vec<Folder>> {
    if !home.root.try_exists().map_err(io_error(&home.root))? {
        return Ok(Vec::new());
    }
    let root = dunce::canonicalize(&home.root).map_err(io_error(&home.root))?;
    read(&root.join(FILE))
}

fn read(path: &Path) -> Result<Vec<Folder>> {
    if checked_child(path)?.is_none() {
        return Ok(Vec::new());
    }
    let bytes = fs::read(path).map_err(io_error(path))?;
    let folders: Vec<Folder> = serde_json::from_slice(&bytes)
        .map_err(|e| invalid(path, format!("项目文件夹格式错误：{e}")))?;
    validate(path, &folders)?;
    Ok(folders)
}

fn index(path: &Path, folders: &[Folder], name: &str) -> Result<usize> {
    folders
        .iter()
        .position(|folder| folder.name == name)
        .ok_or_else(|| invalid(path, format!("文件夹「{name}」不存在")))
}

pub fn edit(home: &Home, change: Edit) -> Result<Vec<Folder>> {
    fs::create_dir_all(&home.root).map_err(io_error(&home.root))?;
    let root = dunce::canonicalize(&home.root).map_err(io_error(&home.root))?;
    let lock = root.join("library-folders.lock");
    checked_child(&lock)?;
    let guard = fs::File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&lock)
        .map_err(io_error(&lock))?;
    guard.lock().map_err(io_error(&lock))?;
    let path = root.join(FILE);
    let mut folders = read(&path)?;
    match change {
        Edit::Save {
            original,
            name,
            apps,
        } => {
            for folder in &mut folders {
                folder.apps.retain(|id| !apps.contains(id));
            }
            let folder = Folder {
                name: name.trim().into(),
                apps,
            };
            if let Some(old) = original {
                let position = index(&path, &folders, &old)?;
                folders[position] = folder;
            } else {
                folders.push(folder);
            }
        }
        Edit::Move { id, target } => {
            for folder in &mut folders {
                folder.apps.retain(|member| member != &id);
            }
            if let Some(name) = target {
                let position = index(&path, &folders, &name)?;
                folders[position].apps.push(id);
            }
        }
        Edit::Remove { name } => {
            let position = index(&path, &folders, &name)?;
            folders.remove(position);
        }
    }
    validate(&path, &folders)?;
    let text = serde_json::to_string_pretty(&folders)
        .map_err(|e| invalid(&path, format!("无法保存项目文件夹：{e}")))?;
    atomic_write(&path, &text)?;
    Ok(folders)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{fixtures, registry};
    use std::fs;

    fn library() -> (tempfile::TempDir, Home) {
        let (tmp, home, _) = fixtures::app("");
        let other = home.apps_dir().join("notes");
        fs::create_dir(&other).unwrap();
        fs::write(
            other.join("aineo.toml"),
            fixtures::BASE.replace("demo", "notes"),
        )
        .unwrap();
        registry::set_category(&home, "demo", Some("开发".into())).unwrap();
        registry::set_category(&home, "notes", Some("媒体".into())).unwrap();
        (tmp, home)
    }

    fn save(original: Option<&str>, name: &str, ids: &[&str]) -> Edit {
        Edit::Save {
            original: original.map(String::from),
            name: name.into(),
            apps: ids.iter().map(|id| String::from(*id)).collect(),
        }
    }

    #[test]
    fn 跨分类批量收纳后可重新读取() {
        // 场景：旧根目录首次建文件夹，勾选两个不同主分类的软件，重读保留归属和原清单。
        let (_tmp, home) = library();
        assert!(load(&home).unwrap().is_empty());
        let file = home.apps_dir().join("demo/aineo.toml");
        let original = fs::read(&file).unwrap();
        edit(&home, save(None, "  创作  ", &["demo", "notes"])).unwrap();
        let folders = load(&home).unwrap();
        assert_eq!(folders.len(), 1);
        assert_eq!(folders[0].name, "创作");
        assert_eq!(folders[0].apps, ["demo", "notes"]);
        assert_eq!(fs::read(file).unwrap(), original);
        assert_eq!(
            registry::info(&home, "notes")
                .unwrap()
                .manifest
                .category
                .as_deref(),
            Some("媒体")
        );
    }

    #[test]
    fn 改名和移动保持唯一归属() {
        // 场景：建空文件夹再改名和勾选其他文件夹中的软件，随后单独移动，各软件只出现一次。
        let (_tmp, home) = library();
        edit(&home, save(None, "创作", &["demo", "notes"])).unwrap();
        edit(&home, save(None, "临时", &[])).unwrap();
        let updated = edit(&home, save(Some("临时"), "学习", &["demo"])).unwrap();
        assert_eq!(updated[0].apps, ["notes"]);
        assert_eq!(updated[1].name, "学习");
        assert_eq!(updated[1].apps, ["demo"]);
        edit(
            &home,
            Edit::Move {
                id: "notes".into(),
                target: Some("学习".into()),
            },
        )
        .unwrap();
        let folders = load(&home).unwrap();
        assert!(folders[0].apps.is_empty());
        assert_eq!(folders[1].apps, ["demo", "notes"]);
    }

    #[test]
    fn 移出和删除文件夹保留软件() {
        // 场景：移出一项再删除整个文件夹，两个软件仍可从原路径读取。
        let (_tmp, home) = library();
        edit(&home, save(None, "创作", &["demo", "notes"])).unwrap();
        let updated = edit(
            &home,
            Edit::Move {
                id: "notes".into(),
                target: None,
            },
        )
        .unwrap();
        assert_eq!(updated[0].apps, ["demo"]);
        edit(
            &home,
            Edit::Remove {
                name: "创作".into(),
            },
        )
        .unwrap();
        assert!(load(&home).unwrap().is_empty());
        assert_eq!(
            registry::info(&home, "demo").unwrap().manifest.run.program,
            "demo.exe"
        );
        assert_eq!(
            registry::info(&home, "notes").unwrap().manifest.run.program,
            "notes.exe"
        );
    }

    #[test]
    fn 无效修改保留已保存的文件夹() {
        // 场景：空名、重名、目标已失效或成员 ID 无效，保存失败后保留原文件夹。
        let (_tmp, home) = library();
        edit(&home, save(None, "创作", &["demo"])).unwrap();
        for change in [
            save(None, " ", &[]),
            save(None, " 创作 ", &["notes"]),
            save(Some("已删除"), "临时", &[]),
            save(Some("创作"), "改名", &["../other"]),
            save(None, "临时", &["demo", "demo"]),
            Edit::Move {
                id: "demo".into(),
                target: Some("已删除".into()),
            },
        ] {
            assert!(edit(&home, change).is_err());
            let folders = load(&home).unwrap();
            assert_eq!(folders.len(), 1);
            assert_eq!(folders[0].name, "创作");
            assert_eq!(folders[0].apps, ["demo"]);
        }
    }

    #[test]
    fn 损坏的文件夹数据禁止覆盖() {
        // 场景：文件夹数据损坏时，读取和修改均提示错误，原数据可恢复，软件仍能列出。
        let (_tmp, home) = library();
        let path = home.root.join("library-folders.json");
        fs::write(&path, "[{").unwrap();
        assert!(load(&home).is_err());
        assert!(edit(&home, save(None, "新建", &[])).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "[{");
        assert_eq!(registry::scan(&home).apps.len(), 2);
    }
}
