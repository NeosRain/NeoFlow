# QQ 单聊适配器

`integrations/qq/bridge.mjs` 复用宿主传入的 QQ 和 CLI 接口。宿主在原桥完成首次主人绑定后、改写旧版全局回复目标前调用 `handle`。只有明确返回 false 才能进入旧流程。接入时提供唯一主人的固定摘要，WebSocket 就绪后每隔 4 至 5 秒调用一次 `pump`，每轮至多领取一条。

- 主人校验失败、索引不明、引用冲突、旧问题失效、目标已重绑或本地服务异常时，不回退到旧会话。绑定存在时裸答提示重选。
- `/会话`、`/待答` 可以翻页，`/待答 Q7` 读取一条问题详情。主人可引用原问题、发送 `Q7 回答` 或 `@别名 留言`。别名完整匹配，忽略大小写。透传精确匹配的原项目与明确的旧指令。
- 仅接入文字问答。主动与被动消息互不借用回执。返回消息 ID 表示平台接收，超时或缺失回执记结果不明。发送和入站结果只写安全元数据。手机收件提示只确认 NeoFlow 已存储，是否领取在消息中心查看。
- 按 [QQ 单聊事件](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_message_create.html) 处理顶层正文和两个索引。按 [发送单聊消息](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_messages.post.html) 区分成功消息 ID 与引用索引。按 [消息规则](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html) 限制每次有效入站最多一条被动回复。

### 红

`node --test integrations/qq/bridge.test.mjs` 首次执行退出码 1，模块尚未创建，`ERR_MODULE_NOT_FOUND`。新增变更场景再次验证失败。

```
✖ 旧命令带附件时不在多会话模式下降级，大小写不会切到同名旧项目
✖ 并发泵不重复领取，主人换绑时不发出刚领到的问题
ℹ tests 13
ℹ pass 11
ℹ fail 2
```

```
✖ 待答长问题可凭编号分段补收，失效问题不展示
✖ 非文本事件不能被当成主人回复
ℹ tests 15
ℹ pass 13
ℹ fail 2
```

### 绿

Node.js 24.14.0，`node --check integrations/qq/bridge.mjs` 和 `node --test integrations/qq/bridge.test.mjs` 均退出 0。

```
ℹ tests 15
ℹ suites 0
ℹ pass 15
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
```

适配器测试注入隔离的 QQ 与 CLI 边界，未访问用户配置、机器人凭据或真实收件人。真实平台主动消息权限和客户端引用格式仍需上线验证。引用无法识别时可单独发送 Q 编号。

### 待确认术语

无。
