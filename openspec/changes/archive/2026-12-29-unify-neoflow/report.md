# NeoFlow 统一命名与开发命令

## 关键决定

五个 Rust 包统一以 neoflow 命名。开发工具和派单助手随 CLI 包构建，仓库不再维护独立 xtask 工程和 Cargo 命令别名。安装器和更新检查指向 NeosRain/NeoFlow。旧命令、清单、协议、凭据标识、自启任务、更新包名和独立软件目录保留兼容性。

## 验证

### 红

旧实现运行 CLI 品牌、安装器和核心更新测试，退出码 101。

```text
test 开发操作共用主命令 ... FAILED
test 工作区没有独立工作流工程 ... FAILED
test 默认目录使用新名且不丢旧安装 ... FAILED
test updates::tests::列出可更新项 ... FAILED
```

### 绿

新实现运行相同场景，退出码 0。

```text
test 开发操作共用主命令 ... ok
test 工作区没有独立工作流工程 ... ok
test 默认目录使用新名且不丢旧安装 ... ok
test updates::tests::列出可更新项 ... ok
```

neoflow dev gate 通过，回执在 work/gates/20261229T224757-ai-unify-neoflow/receipt.json。前端 93 项通过，Rust 481 项通过、1 项忽略，QQ 桥隔离联调 60 项通过。neoflow dev package 完成，已复核压缩包和程序校验值。已核对更名后主仓库的 main 引用。

## 风险与未验证

外部脚本仍可使用旧入口。不同工作树共用构建目录时，Windows 会锁定正在执行的程序，打包和门禁需顺序执行。未连接真实 QQ、未向模型派单、未发布版本。本机迁移和远程同步在交付时另行核验。

## 待确认术语

无。
