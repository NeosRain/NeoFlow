//! 开发工作流命令：`neoflow dev <命令>`。
//! 流程与分工见 ai/README.md。

mod dispatch;
mod gate;
mod land;
mod package;
mod session;
mod util;

const USAGE: &str = "用法：neoflow dev <命令>
  begin <ID> [--main]           按已提交规格登记路径，主会话使用 --main
  active                        查看共享占用（主会话一个、普通派单三个）
  finish <ID> --evidence <说明>  保存证据并释放登记
  recall <词...>                 查问题索引和工作日志
  package [--skip-build --from <目录>]  打包 Windows 程序和校验文件
  gate                          门禁：fmt --check、clippy -D warnings、test，回执写进 work/gates/
  worktree <ID>                 为变更开工作树 work/ch-<ID>（分支 ai/<ID>）
  dispatch <ID> [--effort low|medium|high] [--model M] [--resume]
                                把 openspec 变更派给 Codex，立即返回运行目录
  status [ID]                   看派单进度（status.txt 最后一行）
  land <ID> -m <说明> [--keep-spec] [--no-push] [--no-trailer]
                                合入：提交工作树 → 合 main → 门禁 → 合入 → 归档规格 → 清理 → 推送";

pub fn run(args: &[String]) -> util::Res {
    let rest = args.get(1..).unwrap_or_default();
    match args.first().map(String::as_str) {
        None | Some("--help" | "-h" | "help") => {
            println!("{USAGE}");
            Ok(())
        }
        Some(op @ ("begin" | "active" | "finish" | "recall")) => session::run(op, rest),
        Some("package") => package::run(rest),
        Some("gate") => gate::run(),
        Some("worktree") => util::worktree_command(rest),
        Some("dispatch") => dispatch::run(rest),
        Some("status") => dispatch::status(rest),
        Some("land") => land::run(rest),
        _ => Err(USAGE.into()),
    }
}
