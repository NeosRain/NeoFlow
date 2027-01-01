# tray-exit · 完成

## 改动与关键决定

- `tray.rs` 在主线程准备菜单并更新提示，下次右键展示前才切换原生菜单和命令映射。Windows 可在菜单消失后投递原编号，线程排队无法保证刷新晚于点击。
- `tray/hold.rs` 只在最外层打开时交付最新菜单，保留重入保护。新增 #030 回归场景，按提案调整 #020 旧场景的交付时机。
- 关闭 #030，同步 ADR 0012、BUGS、CURRENT 和当日日志。

## 回归

运行 `cargo test --locked -p neoflow-desktop --lib tray::`。另在临时根目录启动独立的 Windows 托盘测试进程，读取退出项的原生编号，在刷新完成后向本进程的托盘窗口投递该编号的 `WM_COMMAND`。

### 红

单测退出码 101。关闭时过早交付了刷新结果。

```text
test tray::hold::tests::退出点击投递前刷新仍保留原生命令 ... FAILED
  left: Some("刷新一")
 right: None
test result: FAILED. 6 passed; 1 failed; 0 ignored; 0 measured; 6 filtered out; finished in 0.00s
```

原生对照组正常退出。加入刷新后丢失事件，测试进程超时退出码 11。

```text
native exit WM_COMMAND=1001
native exit WM_COMMAND=1005
delivering original exit=1001 to the test tray
exit event missing
ExitRequested=Some(11)
Exit
```

### 绿

交付点改到打开时，测试用数字编号验证最新菜单只交付一次。单测退出码 0。

```text
test tray::hold::tests::退出点击投递前刷新仍保留原生命令 ... ok
test result: ok. 7 passed; 0 failed; 0 ignored; 0 measured; 6 filtered out; finished in 0.00s
```

原生对照、刷新、重新打开再刷新三个进程均以 0 退出。最后一组输出如下。

```text
native exit WM_COMMAND=1001
native exit WM_COMMAND=1005
native exit WM_COMMAND=1009
delivering original exit=1005 to the test tray
MenuEvent=MenuId("exit")
ExitRequested=Some(0)
Exit
```

## 验收范围

- `neoflow dev gate` 退出码 0，六项通过。回执 `work/gates/20270101T112421-ai-tray-exit/receipt.json`。
- Windows x64 release 构建通过。安装后确认「新建文件夹」可见。恢复原偏好后点击标题栏关闭，窗口隐藏、进程保留，再次启动唤起同一进程和窗口。
- 原生测试用程序投递点击命令，重新打开场景跳过阻塞弹窗。系统通知区域的实际鼠标点击仍待验证。

## 待确认术语

无。
