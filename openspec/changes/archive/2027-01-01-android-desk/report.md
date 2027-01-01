# 安卓工作台验收
### 红
- cargo test -q -p neoflow-core --lib android，退出 1，E0425 cannot find function parse_devices。
- 前端 Android 场景退出 1，Cannot find module './model/android' 和 './androidAgent.mjs'。增加切换和区域场景后 2 failed。
- 跨项目复现退出 1，project after changing from p4 to p5 p4，期望 p5。

### 绿
- Rust android 1 passed，前端 Android 5 passed。
- 生产前端在隔离环境通过 ADB 连接模拟器系统设置页，框选、就地批注、图文剪贴板替身、目标复核、模拟投递、切换、断线和历史回看，退出 0。窄窗和默认尺寸均无横向溢出。真机与真实发送由使用者操作。
- 首次门禁 Windows 旧进程清理场景失败，重新执行 neoflow dev gate，退出 0，GATE PASSED。前端 105、Rust 499、QQ 80 通过，Rust 1 忽略。回执 20270101T145629-ai-android-desk。
