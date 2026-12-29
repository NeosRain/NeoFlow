# 消息中心 Rust 核心交付

实现公共入口 `aineo_core::messages::dispatch`。仅使用现有依赖。每个根目录独立，`messages.lock` 跨进程上锁，`messages.json` 在同一事务内原子替换，`messages.pulse` 单独存 QQ 桥最近一次领取时间。数据保存在本机普通文件中，须保护根目录访问权限。不会读取 QQ 连接配置。

### 红

`cargo test --offline -p aineo-core messages` 首轮只有接口，退出码 1。

```text
test messages::tests::两会话反序答复后各自领取且重启可补收 ... FAILED
called `Result::unwrap()` on an `Err` value: "尚未实现"
test result: FAILED. 0 passed; 4 failed; 0 ignored; 0 measured; 338 filtered out; finished in 0.00s
```

增加持久化冲突场景后，`cargo test --offline -p aineo-core --lib messages` 退出码 1。

```text
test messages::tests::重复的持久化编号无法安全定位须拒绝处理 ... FAILED
test result: FAILED. 8 passed; 1 failed; 0 ignored; 0 measured; 338 filtered out; finished in 0.26s
```

### 绿

`cargo test --offline -p aineo-core messages` 退出码 0。使用临时根目录，Windows 外链用普通用户可创建的目录联接验证。

```text
test messages::tests::参数异常不创建消息也不回显正文 ... ok
test messages::tests::重复的持久化编号无法安全定位须拒绝处理 ... ok
test messages::tests::解绑使旧答复和旧轮次失效且不可复活 ... ok
test messages::tests::两会话反序答复后各自领取且重启可补收 ... ok
test messages::tests::重复的请求或事件不能生成另一条消息 ... ok
test messages::tests::遗留发送结果不明不能自动重发且过期问答不能复活 ... ok
test messages::tests::发送回执只允许明确重试且引用精确匹配问题 ... ok
test messages::tests::并行提问同一事件只能被一方认领 ... ok
test messages::tests::链接到根目录外的文件不能被读取或改写 ... ok
test result: ok. 9 passed; 0 failed; 0 ignored; 0 measured; 338 filtered out; finished in 1.12s
```

`cargo clippy --offline -q -p aineo-core --all-targets -- -D warnings` 退出码 0。另用调试版 CLI，8 路并发且各次调用独立进程，临时目录执行 `message rpc` 退出码 0。

```text
24 posts, 18 claims, 12 unique questions claimed once each
```

### 行为边界

- 绑定用别名、完整会话和轮次定位。曾解绑的组合不能重用。直发支持附带 session 和 turn 防止操作时目标变更。旧问题不会自动交给新绑定。
- 按进入队列的顺序交付。领取并确认之前可重读，确认不代表模型已执行。待答和待发通知 7 天失效，已排队的回答与直发不因超时丢弃。发送中断 120 秒后转为结果不明，须主人核对后重试。
- 最多 64 个同时绑定的会话，32768 个累计绑定组合，512 条消息。优先淘汰已领取或已过期记录，全是未处理记录时拒绝新增。保留最近 4096 个幂等摘要，尚未处理的消息不淘汰对应摘要。
- 验证覆盖本地接口与进程，并未连接真实机器人或真实模型。连接身份、主动发送权限和适配器状态由上层负责。

### 待确认术语

无。
