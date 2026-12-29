# 消息中心界面二次验收

#025 的复现步骤为在第一条待答问题填写草稿，向两个会话分别填写不同留言，并填写尚未提交的绑定别名。切换到「我的软件」再返回。旧版会清空输入。原绑定若在失焦时被替换，之前未选中的留言草稿也没有可见入口。

使用 React Activity 保留本次运行内的组件状态，切走时停轮询，切回和窗口重新聚焦时刷新。原会话失效或问题已结束的草稿单列只读区，允许复制或确认丢弃。切换收件目标不会自动迁移草稿。读取出错时保留记录，桥状态显示未知，恢复前禁发。普通操作报错与快照读取失败分开处理。

#024 的 held 状态单列于历史分页之前。提示核对 CC Desk 原会话，不提供回复或重发入口。

### 红

`pnpm test src/Messages.test.tsx` 退出 1。无头 Edge 使用上版 CLI 对独立测试目录执行切栏场景也退出 1。

```text
Tests  3 failed | 7 passed (10)
AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
'' !== '先做离线语音'
```

### 绿

`pnpm test`、`pnpm build` 均退出 0。构建仍提示主包大于 500 kB。

```text
Test Files  19 passed (19)
Tests  100 passed (100)
✓ built in 1.13s
```

无头 Edge 加载生产前端，Tauri 接口转发到本次构建的调试版 CLI。全新临时根目录，旧别名解绑重绑、投递和 native_ask → answer → native_hold 均走 Rust。仅模拟读取错误。验证 1140×720 和 820×560 的浅色与深色，收件核对目标会话、原会话草稿仍可复制、新绑定没有收到旧留言。未连接真实 QQ、原生 WebView 或真实会话。测试脚本与截图在本地 work/qq-review-qa 目录。

```text
PASS: Edge isolated RPC sidebar drafts, remapped alias, retained detached draft, stale snapshot, held state, dark/light widths, delivery target
```

### 待确认术语

无。
