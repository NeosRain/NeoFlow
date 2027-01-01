// 与现有会话适配器一起嵌入桌面程序，由 Node 执行。动态参数只经 stdin。
import * as path from "node:path";
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function directoryName(name) {
  const normalized = path.resolve(name);
  return process.platform === "win32" ? path.toNamespacedPath(normalized).toLowerCase() : normalized;
}
export function androidTargets(rows, project, platform) {
  const seen = new Set();
  const targets = [];
  for (const row of rows) {
    if (!uuid.test(row.id) || seen.has(row.id.toLowerCase())) throw Error("会话编号异常");
    seen.add(row.id.toLowerCase());
    if (
      typeof row.project !== "string" ||
      !path.isAbsolute(row.project) ||
      directoryName(row.project) !== directoryName(project)
    )
      continue;
    if (
      !["idle", "running", "background"].includes(row.state) &&
      !(platform === "codex" && row.state === "unknown")
    )
      continue;
    const address = createHash("sha256")
      .update(JSON.stringify([platform, row.id, row.project, row.device ?? null]))
      .digest("hex");
    targets.push({
      id: row.id,
      address,
      title: String(row.title || "未命名")
        .replace(/\s+/g, " ")
        .slice(0, 64),
      state: row.state,
    });
  }
  return targets;
}

export async function routeFeedback(provider, { project, platform, directory, delivery }) {
  const targets = androidTargets(await provider.list(), project, platform);
  if (!delivery) return targets;
  const target = targets.find((t) => t.address === delivery.address);
  if (!target) throw Error("会话已失效，请刷新重选");
  const { id, description, png } = delivery;
  if (!uuid.test(id) || !description.trim() || description.length > 4000 || png.length > 32000000)
    throw Error("反馈过长或图片过大");
  const bytes = Buffer.from(png, "base64");
  if (!bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) throw Error("无效截图");
  const file = path.join(directory, id + ".png");
  // 独占创建也是本次发送的防重凭据，结果不确定时保留图片。
  writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });
  return await provider.send(
    target.id,
    "安卓界面反馈，请查看本机标注图并按批注意见处理。\n" + file + "\n" + description,
  );
}

export async function runAndroidAgent(codexProvider, deskProvider) {
  let body = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) body += chunk;
  const args = JSON.parse(body);
  const provider = args.platform === "codex" ? codexProvider() : deskProvider({ ccdt: args.ccdt });
  const result = await routeFeedback(provider, args);
  process.stdout.write(JSON.stringify(result));
}
