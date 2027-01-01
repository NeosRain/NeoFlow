# project-start 验证报告

### 红

- cargo test -q -p neoflow-core --test project_hub 一句话开工 → exit 1，unknown variant `start`。
- cargo test -q -p neoflow-core --test project_hub 只看登记仓库 → exit 1，E0599 no method named `latest_commit`。
- pnpm --dir apps/desktop test -- ProjectHub.test.tsx → exit 1，handoff is not a function。实现指令后旧首页仍报 expected ... to contain '日程'。新增 AI 回报场景后报 expected '脚本已完成' to be 'AI 已回报'。

### 绿

- cargo test -q -p neoflow-core --test project_hub → exit 0，9 passed，0 failed。
- pnpm --dir apps/desktop test -- ProjectHub.test.tsx → exit 0，5 passed。
- neoflow dev gate → exit 0，GATE PASSED，回执 20270101T125524-ai-project-start。前端 100 通过，Rust 498 通过、1 忽略，QQ 隔离 80 通过。
- 生产前端配合临时根目录、实际 CLI 和隔离剪贴板验证。原场景 PASS 0，新增场景 PASS copy/check/start/report/fallback/reload/step 0。核对 1140×720 浅色和 820×560 深色，操作区可见。
- 本机安装版现场核对默认排期、提交、资源和查进度预览。真实 AI 会话接手和上报由使用者实际发送后验证。
