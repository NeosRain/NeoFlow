# NeoFlow 项目管理

| 阶段 | 主会话的动作 | 可核验证据 |
|---|---|---|
| 接手 | 读 [工作台](../docs/CURRENT.md)、术语和相关 ADR。查分支、改动和 `cargo xtask active` | 一个交付目标及无人占用的范围 |
| 分诊 | 一句话进 [收件箱](inbox/README.md)，缺陷先建 issue，执行 `cargo xtask recall 关键词` | 复现条件、历史问题与测试名 |
| 确认 | 先列场景，UI 用改前截图和样图确认，明确不改什么 | 提案、任务、验收命令 |
| 登记 | 规格先在主树提交。自己做用 `cargo xtask begin <ID> --main`，随后 `cargo xtask worktree <ID>`。委派直接用 dispatch，它会登记 | active 能看到路径和角色 |
| 实现 | 先红后绿。按 [提示词](prompts/implement.md) 交报告，退回后用 `cargo xtask dispatch <ID> --resume` | 红绿输出、变化、待验事项 |
| 审查 | 按 [清单](prompts/review.md) 审测试、范围及实现。UI 对比前后图 | `cargo xtask gate` 在各工作树共享重活锁，回执在主树 work/gates |
| 合入 | 核对远端与待推提交。仅本地合入用 `cargo xtask land <ID> -m "说明" --no-push --no-trailer` | 合并、归档、释放记录。待验规格用 --keep-spec |
| 收尾 | 提炼术语或 ADR，按本仓库惯例保留 closed 与归档，追加日志、BUGS，更新 CURRENT | 可追溯的提交与验证结果。打标签会触发发布，需单独确认 |

## 发生冲突时

派单占三个名额，主会话一个。范围写在主树 tasks.md 的「## 范围」内，每个项目用反引号包裹一个文件或目录，最多 16 项。目录涵盖子路径，大小写视为相同。中断后同一 ID、角色和范围可续用原登记。确认进程结束后，用 `cargo xtask finish <ID> --evidence "结论与未验项"` 释放取消的任务。遇到 queued / running 先查真实进程和 status.txt。未成功启动且确认无进程时，追加一行 failed 和原因再释放。禁止直接改其他任务的登记。

## 跨会话规划

可选用 planning-with-files，把 task_plan.md、findings.md、progress.md 隔离在工作树 work 下。它们记步骤、发现和验证进展。正式范围看 OpenSpec，排期看 CURRENT。正常使用只需 Rust 工作流，不依赖额外技能或 Python。禁止在公开仓库写个人配置和原始运行日志。
