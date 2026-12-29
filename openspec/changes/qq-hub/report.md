# 单一 QQ 消息中心交付

主持统筹规格、接口、专用 MCP、CLI、本机接入和验收。三组分别提供 Rust、桌面和 QQ 适配器，详见同目录各报告。

### 红

- `cargo test -p aineo-cli --test messages` 初次运行，message rpc 未成功，1 failed。
- `node --test integrations/qq/link.test.mjs` 初次退出 1，ERR_MODULE_NOT_FOUND。
- 真实 CC Desk 发现 status 在等答时返回 2，answer --bg 用 answered 标记。修正回执场景后 1 failed，修复实现后通过。
- 审查发现临时接问会被直发堵住和同题可能重复绑定。#022 Rust 1 failed，UI 6 passed / 1 failed。

### 绿

- 两个 MCP 子进程通过真实标准输入输出完成倒序问答、串线拒绝、断线重读、撤销绑定。原生接问新增 Rust 回归 1 passed，UI 7 passed。
- Node 桥和安装器 22 项测试含真实可执行文件和平台模拟。正式桥仅授权一条给主人本人的提问，实际拿到平台回执、收到回复并由 Codex 确认。没有发送其他真人消息。
- 真实 CC Desk 在隔离环境进行原生提问，通过模拟单聊事件返回所选项。重建适配器后继续领取，核对 answered 标记、原会话最终输出和临时绑定释放。未使用远程执行本机脚本的方案。确认后再记已领取。
- 无头 Edge 对接隔离的真实 CLI，模拟 Tauri IPC，在明暗、宽窄窗口验证。真实 GUI 手动操作未测。
- 合入以 xtask land 的门禁回执为准。保持本机未公开发布。
