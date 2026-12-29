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

系统再次比对会话 ID、更新时间和问题。CC Desk 的 answer 没有提供原子校验轮次参数，请避免手机和桌面同时答同一道题。若原问题改变或原端接收结果不明，先去原会话核对。系统不会在结果不明时自动再次提交。个人答复经本机 ccdt 命令传参，请勿填凭据等敏感信息。

## 断线、换绑和恢复

- 解绑后同名旧项目不会自动接手迟到的留言。如果旧数据库缺少解绑历史，系统可能要求重新绑定。重用别名后如果平台时间缺失、早于绑定或无法分辨先后，请用 `/会话` 核对目标，再发新消息。
- CC Desk 原生问题和临时绑定在同一事务保存。状态查询暂时失败会再核对。问题已改变或答复投递结果不明时，桌面置顶「待核对」。请到原会话查明结果，确认处理完毕后解绑。不自动重复作答。
- 桌面刷新失败时显示状态未知，停止提交。切换到其他栏目再返回会保留草稿。原目标消失时，草稿可以复制，不会自动转给同名新会话。关闭程序会清除未发草稿。
- 旧脚本仍可通过原桥的 `outbox.txt` 写通知。桥接手文件后每条独立处理，只有全部发送确认才移除。失败或中断留下 `outbox-*.pending`，先核对 QQ 收件记录，不要直接批量重发。两个旧脚本在桥读取前同时写同一文件仍会互相覆盖。新接入优先用专用 MCP 或 `message post`。

## 接入已有 QQ 桥

只支持本机这类已有的官方单聊桥，需要 Node.js 24、现有 bridge.mjs 和唯一已绑定的主人。桥保留平台凭据、QQ 连接和已有 ccdt 配置。安装器会校验原桥版本、备份原文件，保留开关和原配置。只在本机可信目录使用。示例用两个变量分别指定原桥目录和已安装 CLI 的完整路径。

```powershell
node integrations/qq/install.mjs $BridgeDir $NeoFlowExe --check
node integrations/qq/install.mjs $BridgeDir $NeoFlowExe
```

重启已有桥一次，确保只运行一个实例。不要另开第二个机器人。要停用消息中心，把原桥下 `neoflow/link.json` 中的 enabled 设为 false 并重启原桥。要回到原代码，先停桥、核对 `neoflow/bridge.original` 和现有改动，再恢复此备份。更换主人或程序路径前先核对未发记录，安装器会拒绝静默换绑。

真实正文存本机根目录的 `messages.json`，不加密。请保护目录权限，不要同步到公开目录。桥只记录新入口的编号和结果。原桥旧指令仍遵循原日志策略。此能力适用于相互信任的本地进程，专用 MCP 限制每个工具连接的目标；本机有权限读写根目录的程序仍可直接调用管理命令。

最多 64 个活动绑定、512 条记录，优先淘汰已领取或失效记录。待答问题 7 天后失效。发送中断超 120 秒会显示结果不明。仅在核对后手动重发，可能产生重复通知。主动推送受 QQ 平台限制。参见 [QQ 消息规则](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html)、[单聊事件](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_message_create.html) 与 [发送回执](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_messages.post.html)。

## 验证

运行 `cargo xtask gate`，工作区测试之后自动用本次编译的命令行程序跑 QQ 桥隔离联调。手工复测发布版时，将 `NEOFLOW_TEST_BIN` 指向发布版 neoflow.exe，再运行 `node --test integrations/qq/*.test.mjs`。单独运行 Node 测试而未指定程序时，会跳过依赖该程序的用例。