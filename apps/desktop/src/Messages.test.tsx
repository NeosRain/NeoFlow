import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { App } from "./App";
import { MessageBoard } from "./Messages";
import {
  bindingKey, directRequest, validBinding, canRetry, type Binding, type Message, type Overview,
} from "./model/messages";

const claude: Binding = { alias: "输入法", provider: "claude", session: "session-a", turn: "first" };
const codex: Binding = { alias: "桌面", provider: "codex", session: "session-b", turn: "second" };
const question: Message = {
  id: "Q7", alias: "输入法", kind: "ask", text: "要先做语音吗？", answer: null,
  status: "pending", delivery: "sent", created_at: 1700000000,
};
const snapshot: Overview = { online: true, bindings: [claude, codex], messages: [question] };

function board(data: Overview, error = "") {
  return renderToStaticMarkup(<MessageBoard data={data} busy={false} error={error}
    refresh={() => {}} run={async () => false}/>);
}

test("主窗只保留消息中心并提示未绑定用户", () => {
  // 场景：初次打开没有绑定、桥不在线，显示接入方式，不能误发到某个默认会话
  const app = renderToStaticMarkup(<App themeError="" setPrefs={() => {}}/>);
  expect(app).toContain("消息中心");
  expect(app).not.toContain("任务中心");
  const html = board({ online: false, bindings: [], messages: [] });
  for (const label of ["QQ 桥离线", "绑定会话", "会话别名", "会话 ID", "轮次标识",
    "neoflow message mcp --alias", "Claude", "Codex", "刷新"]) expect(html).toContain(label);
  expect(html).not.toContain("发送留言");
});

test("两个不同会话的提问各自保留编号和回答框", () => {
  // 场景：同时收到两个问题，同页可按编号分别回复，不会把不受信的消息解析为 HTML
  const html = board({ ...snapshot, messages: [
    { ...question, id: "Q8", alias: "桌面", text: "<b>汇总吗</b>", delivery: "pending" }, question,
  ] });
  for (const label of ["QQ 桥在线", "待我回复", "回复 Q7", "回复 Q8", "Q8 你的回答", "输入法", "桌面", "发送留言",
    "QQ 已发送", "QQ 待发送", "要先做语音吗？", "&lt;b&gt;汇总吗&lt;/b&gt;"]) expect(html).toContain(label);
  expect(html).not.toContain("<b>汇总吗</b>");
});

test("已答、已领取和已过期记录只读，刷新失败仍可查看历史", () => {
  // 场景：刷新失败后保留快照，区分排队和被领取，旧问题不重复回答
  const html = board({ ...snapshot, messages: [
    { ...question, status: "queued", answer: "先语音" },
    { ...question, id: "M9", status: "received", kind: "direct", delivery: "none", text: "统一图标" },
    { ...question, id: "Q4", status: "stale", delivery: "failed" },
  ] }, "暂时无法读取");
  for (const label of ["暂时无法读取", "先语音", "待会话领取", "会话已领取", "统一图标", "已失效"])
    expect(html).toContain(label);
  expect(html).not.toContain("回复 Q7");
  expect(html).not.toContain("重发到 QQ");
});

test("只允许重发尚未回答的问题或通知，并提示重复风险", () => {
  // 场景：待答问题发送结果不明时展示重发风险，已答问题和已送达消息不能重发
  const uncertain: Message = { ...question, delivery: "unknown" };
  const html = board({ ...snapshot, messages: [uncertain] });
  for (const label of ["QQ 结果不明", "重发到 QQ", "可能重复"]) expect(html).toContain(label);
  expect(canRetry({ ...uncertain, status: "queued", answer: "行" })).toBe(false);
  expect(canRetry({ ...question, kind: "notify", id: "N1", delivery: "failed" })).toBe(true);
  expect(canRetry(question)).toBe(false);
});

test("绑定校验拒绝冲突别名、空白和过长标识", () => {
  // 场景：用户填写绑定时，在调用客户端之前阻止无效标识
  expect(validBinding(claude)).toBe(true);
  for (const alias of ["", "中 文", "@会话", "a/b", "a\\b", "a\u0000", "a".repeat(33)]) {
    expect(validBinding({ ...claude, alias })).toBe(false);
  }
  expect(validBinding({ ...claude, session: "abc def" })).toBe(false);
  expect(validBinding({ ...claude, turn: "a".repeat(129) })).toBe(false);
});

test("同名会话换轮后草稿不会误投给新轮次", () => {
  // 场景：刷新时原会话换轮，草稿仍绑定原目标，发信请求携带完整标识供后端校验
  const key = bindingKey(claude);
  expect(directRequest([codex, claude], key, "  加上确认  ")).toEqual({
    op: "direct", alias: "输入法", session: "session-a", turn: "first", text: "加上确认",
  });
  expect(directRequest([{ ...claude, turn: "two" }], key, "测试")).toBeUndefined();
  expect(directRequest([claude], key, "   ")).toBeUndefined();
  expect(directRequest([claude], key, "文".repeat(2001))).toBeUndefined();
});
test("原生接问不展示普通留言输入框", () => {
  // 场景：临时接问不接收普通留言，避免堵住实际答复（issue #022）。
  const html = board({ ...snapshot, bindings: [{ ...claude, turn: "ccdt-" + "a".repeat(64) }] });
  expect(html).not.toContain("发送留言");
  expect(html).toContain("仅支持回答原问题");
});

test("读取失败时旧快照只供参考，不声称桥在线", () => {
  // 场景：上次在线，本次读取失败，保留问题但连接状态显示未知（issue #025）
  const html = board(snapshot, "读取失败");
  expect(html).toContain("QQ 桥状态未知");
  expect(html).not.toContain("QQ 桥在线");
  expect(html).not.toContain("QQ 桥离线");
  expect(html).toContain("要先做语音吗？");
  expect(html).not.toContain("在 QQ 上引用提问");
});

test("接问结果待核对时置顶提示，即使记录较旧也不能再次发送", () => {
  // 场景：原会话投递不明，被新消息挤出首屏历史，仍应显示核对提示（issue #024）
  const held: Message = { ...question, status: "held", delivery: "unknown", answer: "先语音" };
  const others: Message[] = Array.from({ length: 15 }, (_, i) =>
    ({ ...question, id: "M" + i, kind: "direct", status: "queued", delivery: "none" }));
  const html = board({ ...snapshot, messages: [...others, held] });
  expect(html).toContain("待核对");
  expect(html).toContain("CC Desk 原会话");
  expect(html).toContain("不会自动重发");
  expect(html).toContain("先语音");
  expect(html).not.toContain("重发到 QQ");
  expect(html).not.toContain("回复 Q7");
});

test("直发请求拒绝 CC Desk 临时目标", () => {
  // 场景：会话列表切换时即便选中临时接问，普通留言也不能排入该目标（issue #025）
  const temp = { ...claude, turn: "ccdt-" + "b".repeat(64) };
  expect(directRequest([temp], bindingKey(temp), "修改稿件")).toBeUndefined();
});

test("脚本进度只读且与问答并存", () => {
  // 场景：消息页同时有待答和本机脚本进度，脚本内容按纯文本展示，终态可下载回执。
  const row = { id: "1234567890abcdef", project: "课程", job: "课件-1", status: "running" as const,
    seq: 2, text: "<b>排版</b>", updated: "2026-01-01T10:00:00+08:00" };
  const html = board({ ...snapshot, progress: [row, { ...row, id: "234567890abcdef1", job: "课件-2", status: "done", text: "完成" }] });
  for (const label of ["脚本进度", "课程", "课件-1", "进行中", "已完成", "下载回执", "&lt;b&gt;排版&lt;/b&gt;", "回复 Q7"])
    expect(html).toContain(label);
  expect(html).not.toContain("<b>排版</b>");
  expect(html).not.toContain("重发到 QQ");
  expect(board({ online: false, messages: [], bindings: [], progress: [row] })).toContain("课件-1");
  expect(board({ ...snapshot, progress_error: "进度文件损坏" })).toContain("进度文件损坏");
});
