# 项目中枢第一阶段

### 红

- 核心集成测试退出 1，`error[E0432]: unresolved import neoflow_core::projects`。想法场景先报 `E0609: no field ideas on type Board`。
- 命令行退出 1，`unrecognized subcommand 'project'`。MCP 枚举显示 `left: 37 right: 40`。
- 前端单测退出 1，`Cannot find module './model/projects'`。

### 绿

- 核心项目场景 `7 passed; 0 failed`，含并发抢占、重复归还、失效修订号、越界、撤销合并与想法转待办。CLI 跨进程项目场景 1 项，MCP 集成 17 项均通过。
- `neoflow dev gate` 退出 0，`GATE PASSED`。回执为 `work/gates/20270101T120045-ai-project-hub/receipt.json`。前端 97 项、Rust 496 项、QQ 隔离 80 项通过。原有 Windows 离线语音场景标记为忽略。
- 启用 tauri/custom-protocol 的桌面和 CLI 优化构建退出 0。用浏览器加载生产前端，把项目接口接到临时根目录的 CLI。项目创建、技能引用、保存模板、借还交接、想法归属和刷新均通过，两个尺寸无横向溢出。该验证覆盖前端和命令行，不含真实桌面拖放或启动模拟器。
- 用发布构建登记两个已有工程和五个本机资源引用，队列从 0/1 到 0 再到空。设备连接和测试数据清理由使用方负责。

### 待确认术语

「我的项目」管理开发范围、目录和进度。「我的软件」里的项目文件夹仍按软件 ID 收纳。元工具在界面上以「资源库」展示。
