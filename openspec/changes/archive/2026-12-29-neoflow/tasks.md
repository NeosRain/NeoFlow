## 样图
沿用主窗口导航、Fluent 主题。主栏「任务中心」→ 新建任务（项目、文本、执行方式）、筛选、任务列表／详情。工具区展示模型状态与额度、播报进度和停止。
## 范围与分工
同一个规格和集成工作树。主持在当前会话按用户要求调度三个 Codex 编码智能体，代行审查与合入。文件互斥，各自交付 report-角色.md，主持汇总 report.md。
- core：crates/aineo-core/src/workbench.rs 及 workbench 子目录、lib.rs 的模块声明。
- ui：apps/desktop/src 下的 React、样式、翻译、测试及 index.html，负责可见主界面改名。
- brand：包装、桌面与命令行品牌、安装兼容。不可改 main.rs 中主持新增功能。与主持分开编辑。
- 主持：CLI 接入、本机运行时、Tauri 接口、整体验收与数据迁移。更新产品图标。在 xtask land 支持可选 --no-trailer，使本次 Codex 主持的合入不署名未参与的模型。
## 接口
Tauri invoke('workbench', {body}) 与 CLI 共用 Rust 函数。参数、返回沿用旧 desk.py 的 op/字段。snapshot 返回 {tasks,quota,models,engine}。额外 op=start,stop,say(text 可空),silence。只访问回环。旧记录不执行。禁止自动提交到付费模型。
## 验收
- [ ] 每项先写行为测试，记录红、绿
- [ ] 主持审查变更与测试，cargo xtask gate，land，本地编译、隔离迁移验收
- [ ] 保留旧应用登记和用户配置，验证后退役旧原型，更新进度和日志