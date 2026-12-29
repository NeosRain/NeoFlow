export type Binding = { alias: string; provider: "claude" | "codex"; session: string; turn: string };
export type Message = {
  id: string; alias: string; text: string; answer: string | null; created_at: number;
  kind: "ask" | "notify" | "direct";
  status: "pending" | "queued" | "received" | "stale" | "held";
  delivery: "pending" | "sending" | "sent" | "failed" | "unknown" | "none";
};
export type Progress = {
  id: string; project: string; job: string; text: string; seq: number; updated: string;
  status: "running" | "done" | "failed" | "cancelled";
};
export type Overview = {
  online: boolean; bindings: Binding[]; messages: Message[]; progress?: Progress[]; progress_error?: string;
};

// 上报文字只作缩进代码块，下载后在 Markdown 阅读器里也不执行其中的标记。
export function progressReceipt(row: Progress, status: string) {
  const body = [row.project, row.job, row.updated, status + " · #" + row.seq, "", row.text].join("\n");
  return "# NeoFlow · " + row.id + "\n\n" + body.replace(/\r\n?/g, "\n").replace(/^/gm, "    ") + "\n";
}
export type Change =
  | ({ op: "bind" } & Binding)
  | ({ op: "unbind" } & Omit<Binding, "provider">)
  | ({ op: "direct"; text: string } & Omit<Binding, "provider">)
  | { op: "answer"; id: string; text: string }
  | { op: "retry"; id: string };

function identifier(value: string, max: number) {
  return value !== "" && !/[\s\p{Cc}]/u.test(value) && Array.from(value).length <= max;
}

export function validBinding({ alias, turn, session }: Binding) {
  return identifier(alias, 32) && !/[@/\\]/.test(alias) && identifier(turn, 128) && identifier(session, 128);
}

export function bindingKey({ alias, provider, session, turn }: Binding) {
  return JSON.stringify([provider, alias, session, turn]);
}

export function isNativeQuestion(target: Binding) {
  return target.provider === "claude" && /^ccdt-[a-f0-9]{64}$/.test(target.turn);
}

export function directRequest(bindings: Binding[], key: string, draft: string): Change | undefined {
  const target = bindings.find(b => bindingKey(b) === key);
  const text = draft.trim();
  if (!target || isNativeQuestion(target) || !text || Array.from(text).length > 2000) return;
  const { alias, session, turn } = target;
  return { op: "direct", alias, session, turn, text };
}

export function pending(m: Message) {
  return m.kind === "ask" && m.status === "pending" && m.answer == null;
}

export function canRetry(m: Message) {
  return (m.delivery === "failed" || m.delivery === "unknown") &&
    (pending(m) || (m.kind === "notify" && m.status === "pending"));
}
