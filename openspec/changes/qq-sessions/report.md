# QQ 会话编号交付报告

新增两个平台的会话目录与持久编号。桥在已核验的单聊里处理编号，原有绑定和 Q 编号不触发直接投递。验收使用临时目录、合成事件和独立 CLI 测试程序。

### 红

首次分别运行 `node --test integrations/qq/sessions.test.mjs` 和 `node --test integrations/qq/providers.test.mjs`，两次均以 1 退出，缺少对应实现模块。追加丢库、同名和预览测试后又分别复现以下失败，退出码均为 1。

```text
Error [ERR_MODULE_NOT_FOUND]
✖ 编号库意外丢失时不复用旧号码
✖ 同名预览和回执给出区分标记并保留数字开头的别名
ℹ fail 2
✖ 预览明确提示需先在原端操作的会话
ℹ fail 1
```

### 绿

`NEOFLOW_TEST_BIN` 指向工作树编译的 CLI，运行 `node --test integrations/qq/*.test.mjs`，退出码 0。

```text
ℹ tests 71
ℹ pass 71
ℹ fail 0
ℹ skipped 0
```

### 核对和限制

- 两端只读列表及混合首页均已在本机核对，未在真实会话中启动任何测试轮次。
- Codex 目录取决于桌面版的本机库结构。CC Desk 依赖现有客户端连接。任何一端不可用时，保留另一端的明确地址。
- 直接投递的回执描述平台是否接受或排队，模型执行结果仍留在原端。重启不自动重投。详见 ADR 0019。
- 待确认术语无。
