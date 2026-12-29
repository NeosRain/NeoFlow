# 单桥 24 小时被动长测

## 运行

从稳定目录使用 Node 24 执行。单独给观察器留一个不在 NeoFlow 安装根内的验收目录。桥 PID 文件应由桥的启动方维护，只包含唯一 PID，支持 UTF-8、UTF-16 LE BOM 和换行。进程按 PID 查询，核对进程名为 node，记录启动时间；不扫描其他进程、不读取命令行或凭据。更新 PID 文件时必须指向同一个桥的实际进程。

```text
node soak.mjs --home <NeoFlow安装根> --pid-file <桥PID文本文件> --out <验收目录> [--seconds 86400] [--every 30]
```

默认 24 小时，每 30 秒一个采样点，共 2880 个点。短测可传更小的正整数秒数。每个时隙最多采一次，按完成时间归档。首次启动只用新目录。重新运行同一命令可从验收目录继续，截止时刻不变，满期退出。同一验收目录只能运行一个观察器。基于 Node 内置 `node:sqlite` 独占锁，Node 24 会打印实验性功能提示。

维护计划可选。在验收目录写入 `planned.json`，为 JSON 数组，每项的 `from`、`to` 为 UTC Unix 秒，区间左闭右开。提前声明，采样时读取，缺省按没有计划处理。示例如下。

```json
[{"from":1780000025,"to":1780000065}]
```

## 证据和解释

- `observations.sqlite` 即时提交每个样本，停止观察时释放锁。`report.md` 和 `state.json` 每个样本分别原子更新。满期导出 `samples.ndjson`。
- 正常要求 Unix 秒心跳年龄在 0 到 29 秒且对应进程存活。心跳已过期、缺失或明确观察到进程退出记为间断。无效 PID、未来心跳、查询异常等不能确认的信息记为不明。若 PID 被另一 Node 进程复用，只能记录到进程更替，须核对 PID 文件来源。重启依据相邻可识别进程的 PID 与创建时间判定。单独统计计划窗口内的启动和间断，不从记录扣除。
- 缺样单独计数。采样间隔过长可能是休眠、关机、时钟跳动或观察器停顿，不能据此推断桥持续在线或离线。发生系统时钟回退时暂停。本机桥健康比例仅用于样本，无法证明平台消息真实送达。
- 隐藏的 PowerShell 只按指定 PID 查询，8 秒超时。每个进程用累积 CPU 毫秒和私有内存字节记录资源读数。仅对同一进程、相邻且间隔不超过 1.5 个周期的样本累加 CPU 用时差。观察器不发送 QQ 消息、不创建或重启桥，不读取聊天或凭据。

### 红

`node --test integrations/qq/soak.test.mjs` 首次因 `ERR_MODULE_NOT_FOUND` 失败。补充两项边界场景，首次执行退出码 1。

```
✖ 进程查询跨越休眠时不能把旧读数当作唤醒后的存活证据
✖ 允许把桥 PID 放在独立验收目录，已有非观察器报告不能被覆盖
ℹ tests 2
ℹ pass 0
ℹ fail 2
```

### 绿

`node --check integrations/qq/soak.mjs` 与 `node --test integrations/qq/soak.test.mjs` 均退出 0。测试使用进程替身、模拟时钟和临时目录，覆盖离线恢复、重启、休眠、超时、隐私、重启续测和互斥。

```
ℹ tests 8
ℹ suites 0
ℹ pass 8
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
```

单独将 PowerShell 查询替换为内存中的合成进程对象，验证隐藏执行和字段序列化。没有查询真实进程、启动正式长测或访问真实设备。

### 待确认术语

无。

## 旧通知兼容入口

旧桥保留原消息独立回复上下文。定时入口改为无参数的 `drainLegacy()`，只把 `outbox.txt` 同目录原子重命名为 `outbox-<UUID>.ready`，通过 `script_notify` 将稳定编号和正文送入消息中心。只有收到合法的 N 编号且文件未被改写才删除该文件。判定为入队不能据此宣称 QQ 已送达。没有读取或发送历史 `.pending`。超长、疑似图片引用、非法 UTF-8、空白以及处理期间改写的文件均保留为 `.review`，由主人检查。

旧的单文件写入者在桥独占认领之前仍然可能相互覆盖。生产脚本应直接使用 CLI 通知。单文件兼容入口只能保护已完成认领的内容。

### 红

修改合约后的首轮 `node --test integrations/qq/legacy.test.mjs` 使用隔离可执行文件，退出码 1。

```
ℹ tests 6
ℹ pass 0
ℹ fail 6
```

### 绿

`NEOFLOW_TEST_BIN` 指向本轮 debug 的 neoflow.exe，测试复制可执行文件至临时根目录，使用合成配置。首次入队后模拟回执丢失，重新建立两个本地适配实例并发恢复同一文件，真实 CLI 的 overview 验证没有绑定、只有一条通知，claim 仅能领取一次。未开启 QQ 网关或真实投递。`node --check`、`node --test integrations/qq/legacy.test.mjs` 和本组 `git diff --check` 退出 0。

```
ℹ tests 6
ℹ suites 0
ℹ pass 6
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
```
