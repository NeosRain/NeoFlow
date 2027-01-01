# 项目、资源与设备

## 从已有项目开始

1. 打开「资源库 → 登记资源」。Skill 可拖入含 SKILL.md 的目录。组件和环境选本机文件或目录，软件从「我的软件」选择，设备填已有的 AVD 名称或设备序列号。
2. 打开「我的项目 → 添加项目」。选择「登记已有目录」可拖入现有工程。填写名称和目标，选择资源，展开「调整工作流」修改步骤或另存模板。新项目在 NeoFlow 根目录的 projects 下创建目录及 AGENTS.md、CLAUDE.md，脚手架和组件接入由实际开发者完成。
3. 点开项目，切换到「本轮推进」。卡片显示已完成步骤和最新脚本状态。「编辑项目」可记阻塞、完成条件和下次再做的内容。交接对象是一条记录。消息中心沿用独立的会话绑定和投递方式。
4. 「关系画板」可以点项目看引用，也可以点资源看使用方。合并保留来源记录及两个目录，撤销合并可恢复。移除只清理归档登记。关联资源由多个项目和模板共用，解除引用后才可移出资源库。

## 让 Agent 接手

所有入口应使用同一根目录。项目 ID 从详情中的「工作流与交接」或以下命令查看。既有项目的指引由使用者自行维护，可以直接把查询指令交给 Agent。

```powershell
neoflow project list
neoflow project brief p2
neoflow message report --project "示例" --job build-01 --seq 1 running "正在构建"
```

脚本按项目名称精确匹配，桌面每三秒读取消息中心最近一百条进度。指引中的资源路径仅供本机使用。项目步骤和脚本结果分别记录，完成步骤由使用者确认。

## 共用设备

```powershell
neoflow project borrow p2 r1 session-a
neoflow project release q3 session-a
```

示例中的项目、资源和票据 ID 要换成实际返回值。每个会话使用独有的 owner。重复申请可查位置。只有 position 等于 0 时才可使用 target 指向的设备。使用方负责连接、验证、清理本次测试数据和归还。等待时可凭票取消。会话中断时先确认相关进程已经结束，再在「资源库 → 设备队列」归还。每个根目录有一个共用名额，其他程序需要接入这套借还流程才能参与排队。

主 MCP 提供 list_projects、borrow_device、release_device。CLI 也可用 `neoflow project edit` 提交单个 JSON 操作。用 `--revision` 指定读取时的版本可防止覆盖其他窗口的更新。

```powershell
neoflow project edit '{"action":"note","text":"补充平板验收"}'
```

看板、模板和队列保存在根目录 projects.json。工作流模板保存步骤和资源引用，套用后可独立调整。
