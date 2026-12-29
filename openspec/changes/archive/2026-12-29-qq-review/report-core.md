# Rust 消息核心二次验收

### 红

`cargo test --offline -p aineo-core --lib messages` 退出码 1。第一轮复现以下问题。

```text
messages::tests::原生接问单事务落盘且结果待核对不再投递
messages::tests::同一消息重试后拒绝前一次或未编号的迟到回执
messages::tests::旧发送中记录保留兼容且下一次必须带编号
messages::tests::旧版两步接问不重复创建且普通问答不能转待核对
messages::tests::解绑后别名历史摘要和重绑毫秒可跨进程恢复
test result: FAILED. 10 passed; 5 failed; 0 ignored; 0 measured; 338 filtered out; finished in 0.78s
```

另查到原端已收、清理前崩溃且历史写满时，现有淘汰算法会先丢原题，下一次无法找到它恢复解绑。`cargo test --offline -p aineo-core --lib messages::tests::接问已领取` 退出码 1。

```text
test messages::tests::接问已领取但解绑未完成时不能被新消息淘汰 ... FAILED
  left: String("Q2")
 right: "Q1"
```

### 修复与兼容

- #023 领取时记录当前发送次数，回执须匹配本次发送。首次允许无编号回执，已发送的旧数据视为已尝试一次。原测试中第二次发送的回执按规格补充 attempt 2。
- #024 原生题在同一写事务内登记绑定和请求，复用旧版 native-question 请求编号。原生绑定只接受这一个问题。结果无法确认时，按绑定与编号将排队中的原题转为 held，停止自动投递。原生绑定的 native_id 取自幂等回执，解绑前完整保留对应消息和回执。解绑使未确认问题失效。
- #026 绑定同时保存 Unix 秒与毫秒。解绑历史按别名小写 UTF-8 字节生成 SHA-256 摘要。旧库只有目标摘要时，返回 retired_unknown 并保守标注重绑。旧绑定缺少毫秒值时，取该秒最后一毫秒。

### 绿

`cargo test --offline -p aineo-core --lib messages` 退出码 0。

```text
test messages::tests::解绑后别名历史摘要和重绑毫秒可跨进程恢复 ... ok
test messages::tests::原生接问单事务落盘且结果待核对不再投递 ... ok
test messages::tests::旧版两步接问不重复创建且普通问答不能转待核对 ... ok
test messages::tests::接问已领取但解绑未完成时不能被新消息淘汰 ... ok
test messages::tests::旧发送中记录保留兼容且下一次必须带编号 ... ok
test messages::tests::同一消息重试后拒绝前一次或未编号的迟到回执 ... ok
test result: ok. 16 passed; 0 failed; 0 ignored; 0 measured; 338 filtered out; finished in 0.40s
```

`cargo clippy --offline -q -p aineo-core --lib --tests -- -D warnings` 退出码 0。仅使用临时数据和合成旧版样本，未访问 QQ 或真实会话。

### 待确认术语

无。
