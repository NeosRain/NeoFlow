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
