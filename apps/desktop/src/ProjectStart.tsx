import { useState } from "react";
import { Copy16Regular, CheckmarkCircle16Regular } from "@fluentui/react-icons";
import type { Hub } from "./ProjectHub";
import { handoff, projectGoal, type Project } from "./model/projects";

type Receipt = { text: string; copied: boolean; job: string };
const nextJob = () => "nf-ai-" + crypto.randomUUID();

export function ProjectStart({ hub, p }: { hub: Hub; p: Project }) {
  const [draft, setDraft] = useState<{ goal: string; revision: number }>();
  const [receipt, setReceipt] = useState<Receipt>();
  const [copying, setCopying] = useState(false);
  const [preview, setPreview] = useState(false);
  const [job, setJob] = useState(nextJob);
  const value = draft?.goal ?? projectGoal(p);
  const goal = value.trim();
  const changed = draft && draft.revision !== hub.board.revision;
  const starting = p.stage === "later";
  const pending = copying || hub.saving;
  const returned = receipt && hub.progress.find((r) => r.project === p.name && r.job === receipt.job);

  async function copy(task: string) {
    setCopying(true);
    setReceipt(undefined);
    try {
      if (task && (starting || task !== p.goal)) {
        const saved = await hub.edit({ action: "start", project: p.id, goal: task }, draft?.revision);
        if (!saved) return;
        setDraft(undefined);
      }
      const text = handoff(p, task, job);
      setJob(nextJob());
      try {
        await navigator.clipboard.writeText(text);
        setReceipt({ text, copied: true, job });
      } catch {
        setReceipt({ text, copied: false, job });
        setPreview(true);
      }
    } finally {
      setCopying(false);
    }
  }

  return (
    <div className="ph-start">
      <label>
        这次想做什么？
        <input
          disabled={pending}
          maxLength={200}
          value={value}
          placeholder="例如，修好重复提醒。没想好可以先查进度"
          onChange={(e) => {
            setDraft({ goal: e.target.value, revision: draft?.revision ?? hub.board.revision });
            setReceipt(undefined);
          }}
        />
      </label>
      {changed && (
        <div className="ph-row">
          <small>看板已更新，请核对最新目标「{projectGoal(p) || "待定"}」。</small>
          <button onClick={() => setDraft(undefined)}>用最新目标</button>
          <button onClick={() => setDraft({ goal: value, revision: hub.board.revision })}>保留输入</button>
        </div>
      )}
      <div className="ph-row">
        {goal && (
          <button className="primary" disabled={pending || changed} onClick={() => copy(goal)}>
            <Copy16Regular />
            {starting ? "开始并复制任务" : goal === p.goal ? "复制任务" : "保存并复制任务"}
          </button>
        )}
        <button className={goal ? "" : "primary"} disabled={pending} onClick={() => copy("")}>
          {!goal && <Copy16Regular />}复制查进度指令
        </button>
        <button className="ph-link" aria-expanded={preview} onClick={() => setPreview(!preview)}>
          {preview ? "收起" : receipt ? "查看指令" : "预览"}
        </button>
      </div>
      {receipt ? (
        <div role="status" className="ph-receipt">
          {returned ? (
            "已收到本次进度 · " + new Date(returned.updated).toLocaleTimeString()
          ) : receipt.copied ? (
            <>
              <CheckmarkCircle16Regular /> 已复制，切到「{p.name}」的 AI 会话，按 Ctrl + V
              粘贴后发送。上报后在这里看进度。
            </>
          ) : (
            "剪贴板不可用。点下方文字，按 Ctrl + C 复制，粘贴到对应项目的 AI 会话发送。"
          )}
        </div>
      ) : (
        <small>复制后，在对应的 Codex、Claude 或 DeepSeek 会话粘贴并发送。AI 上报后就能在这里看进度。</small>
      )}
      {preview && (
        <textarea
          aria-label="给 AI 的指令"
          readOnly
          rows={6}
          onFocus={(e) => e.target.select()}
          value={receipt?.text ?? handoff(p, goal, job)}
        />
      )}
    </div>
  );
}
