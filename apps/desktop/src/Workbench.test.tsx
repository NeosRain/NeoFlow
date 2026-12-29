import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { App } from "./App";
import { TaskBoard } from "./Workbench";
import { filterTasks, canSubmit, speech, type Snapshot, type Task } from "./model/workbench";

const task: Task = {
  id: "123456789abcdef0", project: "文档", prompt: "整理清单", target: "demo", status: "queued",
  attempt: 1, step: "等待执行", result: "", error: "", path: "", updated: "2026-12-26T12:00:00",
};
const data: Snapshot = {
  tasks: [task], quota: { limit: 5, used: 3 },
  engine: { owned: false, installed: true, error: "" },
  models: [{ id: "9b", name: "本机 9B", online: false, installed: true, port: 8080 }],
};

function board(snapshot: Snapshot) {
  return renderToStaticMarkup(<TaskBoard data={snapshot} refresh={() => {}} notify={() => {}}/>);
}

test("同一主窗显示新名称、任务和软件入口", () => {
  // 场景：主窗口打开，既能管理原有软件，也能进入任务中心
  const html = renderToStaticMarkup(<App themeError="" setPrefs={() => {}}/>);
  for (const label of ["NeoFlow", "我的软件", "任务中心"]) expect(html).toContain(label);
});

test("任务中心默认演练，列表给排队任务提供取消", () => {
  // 场景：服务端只返回本机模型时，仍能演练或手动交接，并可取消排队任务
  const html = board(data);
  for (const label of ["项目", "任务内容", "执行方式", "提交任务", "CC Desk", "本机 9B",
    "整理清单", "排队中", "取消任务", "全部项目", "全部状态"]) expect(html).toContain(label);
  expect(html).toMatch(/<option value="demo" selected="">离线演练/);
  expect(html).not.toContain("重试任务");
});

test("按项目与状态筛选脚本进度和交接", () => {
  // 场景：进行中的筛选包括脚本上报，待交接和已完成另列，保留快照顺序
  const rows: Task[] = [
    task, { ...task, id: "2", status: "running", project: "其他" },
    { ...task, id: "3", status: "reported", target: "script" },
    { ...task, id: "4", status: "handoff", target: "cc" }, { ...task, id: "5", status: "done" },
  ];
  expect(filterTasks(rows, "文档", "open").map(row => row.id)).toEqual(["123456789abcdef0", "3"]);
  expect(filterTasks(rows, "", "handoff").map(row => row.id)).toEqual(["4"]);
  expect(filterTasks(rows, "其他", "").map(row => row.id)).toEqual(["2"]);
});

test("交接单允许回填，完成的答复按纯文本展示", () => {
  // 场景：手动交接可下载和回填 Markdown，完成后只提供答复操作，不渲染不受信的标记
  const handoff: Task = { ...task, target: "cc", status: "handoff", path: "task.handoff.md" };
  const open = board({ ...data, tasks: [handoff] });
  expect(open).toContain("回填 CC Desk 答复");
  expect(open).toContain("下载交接单");
  expect(open).toContain(".md");
  const done = board({ ...data, tasks: [{ ...handoff, status: "done", result: "<b>答复</b>" }] });
  expect(done).toContain("&lt;b&gt;答复&lt;/b&gt;");
  for (const label of ["复制答复", "朗读答复", "下载回执"]) expect(done).toContain(label);
  expect(done).not.toContain("回填 CC Desk 答复");
  expect(done).not.toContain("取消任务");
});

test("失败任务能重试，脚本回执只读", () => {
  // 场景：相同的失败状态，只能在这里重试本机任务，脚本上报须回原项目处理
  const failed: Task = { ...task, status: "failed", error: "处理失败" };
  expect(board({ ...data, tasks: [failed] })).toContain("重试任务");
  const html = board({ ...data, tasks: [{ ...failed, target: "script", result: "脚本已退出" }] });
  expect(html).toContain("脚本已退出");
  expect(html).not.toContain("取消任务");
  expect(html).not.toContain("重试任务");
});

test("不可重试的交接和离线模型不会被重新排队", () => {
  // 场景：历史交接失败不提供重试，模型离线时禁用重试，避免提交必然失败的新请求
  const failed: Task = { ...task, status: "failed", target: "cc", error: "交接中断" };
  expect(board({ ...data, tasks: [failed] })).not.toContain("重试任务");
  const html = board({ ...data, tasks: [{ ...failed, target: "9b" }] });
  expect(html).toContain('<button disabled="">重试任务</button>');
  expect(html).toContain("请先启动 9B");
});

test("本机推理须在线且有可用额度", () => {
  // 场景：外部占用的 9B 不能代替托管服务，零额度仍能演练和交接
  const online = { ...data, models: [{ ...data.models[0], online: true }] };
  const ready = { ...online, engine: { ...data.engine, owned: true } };
  const paused = { ...ready, quota: { limit: 0, used: 0 } };
  expect(canSubmit(online, "9b")).toBe(false);
  expect(canSubmit(ready, "9b")).toBe(true);
  expect(canSubmit(paused, "9b")).toBe(false);
  expect(canSubmit(paused, "cc")).toBe(true);
  expect(canSubmit(paused, "demo")).toBe(true);
  expect(canSubmit(ready, "unknown")).toBe(false);
  expect(board(data)).toContain("启动 9B");
  expect(board(ready)).toContain("停止 9B");
});

test("可调整每日上限并控制朗读", () => {
  // 场景：提供每日 0 到 1000 次限制、进度播报和停止，长答复按 Unicode 字符截断
  const html = board(data);
  for (const label of ["每日上限", 'min="0"', 'max="1000"', "播报进度", "停止朗读"]) expect(html).toContain(label);
  expect(speech()).toEqual({ op: "say" });
  expect(speech("好".repeat(119) + "🎉尾")).toEqual({ op: "say", text: "好".repeat(119) + "🎉" });
});
