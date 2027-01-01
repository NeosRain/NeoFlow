import { expect, test } from "vitest";
import { controls } from "./androidStream";

test("左键按下移动抬起用实时画面尺寸，右键交给批注", () => {
  // 场景：缩放后连续拖动，应收到三种触摸动作，右键不触摸
  const input = controls();
  const touch = (action: "down" | "move" | "up", button = 0) =>
    input.touch(action, button, { x: 50, y: 32 }, { width: 800, height: 1600 });
  expect([touch("down")?.[1], touch("move")?.[1], touch("up")?.[1]]).toEqual([0, 2, 1]);
  expect(Array.from(touch("move")!.slice(18, 22))).toEqual([3, 32, 6, 64]);
  expect(touch("down", 2)).toBeUndefined();
});
test("中文输入包含粘贴动作和完整文字", () => {
  // 场景：发送中文和空格，应保留原文并请求粘贴
  const data = controls().paste("随言 123");
  expect(data[9]).toBe(1);
  expect(new TextDecoder().decode(data.slice(14))).toBe("随言 123");
});
