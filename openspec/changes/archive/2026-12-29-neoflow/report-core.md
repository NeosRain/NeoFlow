# NeoFlow 工作台核心

## 交付

- `workbench::execute` 用于 GUI，`execute_cli` 用于命令行。运行时经 `execute_guarded` 在新提交和重试时检查专用模型所有权。相同请求可直接取回旧编号。
- 任务文件为根目录下的 `desk/tasks.json`。字段为 `limit`、按本地日期记录的 `usage` 和按创建顺序排列的 `tasks`。保留原任务表各字段与去重哈希，新增可空的 `seq` 保存脚本序号。快照只列最近 100 项，`get` 可查更早记录。迁移在程序外执行。
- 数据锁串行化记录变更，单独的队列锁跨进程排他。CLI 拿到队列锁才同步排空，GUI 在后台排空。队列意外退出后下次访问将遗留排队和运行中任务标为失败，等待手动重试。
- 模型只使用两个固定的回环端口，禁代理与重定向。先核对服务别名，推理连接建立后在写请求前持久化计数。已发出的请求断线或取消仍计一次。脚本进度、演练和手动交接不占用推理额度。
- CC Desk 交接和回填写 Markdown，过滤折叠区和未完成的最后一轮。下载仅按已核验的任务编号在工作台目录中查找，忽略旧记录给出的路径。

## 验证

仅使用临时目录和随机回环端口上的模拟服务。测试没有访问真实模型、旧数据库或用户记录。未新增依赖，未执行全局格式化、提交或合入。

`cargo test -p aineo-core --lib workbench --offline` 的红测摘要如下，各轮失败命令退出码均为 1。

```text
called `Result::unwrap()` on an `Err` value: "尚未实现"
test result: FAILED. 0 passed; 8 failed; 0 ignored; 0 measured; 318 filtered out
test workbench::tests::未接管专用模型只允许返回已存在的旧回执 ... FAILED
test workbench::tests::模型迟迟不回包取消也能继续排空队列 ... FAILED
  left: String("queued")
 right: "done"
test workbench::tests::手动交接只导入最后一轮可见答复 ... FAILED
test workbench::tests::探测成功但发送前端口关闭不占推理次数 ... FAILED
  left: Number(1)
 right: 0
test result: FAILED. 11 passed; 2 failed; 0 ignored; 0 measured; 325 filtered out
```

最终绿测、静态检查和局部格式检查的退出码均为 0。

```text
cargo test -p aineo-core --lib workbench --offline
test workbench::tests::模型迟迟不回包取消也能继续排空队列 ... ok
test workbench::tests::探测成功但发送前端口关闭不占推理次数 ... ok
test workbench::tests::延迟回复不重发且排队期间降低上限按发送时额度执行 ... ok
test result: ok. 13 passed; 0 failed; 0 ignored; 0 measured; 325 filtered out; finished in 0.60s

cargo clippy -p aineo-core --tests --offline -- -D warnings
Finished `dev` profile [unoptimized + debuginfo] target(s) in 14.17s

rustfmt --check --edition 2024 crates/aineo-core/src/workbench.rs
```

## 边界

Windows 下仅调用连接关闭方法未能唤醒等待中的响应读取。现使用 ureq 的 TCP 传输扩展，在同一条连接的读取过程中每 200 毫秒检查持久化状态，保持总超时且不重发请求。取消可释放本地队列，本机模型服务是否立即停止已开始的计算取决于服务实现。升级 ureq 时需复核其 `unversioned` 扩展接口。模型在线检查仅确认服务返回对应别名，离线安装状态由运行时补充。

## 待确认术语

无。
