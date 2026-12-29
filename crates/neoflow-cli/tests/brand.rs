use std::{fs, process::Command};

#[test]
fn 新旧命令版本和帮助一致() {
    // 场景：历史 CLI 与新入口都显示 NeoFlow 品牌和新命令用法。
    let tmp = tempfile::tempdir().unwrap();
    for exe in [env!("CARGO_BIN_EXE_aineo"), env!("CARGO_BIN_EXE_neoflow")] {
        for flag in ["version", "--version", "--help"] {
            let output = Command::new(exe)
                .arg(flag)
                .env("NEOFLOW_HOME", tmp.path())
                .output()
                .unwrap();
            assert!(output.status.success(), "{output:?}");
            let text = String::from_utf8(output.stdout).unwrap();
            if flag == "--help" {
                assert!(
                    text.contains("NeoFlow") && text.contains("neoflow ["),
                    "{text}"
                );
            } else {
                assert_eq!(text.trim(), "NeoFlow 0.1.0");
            }
        }
    }
}

#[test]
fn 新变量优先且兼容旧清单() {
    // 场景：两处都有旧格式登记时优先使用新变量，只设置旧变量仍可管理原软件。
    let tmp = tempfile::tempdir().unwrap();
    for id in ["old", "new"] {
        let app = tmp.path().join(id).join("apps").join(id);
        fs::create_dir_all(&app).unwrap();
        fs::write(app.join("aineo.toml"), format!("id='{id}'\nname='demo'\n[run]\nprogram='demo.exe'\ncwd='app'\n[source]\nkind='copy'\n")).unwrap();
    }
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_aineo"));
    cmd.args(["list", "--json"])
        .env("AINEO_HOME", tmp.path().join("old"))
        .env_remove("NEOFLOW_HOME");
    let listed = |cmd: &mut Command| {
        let out = cmd.output().unwrap();
        assert!(out.status.success(), "{out:?}");
        serde_json::from_slice::<serde_json::Value>(&out.stdout).unwrap()["apps"][0]["id"].clone()
    };
    assert_eq!(listed(&mut cmd), "old");
    assert_eq!(
        listed(cmd.env("NEOFLOW_HOME", tmp.path().join("new"))),
        "new"
    );
}

#[test]
fn 开发操作共用主命令() {
    // 场景：从任一入口进入开发帮助，应列出工作流操作，无需另外安装工作流程序。
    for exe in [env!("CARGO_BIN_EXE_neoflow"), env!("CARGO_BIN_EXE_aineo")] {
        let out = Command::new(exe).args(["dev", "--help"]).output().unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        let help = String::from_utf8(out.stdout).unwrap();
        for word in [
            "neoflow dev",
            "active",
            "gate",
            "land",
            "dispatch",
            "status",
            "package",
            "recall",
        ] {
            assert!(help.contains(word), "{word}");
        }
        assert!(!help.contains("xtask"));
        assert!(
            !Command::new(exe)
                .args(["dev", "invalid"])
                .output()
                .unwrap()
                .status
                .success()
        );
    }
}

#[test]
fn 工作区没有独立工作流工程() {
    // 场景：读取 Cargo 公开元数据，整个项目只有五个 NeoFlow 包，开发操作归 CLI。
    let out = Command::new(env!("CARGO"))
        .args([
            "metadata",
            "--no-deps",
            "--format-version",
            "1",
            "--offline",
        ])
        .output()
        .unwrap();
    assert!(out.status.success());
    let doc: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    let mut names = doc["packages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["name"].as_str().unwrap())
        .collect::<Vec<_>>();
    names.sort();
    assert_eq!(
        names,
        [
            "neoflow-cli",
            "neoflow-core",
            "neoflow-desktop",
            "neoflow-handles",
            "neoflow-mcp"
        ]
    );
}
