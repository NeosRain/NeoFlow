# NeoFlow 品牌与发行兼容

## 实现

- 两个 Rust 包各用同一个库和两个很薄的程序入口。默认启动 `neoflow` 和 `neoflow-desktop`，旧命令也能由 Cargo 独立构建。发行构建只选两个新入口。
- 产品名、桌面窗口、托盘提示、帮助、版本和开始菜单显示 NeoFlow。保留内部 crate、Tauri 标识、MCP 服务名、旧协议、清单、登记键、凭据空间和原远端。
- 两端共用 `Home::from_env`，依次读取非空的 `NEOFLOW_HOME`、`AINEO_HOME`，最后使用程序所在目录。旧测试清除可能继承的外部根目录变量。
- 历史更新器要求 `aineo-*-x86_64-windows.zip` 内只有两个旧名。打包时把新程序以旧文件名写入 ZIP 并生成 SHA256。新脚本校验后为每个程序写入两份相同内容，统一检查占用、备份和失败恢复，自更新复用该脚本。
- 手动解压新版发行包或通过旧版更新器升级时，只有两个旧名。显式运行 `.\aineo.exe setup` 会独占创建缺失的新入口并登记开始菜单，失败回滚本次新增文件。日常启动不会补文件。升级仅清理指向同目录旧桌面的历史快捷方式，保留其他目录的旧入口。README 已说明差异。

## 红灯

均为退出码 1，以下为测试输出节选。

```text
cargo test --locked -p aineo-cli --test brand
test 新旧命令版本和帮助一致 ... FAILED
  left: "aineo 0.1.0"
 right: "NeoFlow 0.1.0"
test 新变量优先且兼容旧清单 ... FAILED
  left: String("old")
 right: "new"

cargo test --locked -p aineo-cli --test brand --test install_script --test self_update --no-fail-fast
test 新装到指定目录 ... FAILED
test 重复运行只换程序 ... FAILED
test 正在运行时停下 ... FAILED
test 等待退出后替换 ... FAILED

cargo test --locked -p xtask --bin xtask package::tests
test package::tests::打包产出压缩包和校验 ... FAILED

cargo test --locked -p aineo-core --lib -- setup::tests tray::tests
test tray::tests::悬停提示按运行和更新数拼文字 ... FAILED
test setup::tests::安装写入入口 ... FAILED
test setup::tests::卸载清理入口 ... FAILED

cargo test --locked -p aineo-core --lib -- setup::tests
test setup::tests::旧压缩包手动解压仍可设置入口 ... FAILED

cargo test --offline --locked -p aineo-core --lib -- setup::tests::同名快捷方式
test setup::tests::同名快捷方式属于其他软件时不覆盖 ... FAILED
```

## 绿灯

以下命令均退出 0。

```text
cargo test --offline --locked -p aineo-cli --test brand --test install_script --test self_update --test check
brand            2 passed; 0 failed
check            2 passed; 0 failed
install_script   8 passed; 0 failed
self_update      2 passed; 0 failed
test 最后一个文件占用时回滚全部新旧命令 ... ok
test 重复运行只换程序 ... ok

cargo test --offline --locked -p aineo-core --lib -- setup::tests tray::tests home::tests
test setup::tests::旧压缩包手动解压仍可设置入口 ... ok
test setup::tests::旧包设置失败时不残留新副本 ... ok
test setup::tests::同名快捷方式属于其他软件时不覆盖 ... ok
test result: ok. 31 passed; 0 failed

cargo test --locked -p xtask --bin xtask package::tests
test package::tests::打包产出压缩包和校验 ... ok
test result: ok. 1 passed; 0 failed

cargo check --offline --locked -p aineo-desktop --bins
Finished `dev` profile [unoptimized + debuginfo] target(s) in 20.42s

cargo clippy --offline --locked -p aineo-core -p aineo-cli -p aineo-desktop -p xtask --all-targets -- -D warnings
Finished `dev` profile [unoptimized + debuginfo] target(s) in 8.50s
```

Windows PowerShell 5.1 直接解析无 BOM 的 UTF-8 本地文件时报告 8 个语法错误。PowerShell 7 解析通过，README 的本地安装命令明确使用 pwsh。嵌入式更新助手自行添加 BOM，在线安装脚本仍按 UTF-8 脚本块进行测试。

安装与更新测试仅使用临时目录和本地构造的包。系统登记及快捷方式通过项目现有的测试系统验证，未改动真实开始菜单或注册表。未发布，未执行实际升级，整体验收由主持完成。

## 待确认术语

按本单采用 NeoFlow 及 neoflow。原有 `aineo` 作为兼容标识保留。
