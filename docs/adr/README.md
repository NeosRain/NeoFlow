# 架构决策记录（ADR）

代码里看不出原因的取舍记在这里。推翻旧决策时新写一篇，标「取代：ADR-NNNN」，旧的标「已被取代」。

| 编号 | 决策 | 状态 |
|---|---|---|
| [0001](0001-rust-single-exe.md) | 用 Rust，一个 exe；GUI 用 Tauri；开发命令见 ADR-0018 | 部分取代 |
| [0002](0002-manifest-and-layout.md) | 清单用 TOML，有清单即登记；本体/配置/源码分开放 | 已接受 |
| [0003](0003-catalog-repo.md) | 在线目录是独立 git 仓库，投稿走 PR，不托管二进制 | 已接受 |
| [0004](0004-open-source-mit.md) | 开源，MIT | 已接受 |
| [0005](0005-process-identity.md) | 按入口的脚本参数识别进程，拿不准就算未运行 | 已接受 |
| [0006](0006-ui-address.md) | 界面地址由清单声明，开关状态只从配置文件和进程读 | 已接受 |
| [0007](0007-settings-search.md) | 设置搜索在前端做，重读时保留旧结果 | 已接受 |
| [0008](0008-handle-inheritance.md) | 一启动就切断句柄继承，unsafe 只放在一个小 crate 里 | 已接受 |
| [0009](0009-integration-check.md) | 接入体检只报告不改，问题分两级 | 已接受 |
| [0010](0010-bundled-args.md) | 自带程序的入口参数带了值，就核对参数 | 已接受 |
| [0011](0011-setting-default.md) | 默认值由清单声明，读值时直接给生效值 | 已接受 |
| [0012](0012-tray-groups.md) | 托盘菜单按 group 收进二级子菜单，图标像素不变 | 已接受 |
| [0013](0013-elevated-handoff.md) | 接管的管理员软件，启停都交给它自己的计划任务 | 已接受 |
| [0015](0015-neoflow.md) | NeoFlow 更名、任务中心和旧标识兼容 | 见 ADR-0017 和 ADR-0018 |
| [0014](0014-global-hotkeys.md) | 全局快捷键集中管理，靠软件启停认占用者 | 已接受 |
| [0016](0016-qq.md) | 单一 QQ 网关与本机消息中心 | 已接受 |
| [0017](0017-script-progress.md) | 脚本进度归入本机消息中心 | 已接受 |
| [0018](0018-neoflow-project.md) | 统一 NeoFlow 项目名称及开发命令 | 已接受 |
| [0019](0019-qq-sessions.md) | QQ 会话编号与直接投递 | 已接受 |
