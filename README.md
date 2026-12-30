# NeoFlow

> 在一个窗口管理 AI 软件、处理会话消息和跟踪脚本进度。也可以通过命令行操作。

**目前支持 Windows x64。** NeoFlow 原名 aineo。公开版 v0.1.0 仍使用旧名称，消息中心和更名在本仓库源码中，尚未发布。

## 消息中心

复用已有 QQ 机器人，连接 Claude 与 Codex 的独立会话。在 QQ 发 `/会话`，找到目标后发 `@编号 内容` 继续工作。也可按问题编号答复、给已绑定会话留言，或在桌面处理待答问题。详见 [接入与使用说明](docs/messages.md)。新功能尚未发布到公开安装包。

脚本也可以将进度上报到消息中心。进度只保存在本机，无需绑定 QQ 或启动模型。

```powershell
neoflow message report --project 课程 --job 课件-1 --seq 1 running "正在排版"
neoflow message report --project 课程 --job 课件-1 --seq 2 done "课件已生成"
neoflow message progress --project 课程
```

参见[脚本进度与旧命令兼容](docs/messages.md#本机脚本进度)。

## 软件管理

- **放进来就能管**：每个软件一个文件夹、一份 `aineo.toml` 清单，有清单就自动出现。已有的软件可以原地登记，不用搬家，也照样能单独双击运行。
- **直接改设置**：清单里声明了设置项、开关和操作，就能在 NeoFlow 里改软件自己的配置文件，写入前自动备份。
- **安装和更新**：从软件目录或作者的 GitHub Release 安装，校验 SHA256。每天检查一次更新，只提醒，不自动装。
- **桌面界面和托盘**：启动、停止、改设置、看日志。适配过的软件可以共用一个托盘图标。
- **配置方案**：导出、预览、套用别人分享的配置，随时撤回。
- **API 连接**：key 存在 Windows 凭据管理器，从 NeoFlow 启动软件时自动提供给它。
- **给 Agent 用**：内置 MCP Server，Agent 可以安装、启动、改设置，每次改动都有记录。

## 安装

体验未发布功能请先按下方说明从源码构建。以下命令安装最新公开版。先[查看安装脚本](install.ps1)，确认信任来源后在 PowerShell 运行。

```powershell
irm https://raw.githubusercontent.com/NeosRain/NeoFlow/main/install.ps1 | iex
```

新装默认使用 `%LOCALAPPDATA%\Programs\NeoFlow`。检测到旧版默认安装时沿用旧目录。升级前先从托盘退出并关闭 MCP 服务，再运行同一命令。详见[指定目录、升级、卸载和权限风险](docs/install.md)。

## 兼容旧版

新版脚本安装后，从开始菜单打开 NeoFlow，或新开终端运行 `neoflow version`。历史脚本使用的 `aineo.exe` 和 `aineo-desktop.exe` 仍然可用。通过旧更新器升级或手动解压新版发行包后，目录里只有这两个旧文件名。请在该目录运行 `.\aineo.exe setup` 补齐新入口。

CLI 和桌面按 `NEOFLOW_HOME`、`AINEO_HOME`、程序所在目录的顺序确定根目录。沿用原目录即可读取软件和配置。清单仍叫 `aineo.toml`，`aineo://` 链接、凭据和历史登记仍然有效。

## 常用命令

```powershell
neoflow catalog list                  # 看软件目录
neoflow install BurntSushi/ripgrep    # 从 GitHub Release 安装
neoflow register D:\tools\my-app      # 登记已有的软件
neoflow new 刷题助手                   # 新建自己的软件
neoflow list                          # 列出软件
neoflow settings <ID>                 # 看设置项、开关和操作
neoflow set <ID> <设置项> <值>         # 改设置，自动备份
neoflow run <ID>                      # 启动
neoflow check                         # 检查清单，指出哪里要改
neoflow mcp                           # 作为 MCP Server 运行
```

完整列表见 `neoflow --help`。

## 让 AI 适配软件

跟 AI 说：「请读 `neoflow guide`，给这个软件写清单，列出可改的设置、开关和操作，运行 `neoflow check <ID>`，改到没有『必须改』。」规范全文见[接入规范](docs/integration.md)，清单字段见[清单格式](docs/manifest.md)。

## 构建

需要 Rust。桌面界面还需要 pnpm，而且要先构建前端，Rust 部分才能编译。最后一行用 PowerShell 7 读取 UTF-8 安装脚本。

```
cargo build -p neoflow-cli           # 只构建命令行
pnpm --dir apps/desktop install    # 首次构建桌面界面前运行
cargo run -q --bin neoflow -- dev gate    # 构建前端，再跑格式、clippy 和全部测试
cargo run -q --bin neoflow -- dev package # 打包到 work/dist
pwsh -File .\install.ps1 -Source .\work\dist  # 安装本地构建，先退出旧程序和 MCP 服务
```

开发命令已经合入主程序。在项目目录运行新版 `neoflow dev --help` 可查看登记、工作树、测试、派单和合入等命令。详见[开发流程](ai/README.md)。

更多文档见 [docs](docs/README.md)。

## 许可

MIT
