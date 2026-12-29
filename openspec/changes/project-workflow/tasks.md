## 范围
- `xtask/src`
- `xtask/tests`
- `ai`
- `AGENTS.md`
- `docs/CURRENT.md`
- `docs/logs/2026-12-29.md`
- `openspec/project.md`
## 步骤
- [ ] 先跑临时 Git 仓库集成测试并记录红灯
- [ ] 实现跨工作树登记、锁、检索和派单/合入衔接，整理工作入口
- [ ] 在隔离工作树复核门禁和提交范围
## 验收
- [ ] cargo test -p xtask
- [ ] cargo xtask gate 全绿，不推送、不发版
