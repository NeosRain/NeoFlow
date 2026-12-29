# 脚本进度合并报告

状态为实现完成，工作树门禁已通过。交付目标是移除任务中心，保留本机脚本进度和独立功能。

## 改动文件

- desktop 的 App、Messages、样式、字典与视图模型去掉任务页，新增脚本列表、搜索、只读状态和终态下载。Tauri 删除 workbench 命令。
- 核心 messages/progress 与 store 保存进度并只读取旧库中的脚本。messages/speech 供按键外设使用。移除 workbench、runtime 和 launch 的任务专用模型逻辑。
- CLI 的 main 与 message 提供上报、列表和单查，旧 task 模块移除。消息测试及命令行集成测试覆盖旧数据、外设、隔离和乱序。
- README、消息说明、工作台、ADR、术语与日志同步，撤下旧任务文档。

## 关键决定

核对独立外设后，保留隐藏的 task report、list、say 和 stop-voice。语音进度不读取正文。旧任务库原样保留，第一条有效更新才保存新库。项目和运行编号确定一条进度，独立于问答、主动通知及其回执。消息桥的 RPC 不读取进度。任务专用页面、提交、模型控制、演练、交接和队列均移除。

### 红

`pnpm --dir apps/desktop test Messages.test.tsx` 和 `cargo test -p aineo-cli --test tasks` 均退出 1。补充外设兼容场景也先失败。

```text
FAIL  src/Messages.test.tsx > 主窗只保留消息中心并提示未绑定用户
FAIL  src/Messages.test.tsx > 脚本进度只读且与问答并存
Tests  2 failed | 9 passed (11)
error: unrecognized subcommand 'report'
test result: FAILED. 0 passed; 4 failed; 0 ignored; 0 measured; 0 filtered out
test 按键继续读取脚本进度 ... FAILED
```

### 绿

同样命令退出 0。另运行消息核心专项、静音合成、完整门禁和本地打包。

```text
Tests  11 passed (11)
test result: ok. 5 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out
test result: ok. 23 passed; 0 failed; 0 ignored; 0 measured; 325 filtered out
test messages::speech::tests::系统语音静音演练 ... ok
GATE PASSED
Package SHA256 and both binaries verified
OK navigation, report, refresh, search, more, Markdown, offline, no QQ claim, two viewports
```

工作树门禁回执 `work/gates/20261229T222503-ai-script-progress/receipt.json`。首次门禁包含 93 项前端、475 项 Rust、60 项 QQ 桥测试。补充 3 项并发、超百条记录和坏数据保护测试后专项通过，合入门禁另有独立回执。

## 风险与未验证项

Edge 联调使用构建产物、临时目录和实际 CLI，模拟桌面调用通道，覆盖亮色 1140×740、暗色 810×600。未使用真实 QQ 或实体按键，未外放语音。升级后请统一使用新版入口，旧二进制对旧库的后续写入不会增量迁移。没有改用户配置或清理旧记录。

## 待确认术语

无。
