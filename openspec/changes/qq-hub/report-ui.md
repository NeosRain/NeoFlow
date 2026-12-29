# 消息中心前端

主窗增加消息中心。提问按编号分别答复，留言按提供方、别名、会话和轮次隔离草稿。解绑和重发需确认。页面可手动刷新，可见时每 4 秒自动读一次，较早发出的读请求无法覆盖新快照。刷新失败保留现有记录，待会话领取和已领取分别展示。草稿仅存于当前页面内存。

### 红

在 `apps/desktop` 执行 `pnpm test src/Messages.test.tsx`，退出码 1。

```text
FAIL  src/Messages.test.tsx [ src/Messages.test.tsx ]
Error: Cannot find module './Messages' imported from …/src/Messages.test.tsx
Test Files  1 failed (1)
```

### 绿

新增 6 个场景。执行 `pnpm test` 和 `pnpm build`，均退出 0。Vite 仍有主包超过 500 kB 提示。

```text
Test Files  19 passed (19)
Tests  96 passed (96)
✓ 2179 modules transformed.
✓ built in 611ms
```

无头 Edge 实测生产构建。Tauri 调用转接到测试根目录下的真实 `neoflow message rpc`。覆盖空列表、两个会话绑定与解绑、倒序答复、自动刷新保留草稿、切换会话和留言、重发风险二次确认与取消。1140×720 和 820×560 的明暗主题均无横向溢出。未调用真实机器人或真实模型，未验证原生 WebView。

```text
PASS: Edge 1140/820 light,dark, CLI-backed IPC bind, reply in reverse, auto-refresh, draft, direct, risk confirmation, unbind; isolated test; no QQ traffic
```

### 待确认术语

无。
