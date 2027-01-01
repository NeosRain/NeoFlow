## 范围
- `apps/desktop/src-tauri/src/tray.rs`
- `apps/desktop/src-tauri/src/tray`
- `apps/desktop/src-tauri/src/main.rs`
- `apps/desktop/src-tauri/Cargo.toml`
- `apps/desktop/src-tauri/tests`
- `crates/neoflow-handles`
- `Cargo.lock`
- `issues/open/030-tray-exit.md`
- `issues/closed/030-tray-exit.md`
- `docs/adr/0012-tray-groups.md`
- `docs/BUGS.md`
- `docs/CURRENT.md`
- `docs/logs/2027-01-01.md`

## 步骤
- [x] 复现托盘退出问题，核对原生点击和窗口关闭。
- [x] 由失败场景验证修复，保留已有托盘测试。
- [x] 更新问题记录、日志和工作台。

## 验收
- [x] 报告记录红绿结果、本机验证范围与 `neoflow dev gate` 回执。
