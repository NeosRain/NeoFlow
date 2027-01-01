import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

type Target = { id: string; address: string; title: string; state: string };
type Props = { project: string; description: string; image: () => string; notify: (s: string) => void };

export function AndroidSend({ project, description, image, notify }: Props) {
  const storageKey = "android-agent:" + project;
  const [platform, setPlatform] = useState(() => localStorage.getItem(storageKey + ":platform") || "codex");
  const [address, setAddress] = useState(() => localStorage.getItem(storageKey) || "");
  const [targets, setTargets] = useState<Target[]>([]);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [reload, refresh] = useState(0);
  const [attempted, setAttempted] = useState("");
  const current = targets.find((t) => t.address === address);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setTargets([]);
    setStatus("");
    invoke<Target[]>("android_agent", { project, platform, delivery: null })
      .then((rows) => {
        if (!live) return;
        setTargets(rows);
        if (!rows.length) setStatus("该目录暂无可用会话，请在对应平台打开本项目。");
      })
      .catch((e) => {
        if (live) setStatus(String(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [project, platform, reload]);
  async function send() {
    if (!current || sending || loading) return;
    const delivery = { address, id: crypto.randomUUID(), description, png: image() };
    setSending(true);
    setAttempted(address + description);
    try {
      const receipt = await invoke<string>("android_agent", { project, platform, delivery });
      const result =
        receipt === "sent"
          ? "已发送"
          : receipt === "queued"
            ? "已排队"
            : receipt === "paused"
              ? "已排队，队列暂停中"
              : "请核对原会话";
      setStatus(result + " · " + current.title);
      notify(result + " · " + current.title);
    } catch (e) {
      setStatus(String(e));
      notify(String(e));
    } finally {
      setSending(false);
    }
  }
  return (
    <div className="ad-send">
      <div className="ph-row">
        <strong>项目会话</strong>
        <select
          aria-label="Agent 平台"
          disabled={sending}
          value={platform}
          onChange={(e) => {
            setTargets([]);
            setAddress("");
            setPlatform(e.target.value);
          }}
        >
          <option value="codex">Codex</option>
          <option value="ccdesk">CC Desk</option>
        </select>
        <button className="ph-link" disabled={sending || loading} onClick={() => refresh((n) => n + 1)}>
          重读
        </button>
      </div>
      <select
        aria-label="接收会话"
        disabled={sending || loading}
        value={current?.address ?? ""}
        onChange={(e) => {
          const next = e.target.value;
          setAddress(next);
          setStatus("");
          localStorage.setItem(storageKey, next);
          localStorage.setItem(storageKey + ":platform", platform);
        }}
      >
        <option value="">{loading ? "正在读取会话…" : "选择当前项目的会话"}</option>
        {targets.map((t) => (
          <option key={t.address} value={t.address}>
            {t.state === "running" ? "运行中 · " : ""}
            {t.title} · {t.id.slice(-6)}
          </option>
        ))}
      </select>
      {current && (
        <small>
          {current.title} · {current.id.slice(-6)}。发送批注和本机标注图路径，将启动或继续该会话。
        </small>
      )}
      <button
        className="primary"
        disabled={!current || loading || sending || attempted === address + description}
        onClick={send}
      >
        {sending ? "正在投递…" : "发送给 Agent"}
      </button>
      {status && <small role="status">{status}</small>}
    </div>
  );
}
