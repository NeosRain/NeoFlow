# NeoFlow 桌面端交付

## 变更

- 沿用原有中文词典、Fluent 配色和主窗导航。标题、设置、迁移、更新及历史动态中的产品名使用 NeoFlow，兼容旧设置键、更新字段及 .aineo-profile 文件。
- 任务中心默认离线演练。按项目、状态筛选或按编号查回执，显示进度、错误、尝试次数和结果。支持取消、失败重试、复制草稿、下载 Markdown。脚本进度只读。
- CC Desk 手动交接。单独留档或回填指定任务时先预览导出文件末尾，再确认交由核心解析。文件上限 4 MB，按纯文本显示。
- 9B 由本机运行时管理。托管且在线后才允许明确提交。其他模型从快照读取。每日上限为 0 时仍可演练或交接。支持播报进度、朗读答复前 120 个字符、停止朗读。
- 只在任务页可见时轮询，读取失败保留旧结果并展示错误。不新增依赖。

## 验证

离线安装 `pnpm --dir apps/desktop install --offline --frozen-lockfile` 退出 0，复用 136 个包，下载 0 个。

红灯。先更新规格允许改的两条名称断言并新增场景，运行 `pnpm --dir apps/desktop test Workbench.test.tsx i18n.test.ts updates.test.ts`，退出 1。

```text
Error: Cannot find module './Workbench'
AssertionError: expected 'aineo · 界面开发中' to be 'NeoFlow · 界面开发中'
AssertionError: expected '更新 aineo 失败：校验不符' to be '更新 NeoFlow 失败：校验不符'
```

补齐模块声明后，`pnpm --dir apps/desktop test Workbench.test.tsx` 退出 1，行为断言均失败。核对核心契约后另补拒绝交接重试一例，单独运行也先失败。

```text
❯ src/Workbench.test.tsx (7 tests | 7 failed)
× 同一主窗显示新名称、任务和软件入口
× 任务中心默认演练，列表给排队任务提供取消
× 按项目与状态筛选脚本进度和交接
× 交接单允许回填，完成的答复按纯文本展示
× 失败任务能重试，脚本回执只读
× 本机推理须在线且有可用额度
× 可调整每日上限并控制朗读

❯ src/Workbench.test.tsx (8 tests | 1 failed | 7 skipped)
× 不可重试的交接和离线模型不会被重新排队
```

绿灯。全套 `pnpm --dir apps/desktop test`、`pnpm --dir apps/desktop build` 均退出 0。Vite 提示主 JS 包超过 500 kB。

```text
Test Files  18 passed (18)
     Tests  90 passed (90)
$ tsc --noEmit && vite build
✓ 2176 modules transformed.
dist/assets/index-B7tGoftY.js             680.30 kB │ gzip: 197.40 kB
✓ built in 491ms
```

用无头 Edge 加载生产构建，以模拟 Tauri 接口验证交互，退出 0。两种主题均通过。调整小窗间距后，示例主区可见宽高与滚动宽高一致。列表单独滚动，长回执可滚动阅读。

```text
1140 × 720   main: [951, 951, 683, 683]
 820 × 560   main: [765, 765, 523, 523]
PASS: speech, stop, start, quota, offline submit, cancel, filter, download, import preview + confirm
```

截图在主工作树的 `work/neoflow-qa/workbench-*.png`，使用模拟数据。本次 UI 自测未调用真实模型、系统音频或真实 Tauri 后端。Rust 门禁及真机集成由主持汇总。

## 待确认术语

无。沿用本次规格确定的产品名与兼容标识。
