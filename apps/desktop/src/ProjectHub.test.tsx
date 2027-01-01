import { expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { App } from "./App";
import { linkedResources, projectProgress, type Project } from "./model/projects";

test("桌面保留原入口并增加开发中枢", () => {
  // 场景：首次打开时原有六个入口和新增页面都可访问。
  const html = renderToStaticMarkup(<App themeError="" setPrefs={() => {}} />);
  for (const title of [
    "我的软件",
    "发现",
    "消息中心",
    "快捷键",
    "Agent 动态",
    "设置",
    "首页",
    "我的项目",
    "资源库",
  ])
    expect(html).toContain(title);
});

test("合并项目汇总依赖，脚本按项目名精确归属", () => {
  // 场景：同名前缀的脚本与合并项同时存在，项目只显示自己的进度和去重的共用资源。
  const p = { id: "p1", name: "日程", resources: ["r1"] } as Project;
  const other = { ...p, id: "p2", parent: "p1", resources: ["r1", "r2"] };
  expect(linkedResources([p, other], p)).toEqual(["r1", "r2"]);
  const row = {
    id: "a",
    project: "日程",
    job: "build",
    seq: 2,
    status: "failed" as const,
    text: "未通过",
    updated: "2026-01-01",
  };
  expect(projectProgress(p, [{ ...row, project: "日程桌面" }, row])?.text).toBe("未通过");
  expect(projectProgress(p, [{ ...row, project: "日程桌面" }])).toBeUndefined();
});
