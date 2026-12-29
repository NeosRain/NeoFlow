# 脚本通知 CLI 和消息核心验收

新增 `neoflow message notify --source 生成器 --key 日报-1`，从标准输入读取 UTF-8 正文。对应 `script_notify` 接收 source、key 和 text，返回 N 编号。编号表示入队成功，平台确认以后可在消息中心查看发送结果。脚本通知使用「脚本/来源」作为显示名称与内部目标，斜杠不能出现在普通会话别名中。无需绑定、模型配置或新依赖。

同一来源和请求编号重复提交时校验内容。沿用原有 512 条队列、4096 条幂等摘要、发送尝试编号、结果不明处理与手动重试。已领取、过期记录及对应摘要可能按原容量规则淘汰，提交脚本仍应保留本地提交结果。脚本名称最长 64 个字符，不能含空白、控制符、@ 和斜杠。请求编号最长 256 个字符，不含空白和控制符。正文沿用 2000 字限制。

### 红

`cargo test --offline -p aineo-core --lib messages` 及 `cargo test --offline -p aineo-cli --test script_notify` 均失败，核心尚未识别脚本操作，旧 CLI 无 notify 子命令。

```text
test messages::tests::脚本通知与同名会话隔离且重启后可重试结算 ... FAILED
test messages::tests::脚本通知校验来源和负载且不能变成待领取消息 ... FAILED
test messages::tests::多脚本并发写入同源同号只产生一条且正文冲突拒绝 ... FAILED
test messages::tests::会话绑定满额时脚本仍可通知但消息满额不覆盖未决记录 ... FAILED
test result: FAILED. 16 passed; 4 failed; 0 ignored; 0 measured; 338 filtered out; finished in 2.12s
命令参数错误：error: unrecognized subcommand 'notify'
test result: FAILED. 0 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.42s
```

### 绿

`cargo test --offline -p aineo-core --lib messages` 和 `cargo test --offline -p aineo-cli --test script_notify --test messages` 退出码均为 0。新旧入口读写相同临时目录，模拟 AINEO_HOME 和 NEOFLOW_HOME。覆盖 48 路并发、同源同号冲突、64 绑定满额、512 条积压和重启后手动重发。

```text
test result: ok. 20 passed; 0 failed; 0 ignored; 0 measured; 338 filtered out; finished in 3.48s
test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 1.14s
test 脚本命令从标准输入读取中文且兼容旧程序和旧根目录 ... ok
test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.24s
```

另用调试版 CLI 以 8 路独立进程并发操作临时根目录。按 6 个来源、每个来源 2 个请求编号重复提交各 2 次。每个通知只被领取一次。

```text
24 posts, 16 claims, 12 distinct script notifications, all claimed once, 0 bindings
```

本次测试只用模拟输入和临时目录，无真实平台连接。请同时更新新旧可执行入口。早于本次新增功能的客户端不识别尚未完成的脚本通知。

### 待确认术语

无。

### PowerShell 包装脚本

`node --test integrations/qq/notify.test.mjs` 指定 NEOFLOW_TEST_BIN 后，复制到临时目录进行测试。测试初始缺少包装脚本，退出码 1。第一版把 Windows PowerShell 5.1 的重定向入口误判为已提供 PowerShell 对象管道。现在根据参数绑定分别接收显式文字和管道对象，外部标准输入按 UTF-8 字节读取。

```text
✖ Windows PowerShell 5.1 中文参数、管道及标准输入可无损写入同一队列
✖ PowerShell 7 中文参数、管道及标准输入可无损写入同一队列
✖ 禁用、缺少稳定编号、内容冲突或来源无效时拒绝误报成功
ℹ pass 0
ℹ fail 3
```

复测退出码 0。覆盖 Windows PowerShell 5.1、PowerShell 7、中文与表情、参数、多行管道、UTF-8 标准输入、禁用配置、遗漏编号、幂等和冲突。测试使用临时 link.json 和显式指定的程序副本。脚本只给 CLI 子进程设置 NEOFLOW_HOME，原有环境变量保持不变。

```text
✔ Windows PowerShell 5.1 中文参数、管道及标准输入可无损写入同一队列
✔ PowerShell 7 中文参数、管道及标准输入可无损写入同一队列
✔ 禁用、缺少稳定编号、内容冲突或来源无效时拒绝误报成功
ℹ pass 3
ℹ fail 0
ℹ skipped 0
```

### 调用示例

脚本应使用 UTF-8 BOM 保存，供 Windows PowerShell 5.1 调用。先把 $BridgeDir 指向本机已有桥目录。使用稳定任务编号，每个阶段使用独立的 key，重试时复用原编号和正文。以下代码会向本机队列写入通知，启用的桥随后尝试发送。

```powershell
$notify = Join-Path $BridgeDir 'neoflow\notify.ps1'
$job = 'render-001'
$receipt = & $notify -Source 拾页 -Key "$job-started" -Text '开始合成' | ConvertFrom-Json
$receipt.id
@('合成完成', '横屏和竖屏两个版本均通过检查') | & $notify -Source 拾页 -Key "$job-done"
```

默认读取同目录 link.json 中的 exe 和 enabled。需要隔离验证时，额外传入 `-Exe` 及临时目录中程序副本的完整路径。正文也可通过 `-Message` 传入。包装脚本的来源及编号额外禁止双引号，兼容 Windows PowerShell 5.1 的程序实参处理。
