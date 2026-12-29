## 范围
- 核心组 crates/aineo-core/src/messages* 和 lib.rs
- 桌面组 apps/desktop/src 下前端
- 桥接组 integrations/qq/bridge.mjs 与 bridge.test.mjs
- 主持负责适配器、命令与工具、桌面后端、接入、审查、文档、发布前验证
## 步骤
- [x] 场景测试先红，按职责交付 report-*.md，包含红绿输出
- [x] 实现本地收发和部署接口，不触碰机器人凭据
- [x] 并发、隔离、异常和跨端验收
## 验收
- [x] cargo xtask gate，全链路回环与实际客户端可用性核对，按工作流合入