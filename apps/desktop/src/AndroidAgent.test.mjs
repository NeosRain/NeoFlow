import { test, expect } from "vitest";
import { androidTargets, routeFeedback } from "./androidAgent.mjs";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("同名工程和失效会话均不能接收反馈", async () => {
  // 场景：目录同名、绑定变化或重复投递，只把标注图交给原项目原会话一次
  const dir = mkdtempSync(join(tmpdir(), "nf-agent-"));
  try {
    const id = "11111111-1111-4111-8111-111111111111";
    const row = { id, title: "验收", project: join(dir, "app"), state: "idle" };
    const rows = [
      row,
      { ...row, id: "22222222-1111-4111-8111-111111111111", project: join(dir, "other", "app") },
    ];
    const targets = androidTargets(rows, row.project, "codex");
    expect(targets.map((t) => t.id)).toEqual([id]);
    const request = {
      project: row.project,
      platform: "codex",
      directory: dir,
      delivery: {
        address: targets[0].address,
        id,
        description: "第一处",
        png: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=",
      },
    };
    const inbox = new Map();
    const provider = {
      list: async () => rows,
      send: async (target, text) => {
        inbox.set(target, text);
        return "queued";
      },
    };
    expect(await routeFeedback(provider, request)).toBe("queued");
    expect(inbox.get(id)).toContain("第一处");
    expect(readFileSync(join(dir, id + ".png")).length).toBeGreaterThan(50);
    await expect(routeFeedback(provider, request)).rejects.toThrow();
    row.device = "另一台电脑";
    await expect(routeFeedback(provider, request)).rejects.toThrow(/失效/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
