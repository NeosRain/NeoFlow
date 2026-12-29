# 一个 QQ 机器人联系多个会话

在 NeoFlow 左栏打开「消息中心」。这里显示 QQ 桥连接状态、待答问题、会话和最近记录。连接状态表示最近 30 秒收到原桥心跳。平台接受消息、主人回答、具体会话领取是三个独立的状态。

## 在手机上

| 发给机器人 | 结果 |
|---|---|
| `/会话` | 列出已绑定的会话，可加页码 |
| `/待答` | 查看等待你回答的问题，主动通知失败时也能查收 |
| `/待答 Q7` | 查看详情，长消息可用 `/待答 Q7 2` 翻页 |
| 引用问题并回复，或发送 `Q7 先做离线语音` | 答案只送回发问的会话。引用识别失败请单独用编号 |
| `@输入法 加上手柄确认` | 给指定会话留一条消息，等待它在检查点领取 |
| `/接问 桌面评审 完整会话ID` | 接入 CC Desk 当前正在等待回答的一道题，使用独立别名。答完且原端确认后释放临时绑定 |

引用和编号冲突时不会猜。存在绑定时，裸答“可以”会提示你明确目标。旧桥的项目、模型、状态、停止等明确指令保留。旧项目可用精确的 `@项目名 内容`，相同别名优先按消息中心处理。旧项目路径仍走原桥的模型和费用策略。新入口只转文字，不代审批、不发送给其他联系人。

## Claude 和 Codex 长期会话

1. 在消息中心点「绑定会话」。填写平台、方便在手机上输入的别名、完整会话 ID 和此次接入的唯一轮次标识。这里的轮次是本机连接标签，换轮前请解绑、换一个新标签。解绑会使该绑定未完成的问答失效。
2. 只为这一条会话启动一个专用的 stdio MCP 服务。客户端的 command 选已安装的 `neoflow.exe`，args 如下。替换示例值。不要把同一个固定会话的参数放进全局共享的工具配置。

```json
["message","mcp","--alias","输入法","--session","完整会话ID","--turn","design-01"]
```

3. 给智能体说明「需要决策时用 ask_owner 提问，指定稳定的 key 和简短 text。在关键步骤或等答时用 poll_answer 取消息，阅读后再用 ack_message 确认 id。只在我要求时用 notify_owner 通知。」单次工具最多等 20 秒。不要在没有新工作的情况下反复调用模型。
4. 收件箱按会话排队。未确认可重读，处理时按消息编号去重。智能体停着时留言会保留。再运行该会话时调用领取工具即可。这里不接管任意运行中的桌面线程，也不自动续开付费轮次。

已能运行本机命令的会话也可以不用配置 MCP。下面展示在当前 Codex 会话中的调用，实际提问会进入 QQ 发送队列。Claude 也可使用该命令，provider 换成 claude。缺少宿主环境变量时每条命令都要附加 `--session` 和完整 ID。

```powershell
neoflow message bind --alias 输入法 --provider codex --turn design-01
'先做离线语音还是剪贴板？' | neoflow message post --alias 输入法 --turn design-01 --key feature-1
neoflow message poll --alias 输入法 --turn design-01 --wait 60
# 核对上一步返回的实际编号再确认
neoflow message ack --alias 输入法 --turn design-01 --id Q7
```

### CC Desk 原生问题

CC Desk Tunnel 本机客户端和服务端需已连接。可用 `ccdt sessions --all --json` 在本机核对 ID。仅对 `awaiting_answer` 状态下单道 AskUserQuestion 使用 `/接问`，在 QQ 用 Q 编号或引用答题。它无需 Claude 远程执行脚本，原生工具批准、计划和多题请求仍在 CC Desk 内处理。专用别名只用于这道题，勿向其发普通留言。平台回答会让原有任务继续。

系统复核会话、时间和题面，并在客户端选定实际提交对象之后，再比对原生轮次、题号与选项。旧的“答 选项”不再对当前会话盲答。若原题改变或结果不明，先去原会话核对。系统不会自动重答。答复从本机子进程的标准输入传入，仍应避免填写敏感信息。

目前只验证过 CC Desk Tunnel 0.3.33 的一个 Windows 构建。它的公开命令不能指定原题，适配器在独立子进程中用 [Node 模块加载钩子](https://nodejs.org/api/module.html#moduleregisterhooksoptions) 给已核对的入口附加原题检查，不改写客户端文件。原生审批、题型和答案数量检查保持生效。版本摘要或检查点不匹配时停止原生接问，更新后需重新验证。可在原端处理或使用专用 MCP。

## 断线、换绑和恢复

- 解绑后同名旧项目不会自动接手迟到的留言。如果旧数据库缺少解绑历史，系统可能要求重新绑定。重用别名后如果平台时间缺失、早于绑定或无法分辨先后，请用 `/会话` 核对目标，再发新消息。
- CC Desk 原生问题和临时绑定在同一事务保存。状态查询暂时失败会再核对。问题已改变或答复投递结果不明时，桌面置顶「待核对」。请到原会话查明结果，确认处理完毕后解绑。不自动重复作答。
- 桌面刷新失败时显示状态未知，停止提交。切换到其他栏目再返回会保留草稿。原目标消失时，草稿可以复制，不会自动转给同名新会话。关闭程序会清除未发草稿。
- 升级前先核对和处理旧版仍在等待的原生临时问题。旧接问缺少原题编号，升级后会暂停转交，需要在原端核对后解绑、重新接问。升级时同步替换新旧名称的 CLI 和桌面端。旧程序无法校验未绑定会话的脚本通知。先退出旧版，再运行安装程序和下方接线命令。

## 本机脚本进度

在桌面「消息中心」查看「脚本进度」。这里展示最近 100 次运行的最新状态，记录较多时可搜索项目、运行编号或记录编号。结束后可下载 Markdown 回执。只在本机记录，不执行脚本，不调用模型，也不自动发 QQ。需要推送时另外使用下节的 `message notify`。

```powershell
neoflow message report --project 课程 --job 渲染-001 --seq 1 running "正在生成预览"
neoflow message report --project 课程 --job 渲染-001 --seq 2 done "横竖两版已完成"
neoflow message progress --project 课程
neoflow message progress --id 记录编号
neoflow message overview
```

- 项目和运行编号共同确定一次运行，分别限 50 和 128 个字符。正文最多 2000 字，可传 `-` 从标准输入读取。
- 序号为递增的非负整数。同序号、迟到事件和终态后的事件会返回原编号，不改变记录。终态为 `done`、`failed` 或 `cancelled`，重跑请换运行编号。
- 上报返回 `id`。列表按更新时间降序排列，先按项目过滤，再取最近 100 条。更早的记录可用编号查询。本机 `message overview` 包含 `progress`，读取失败时返回 `progress_error`。桥的 RPC、专用 MCP 和 QQ 发件箱均不包含进度。
- 记录明文保存在根目录的 `script-progress.json`。请妥善保管。没有新文件时只读原 `desk/tasks.json` 中的脚本记录，首次接受新事件时连同历史保存。原文件和旧回执留在原处。升级时请一起替换新旧程序入口，避免旧版本继续写原库。
- 原 `neoflow task report` 和 `aineo task report` 兼容。按键外设仍可使用 `task list`、`task say` 和 `task stop-voice`。列表只含脚本，未指定播报文字时只读状态数量。其余旧任务命令已移除。独立的模型控制台、CC Desk 原生接问不受影响。

## 本机脚本通知

外部脚本将 UTF-8 正文通过标准输入交给 `neoflow message notify --source 生成器 --key 日报-1`，无须绑定会话。也可调用桥随附的 PowerShell 脚本。以下命令只在确实要发给已绑定主人时执行。

```powershell
'日报已生成' | & "$BridgeDir\neoflow\notify.ps1" -Source 生成器 -Key 日报-1
```

来源最多 64 字符，不含空格、控制符、@ 或斜杠。编号最多 256 字符，建议使用任务 UUID。正文限 1 至 2000 字符，不能全为空白。使用同一来源、同一编号、同一正文重试会返回已有 N 编号，改正文会被拒绝。每次新任务都要换编号。回执池保存至多 4096 条，旧的已结算编号可能被淘汰。N 编号表示本机已入队，平台结果在消息中心查看。

旧文件仅供迁移。原桥每 15 秒将 `outbox.txt` 原子改名为带唯一编号的 `.ready` 文件。入队确认后才移除，入队不明沿用同一编号重试。图片、超长或无效文本保存在 `.review`，历史 `.pending` 一律先人工核对，均不自动发送。禁用适配器时保留原文件。仍写同一文件的外部程序在认领前可能相互覆盖，必须从写入端改用上面的通知接口。

## 接入已有 QQ 桥

只支持本机这类已有的官方单聊桥，需要 Node.js 24、现有 bridge.mjs 和唯一已绑定的主人。桥保留平台凭据、QQ 连接和已有 ccdt 配置。安装器会校验原桥版本、备份原文件，保留开关和原配置。只在本机可信目录使用。示例用两个变量分别指定原桥目录和已安装 CLI 的完整路径。

```powershell
node integrations/qq/install.mjs $BridgeDir $NeoFlowExe --check
node integrations/qq/install.mjs $BridgeDir $NeoFlowExe
```

重启已有桥一次，确保只运行一个实例。不要另开第二个机器人。要停用消息中心，把原桥下 `neoflow/link.json` 中的 enabled 设为 false 并重启原桥。要回到原代码，先停桥、核对 `neoflow/bridge.original` 和现有改动，再恢复此备份。更换主人或程序路径前先核对未发记录，安装器会拒绝静默换绑。

真实正文存本机根目录的 `messages.json`，不加密。请保护目录权限，不要同步到公开目录。桥只记录新入口的编号和结果。原桥旧指令仍遵循原日志策略。此能力适用于相互信任的本地进程，专用 MCP 限制每个工具连接的目标；本机有权限读写根目录的程序仍可直接调用管理命令。

最多 64 个活动绑定、512 条记录，优先淘汰已领取或失效记录。待答问题 7 天后失效。发送中断超 120 秒会显示结果不明。仅在核对后手动重发，可能产生重复通知。主动推送受 QQ 平台限制。参见 [QQ 消息规则](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html)、[单聊事件](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_message_create.html) 与 [发送回执](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_messages.post.html)。

## 被动长测

```powershell
node integrations/qq/soak.mjs --home $NeoFlowHome --pid-file $BridgePidFile --out $ReportDir
```

传入安装根目录、只含桥进程号的文本文件、安装根目录之外的独立验收目录。默认每 30 秒采样，24 小时后结束。重启桥时更新进程号文件。可预先登记验收目录内的 `planned.json` 数组，各项的 from、to 使用 Unix 秒。观察器不管理桥、不连接 QQ、不采集正文。查看 `report.md` 的缺样、间断和进程更替。休眠和关机可能导致缺样，健康采样不能证明单条消息送达。

## 验证

运行 `cargo xtask gate`，工作区测试之后自动用本次编译的命令行程序跑 QQ 桥隔离联调。手工复测发布版时，将 `NEOFLOW_TEST_BIN` 指向发布版 neoflow.exe，再运行 `node --test integrations/qq/*.test.mjs`。单独运行 Node 测试而未指定程序时，会跳过依赖该程序的用例。