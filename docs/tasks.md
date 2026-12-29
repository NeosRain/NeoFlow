# NeoFlow 任务中心

从桌面左侧打开「任务中心」。任务列表、每日次数和 Markdown 回执由桌面与命令行共用。命令行无需打开桌面，无需启动单独的网页服务。

## 第一次使用

1. 新建任务时填写项目，选择「离线演练」验证回执。演练只回显内容。
2. 需要真实回答时选择已就绪的本机模型。桌面支持为已登记的 local-ai 启动一个单独的 9B 实例。确认内存足够后点击启动，等待在线再提交。用完点击停止，不会连带停止原模型服务。35B 由原面板手动管理。
3. 也可用 CC Desk 人工交接。先生成本地交接单，核对文字后自行在 CC Desk 处理，再导出会话 Markdown。在对应交接任务回填，或作为单独答复导入。导入只提取最后一轮可见答复，注意检查会话是否完整。不会自动向外发送。
4. 在回执区筛选项目和状态、按编号查找、下载或朗读。列表范围为最近 100 条。播报进度仅朗读数量，主动朗读答复时最多取前 120 字。需要 Windows 本机普通话语音。
5. 文字上限 2000 字，本地推理最多回复 512 个 token。相同项目、目标与文字自动复用原任务。需要新一轮时用新的 --key，重试同一次请求则保持原值。

## 命令行

```powershell
neoflow task --help
neoflow task submit --target demo --project 课程 "整理重点"
neoflow task list --project 课程
neoflow task get 任务编号
neoflow task receipt 任务编号
neoflow task say
neoflow task stop-voice
neoflow task quota 20
neoflow task model start
neoflow task snapshot
neoflow task submit --target 9b --project 课程 "用一句话解释蒸发"
neoflow task model stop
neoflow task submit --target cc --project 课程 "复核这份课程大纲"
neoflow task import-cc 会话.md --id 任务编号
```

命令行标准输出为 JSON，错误写入标准错误。提交返回编号，执行结果以 get 返回的 status 为准。命令行若取得工作队列会先处理排队任务，已有其他进程正在处理时只入队。命令行提交和朗读可把正文换成 - 从标准输入读取。请避免把个人资料放进命令行历史。

## 让其他项目上报进度

```powershell
neoflow task report --project 课程 --job 渲染-001 --seq 1 running "正在生成预览"
neoflow task report --project 课程 --job 渲染-001 --seq 2 done "横竖两版已完成"
```

每次独立运行换一个 job，同一运行保持项目和 job 不变，seq 递增。终态可以是 done、failed 或 cancelled。重复、过期和终态之后的事件不会覆盖已记录的结果。上报只记录外部进度，不执行外部脚本，不消耗模型次数。

## 数据与运行边界

- 根目录按 NEOFLOW_HOME、AINEO_HOME、程序目录依次确定。任务存在 desk/tasks.json，回执在 desk 下。它们包含明文任务与答复，备份时请退出写入程序并妥善保管整个目录。
- 每日上限为 0 到 1000。模型服务连接后、发起实际推理前登记一次。发出请求后断线、超时或取消仍可能消耗计算资源。取消会使本机放弃等待和写入迟到的回答。服务端是否立即停算取决于推理服务。中断任务不自动重发。
- 任务专用 9B 使用 local-ai 清单中已登记的 llama-server.exe 和 -m 或 --model 指向的 GGUF。使用固定回环端口 18771，别名 qwen-local。35B 使用回环端口 18766，别名 qwen4-abliterated。任务中心不读取原服务凭据，也不设置 HTTP 代理或自动转到外部服务。模型进程独立于桌面，关闭窗口后可用 task model stop 停止。
- 旧原型使用的网页和 Python 服务不再需要。原 flow.py submit、report、get、retry、cancel、say 等改用 neoflow task 下同名子命令。去掉 --wait 后用 get 查询最终结果。视频制作继续由拾页负责。