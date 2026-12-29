## 范围
- `apps/desktop/src`
- `apps/desktop/src-tauri/src`
- `crates/aineo-core/src`
- `crates/aineo-cli/src`
- `crates/aineo-cli/tests`
- `docs`
- `README.md`
- `目录说明.md`

## 步骤
- [x] 先写脚本上报、迁移隔离、CLI 和桌面测试，记录红绿结果。
- [x] 合并进度，移除专用功能，保留其他功能并同步说明。
## 验收
- [x] 核对 CLI、桌面和旧数据，运行 cargo xtask gate。
