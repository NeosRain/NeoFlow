# 旧通知迁移和长期运行验收

## 交付与范围
按分工复核真实调用方。检查开发目录、视频工作区、应用、用户脚本、自动化和计划任务。发现的旧发送入口是桥本身的通知定时器及兼容适配器。项目控制脚本负责启动和切换项目，不写通知。未找到其余活跃单文件写入方。未联网发送消息，也未启动模型轮次。脚本核心与两个 PowerShell 版本见 report-core.md，长测与旧通知见 report-soak.md。

## 红
- 原生复测的旧接口未带原端题号。相同文本和时间换题、最终提交前换题两项失败。
- 原宿主副本在旧安装器下未生成 v3。后续复核补测旧通知丢失回执后再发生改写。
```text
✖ 换成同文同秒的新问题也不能转交
AssertionError [ERR_ASSERTION]: Missing expected rejection.
✖ 复核后换题，提交时仍必须核对原生题号
Error: 原题已失效
AssertionError [ERR_ASSERTION]: assert.ok(version.includes('NeoFlow QQ v3'))
✖ 入队回执丢失后再改写旧文件，重启只能保留待核对
ℹ fail 1
```

## 绿
- 发布版 CLI 隔离测试、实际旧宿主副本与只读原端状态检查，均退出 0。二次安装以及停用时原文件保留均已核对。原端提交仅在合成客户端验证。
```text
node --test integrations/qq/*.test.mjs
ℹ tests 60
ℹ pass 60
ℹ fail 0
ℹ skipped 0
PASS actual v2 to v3, disabled and repeated upgrade
PASS upgraded actual host (fake platform/client), slow response stayed on original, independent legacy outbox, failed notification retained
{ same: true, state: 'idle', guard: true }
```
- 打包成功。升级前临时接问绑定为零。CC Desk 只在已验证构建使用附加校验，入口变更停止原生提交。没有修改第三方客户端文件。
- 24 小时观察器已在后台启动，前 17 个采样健康。它记录采样间断和计划维护，不能证明平台送达。此处不宣称全天测试已经完成。
- 硬件项目另行修复端口消失导致面板退出的异常，13 项测试及 3 项仿真联调通过。未做真板和目标固件编译。
- 已结算请求的去重受 4096 条回执池限制。未纳入扫描的外部脚本如果继续写同一个文件，桥认领之前仍可能发生覆盖。
