use super::*;

#[derive(Default, Debug, PartialEq)]
struct Fake {
    path: String,
    protocol: Option<Protocol>,
    shortcut: Option<String>,
    legacy: Option<String>,
    read_only: bool,
    locked: bool,
}
impl System for Fake {
    fn path(&self) -> Result<String> {
        Ok(self.path.clone())
    }
    fn set_path(&mut self, value: &str) -> Result<()> {
        self.path = value.into();
        Ok(())
    }
    fn protocol(&self) -> Result<Option<Protocol>> {
        Ok(self.protocol.clone())
    }
    fn set_protocol(&mut self, protocol: Option<&Protocol>) -> Result<()> {
        assert!(!self.read_only, "协议只读");
        self.protocol = protocol.cloned();
        Ok(())
    }
    fn shortcut(&self, name: &str) -> Result<Option<String>> {
        Ok(match name {
            "NeoFlow.lnk" => self.shortcut.clone(),
            "aineo.lnk" => self.legacy.clone(),
            _ => panic!("未知快捷方式"),
        })
    }
    fn set_shortcut(&mut self, name: &str, target: Option<&str>) -> Result<()> {
        if self.locked {
            return Err(invalid(Path::new(name), "无法写入"));
        }
        match name {
            "NeoFlow.lnk" => self.shortcut = target.map(String::from),
            "aineo.lnk" => self.legacy = target.map(String::from),
            _ => panic!("未知快捷方式"),
        }
        Ok(())
    }
}

#[test]
fn 安装写入入口() {
    // 场景：新装时添加用户 PATH、开始菜单和带引号的 aineo 链接命令
    let mut sys = Fake {
        path: r"C:\old".into(),
        ..Fake::default()
    };
    register_with(&mut sys, Path::new(r"D:\my hub")).unwrap();
    assert_eq!(sys.path, r"C:\old;D:\my hub");
    assert_eq!(
        sys.protocol.as_ref().unwrap().name.as_deref(),
        Some("URL:aineo")
    );
    assert_eq!(sys.protocol.as_ref().unwrap().marker.as_deref(), Some(""));
    assert_eq!(
        sys.shortcut.as_deref(),
        Some(r"D:\my hub\neoflow-desktop.exe")
    );
    assert_eq!(
        sys.protocol.as_ref().unwrap().command.as_deref(),
        Some(r#""D:\my hub\neoflow-desktop.exe" "%1""#)
    );
}

#[test]
fn 路径不重复添加() {
    // 场景：忽略大小写和末尾反斜杠，移除时保留相似目录与变量
    assert_eq!(add_path(r"C:\bin;D:\AINEO\", r"d:\aineo"), None);
    assert_eq!(add_path("", r"D:\aineo"), Some(r"D:\aineo".into()));
    assert_eq!(
        remove_path(r"%SDK%;D:\AINEO\;D:\aineo2", r"d:\aineo"),
        Some(r"%SDK%;D:\aineo2".into())
    );
    assert_eq!(remove_path(r"C:\bin", r"D:\aineo"), None);
}

#[test]
fn 链接指向自己() {
    // 场景：已指向自己可在只读时启动，指向其他位置则改写
    let mut sys = Fake {
        protocol: Some(Protocol::new(r#""D:\app.exe" "%1""#.into())),
        read_only: true,
        ..Fake::default()
    };
    ensure_with(&mut sys, Path::new(r"d:\app.exe")).unwrap();
    sys.read_only = false;
    ensure_with(&mut sys, Path::new(r"E:\app.exe")).unwrap();
    assert_eq!(
        sys.protocol.as_ref().unwrap().command.as_deref(),
        Some(r#""E:\app.exe" "%1""#)
    );
}

#[test]
fn 卸载清理入口() {
    // 场景：卸载旧副本保留新副本入口，卸载新副本后只剩原 PATH
    let mut sys = Fake {
        path: r"C:\bin".into(),
        ..Fake::default()
    };
    register_with(&mut sys, Path::new(r"D:\one")).unwrap();
    register_with(&mut sys, Path::new(r"D:\two")).unwrap();
    uninstall_with(&mut sys, Path::new(r"D:\one")).unwrap();
    assert_eq!(sys.path, r"C:\bin;D:\two");
    assert_eq!(sys.shortcut.as_deref(), Some(r"D:\two\neoflow-desktop.exe"));
    assert_eq!(
        sys.protocol.as_ref().unwrap().command.as_deref(),
        Some(r#""D:\two\neoflow-desktop.exe" "%1""#)
    );
    uninstall_with(&mut sys, Path::new(r"D:\two")).unwrap();
    assert_eq!(
        sys,
        Fake {
            path: r"C:\bin".into(),
            ..Fake::default()
        }
    );
}

#[test]
fn 快捷方式失败恢复已有入口() {
    // 场景：创建快捷方式失败，保留旧副本的协议和用户 PATH
    let mut sys = Fake {
        path: r"C:\bin".into(),
        protocol: Some(Protocol::new(r#""C:\old.exe" "%1""#.into())),
        locked: true,
        ..Fake::default()
    };
    assert!(register_with(&mut sys, Path::new(r"D:\one")).is_err());
    assert_eq!(sys.path, r"C:\bin");
    assert_eq!(
        sys.protocol.as_ref().unwrap().command.as_deref(),
        Some(r#""C:\old.exe" "%1""#)
    );
}

#[test]
fn 保留不完整的协议登记() {
    // 场景：旧登记没有打开命令，安装中途失败应原样保留协议名称和标记
    let old = Protocol {
        name: Some("旧名称".into()),
        marker: None,
        command: None,
    };
    let mut sys = Fake {
        protocol: Some(old.clone()),
        locked: true,
        ..Fake::default()
    };
    assert!(register_with(&mut sys, Path::new(r"D:\one")).is_err());
    assert_eq!(sys.protocol, Some(old));
}

#[test]
fn 旧压缩包手动解压仍可设置入口() {
    // 场景：旧版更新器解压后仅有两个旧文件名，显式设置时从现有程序创建新入口。
    let tmp = tempfile::tempdir().unwrap();
    std::fs::write(tmp.path().join("aineo.exe"), "cli").unwrap();
    std::fs::write(tmp.path().join("aineo-desktop.exe"), "desktop").unwrap();
    let mut sys = Fake::default();
    install_with(&mut sys, tmp.path()).unwrap();
    let desktop = tmp.path().join("neoflow-desktop.exe");
    assert_eq!(sys.shortcut.as_deref(), desktop.to_str());
    assert_eq!(std::fs::read_to_string(desktop).unwrap(), "desktop");
    assert_eq!(
        std::fs::read_to_string(tmp.path().join("neoflow.exe")).unwrap(),
        "cli"
    );
    uninstall_with(&mut sys, tmp.path()).unwrap();
    assert_eq!(sys, Fake::default());
}

#[test]
fn 同目录快捷方式升级并保留其他目录快捷方式() {
    // 场景：升级仅替换本目录的旧入口，另一个副本的快捷方式在卸载后仍可用。
    let mut sys = Fake {
        legacy: Some(r"D:\one\aineo-desktop.exe".into()),
        ..Fake::default()
    };
    register_with(&mut sys, Path::new(r"D:\one")).unwrap();
    assert_eq!(sys.shortcut.as_deref(), Some(r"D:\one\neoflow-desktop.exe"));
    assert_eq!(sys.legacy, None);
    sys.legacy = Some(r"E:\two\aineo-desktop.exe".into());
    register_with(&mut sys, Path::new(r"D:\one")).unwrap();
    uninstall_with(&mut sys, Path::new(r"D:\one")).unwrap();
    assert_eq!(sys.shortcut, None);
    assert_eq!(sys.legacy.as_deref(), Some(r"E:\two\aineo-desktop.exe"));
}

#[test]
fn 旧包设置失败时不残留新副本() {
    // 场景：开始菜单无法写入，撤销此次创建的两个新文件，原程序保留。
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    std::fs::write(dir.join("aineo.exe"), "cli").unwrap();
    std::fs::write(dir.join("aineo-desktop.exe"), "desktop").unwrap();
    let mut sys = Fake {
        locked: true,
        ..Fake::default()
    };
    assert!(install_with(&mut sys, dir).is_err());
    assert!(!dir.join("neoflow.exe").exists());
    assert!(!dir.join("neoflow-desktop.exe").exists());
    assert_eq!(
        std::fs::read_to_string(dir.join("aineo.exe")).unwrap(),
        "cli"
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("aineo-desktop.exe")).unwrap(),
        "desktop"
    );
}

#[test]
fn 同名快捷方式属于其他软件时不覆盖() {
    // 场景：开始菜单已有同名快捷方式，目标是其他程序，停止设置并保留旧值。
    let mut sys = Fake {
        shortcut: Some(r"C:\other\editor.exe".into()),
        ..Fake::default()
    };
    assert!(register_with(&mut sys, Path::new(r"D:\one")).is_err());
    assert_eq!(sys.shortcut.as_deref(), Some(r"C:\other\editor.exe"));
    assert_eq!(sys.protocol, None);
    assert!(sys.path.is_empty());
}
