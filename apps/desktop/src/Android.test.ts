import { test, expect } from "vitest";
import { point, feedback, changeProject, annotatedText, regionBounds } from "./model/android";

test("点一下自动框出附近区域，拖动则保留选区", () => {
  // 场景：单击或手抖时自动框出目标，靠边不越界，主动拖动时保留实际起止点
  expect(regionBounds({ x: 500, y: 600 }, { x: 502, y: 601 }, 1000, 2000)).toEqual({
    start: { x: 420, y: 560 },
    end: { x: 580, y: 640 },
  });
  expect(regionBounds({ x: 0, y: 1999 }, { x: 0, y: 1999 }, 1000, 2000)).toEqual({
    start: { x: 0, y: 1959 },
    end: { x: 80, y: 1999 },
  });
  expect(regionBounds({ x: 800, y: 600 }, { x: 350, y: 80 }, 1000, 2000)).toEqual({
    start: { x: 800, y: 600 },
    end: { x: 350, y: 80 },
  });
});
test("从新项目进入时旧截图归原项目", () => {
  // 场景：从乙详情进入，保留甲截图，按项目编号隔离同名记录（issue #032）
  const shot = { projectId: "p4", id: "a" };
  expect(changeProject("p5", shot, [])).toEqual({ shot: undefined, history: [{ projectId: "p4", id: "a" }] });
  expect(changeProject("p4", shot, []).shot).toEqual(shot);
});
test("逆向框选也能带出批注位置", () => {
  // 场景：自右下向左上拖动，交接描述包含原图位置与批注
  expect(
    annotatedText("", [{ kind: "框选", start: { x: 80, y: 90 }, end: { x: 10, y: 20 }, text: "向上移" }]),
  ).toBe("区域 1 [10,20 – 80,90] 向上移");
});

test("缩放后仍命中原图", () => {
  // 场景：在缩小的平板画面拖动到边界，设备收到原图坐标且不越界
  const rect = { left: 10, top: 30, width: 400, height: 250 };
  expect(point(rect, 1600, 1000, 210, 155)).toEqual({ x: 800, y: 500 });
  expect(point(rect, 1600, 1000, 550, 20)).toEqual({ x: 1599, y: 0 });
});
test("反馈绑定冻结时的来源", () => {
  // 场景：冻结后回看截图，反馈携带原项目、设备、版本、分辨率和备注
  const text = feedback(
    { project: "日程", serial: "emu", model: "示例", width: 1080, height: 1920, time: "12:00", version: "1.2" },
    "候选栏上移",
  );
  expect(text).toBe("日程 · 1.2\n示例 (emu) · 1080×1920 · 12:00\n候选栏上移");
});
