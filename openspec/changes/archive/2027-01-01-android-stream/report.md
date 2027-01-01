# 内嵌投屏验证

### 红

- cargo test -q -p neoflow-core --lib android 退出 1，cannot find type Streams。
- pnpm --dir apps/desktop test -- AndroidStream 退出 1，Cannot find module './androidStream'。

### 绿

- 核心投屏隔离用例通过。前端 22 个文件 108 项通过。
- neoflow dev gate 退出 0，GATE PASSED，work/gates/20270101T153733-ai-android-stream/receipt.json，含 QQ 桥 80 项。
- 本机 release 构建退出 0。生产前端和 Rust 核心经临时标准输入输出桥接，在无窗口 Android 35 模拟器上实测。首轮进入搜索框过早键入仅收到末字符，输入框就绪后复测收到完整 xyz随言 123。设置列表连续拖动 2220 毫秒绘制 42 帧，松手前列表已更新。滚轮产生滚动事件，右键批注期间控制包数量不变。断开后无遗留转发和服务包。模拟服务缺失时进入截图模式。
- 本轮未测真机和桌面 WebView2 端到端性能。
