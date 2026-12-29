## 分工
- 消息核心组 crates/aineo-core/src/messages、crates/aineo-cli/src/message.rs 和独立测试
- 长测组 integrations/qq/soak.mjs 和 soak.test.mjs
- 复核组只读核对外部调用方，硬件与兼容回归记录留在工作区外的验收目录
- 主持负责实际调用迁移、桥与 Claude 适配、安装、验收与文档，各组写 report-*.md。
## 验收
- [x] 先红后绿，验证隔离、幂等、换题拒绝、故障恢复。
- [x] 工作树审查、门禁与本机回归，按授权开启长测。