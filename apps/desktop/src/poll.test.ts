import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { poll } from "./poll";

function fakePage() {
  const target = new EventTarget();
  return Object.assign(target, {
    hidden: false,
    set(hidden: boolean) {
      this.hidden = hidden;
      target.dispatchEvent(new Event("visibilitychange"));
    },
  });
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("看不见时不刷新，看见后立即刷新", async () => {
  // 场景：窗口最小化或收进托盘后不再读取，恢复时不等间隔，马上读一次并继续（issue #019）
  const page = fakePage();
  const seen: boolean[] = [];
  const stop = poll(async () => { seen.push(page.hidden); return 3000; }, page);
  await vi.advanceTimersByTimeAsync(3000);
  expect(seen).toEqual([false, false]);
  page.set(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(seen).toEqual([false, false]);
  page.set(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(seen).toEqual([false, false, false]);
  await vi.advanceTimersByTimeAsync(3000);
  expect(seen).toHaveLength(4);
  stop();
});

it("停止后不再刷新", async () => {
  // 场景：离开页面后，等待中的下一次和重新看见都不再读取（issue #019）
  const page = fakePage();
  let result = 0;
  const stop = poll(async () => { result += 1; return 3000; }, page);
  await vi.advanceTimersByTimeAsync(0);
  stop();
  page.set(true);
  page.set(false);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(result).toBe(1);
});
