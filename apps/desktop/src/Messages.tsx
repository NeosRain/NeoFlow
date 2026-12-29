import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Badge } from "@fluentui/react-components";
import { Add16Regular, ArrowSync16Regular, ChatEmpty20Regular, Send16Regular } from "@fluentui/react-icons";
import { t } from "./i18n";
import { poll } from "./poll";
import {
  bindingKey, canRetry, directRequest, isNativeQuestion, pending, validBinding,
  progressReceipt, type Progress, type Binding, type Change, type Message, type Overview,
} from "./model/messages";
import "./messages.css";

type Actions = { busy: boolean; run: (change: Change) => Promise<boolean> };
const agents = { claude: "Claude", codex: "Codex" };
const receipts = {
  direct: "messageQueued", answer: "messageQueued", retry: "qqRetrying",
  bind: "messageBound", unbind: "messageUnbound",
} as const;

export function Messages({ notify }: { notify: (message: string) => void }) {
  const [data, setData] = useState<Overview>();
  const [loadError, setLoadError] = useState("");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);

  async function refresh() {
    const ticket = ++revision.current;
    try {
      const result = await invoke<Overview>("message_center", { request: { op: "overview" } });
      if (revision.current === ticket) { setData(result); setLoadError(""); }
    } catch (e) {
      if (revision.current === ticket) setLoadError(String(e));
    }
  }

  useEffect(() => {
    const stop = poll(async () => { await refresh(); return 4000; });
    function onFocus() { if (!document.hidden) void refresh(); }
    window.addEventListener("focus", onFocus);
    return () => { revision.current++; stop(); window.removeEventListener("focus", onFocus); };
  }, []);

  async function run(request: Change) {
    setBusy(true);
    setFailure("");
    try {
      await invoke("message_center", { request });
      notify(t(receipts[request.op]));
      return true;
    } catch (e) {
      setFailure(String(e));
      return false;
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  if (!data) return loadError ? <p role="alert">{loadError} <button onClick={refresh}>{t("retry")}</button></p>
    : <p>{t("loading")}</p>;
  return <MessageBoard data={data} error={loadError} failure={failure} busy={busy} run={run}
    refresh={() => { setFailure(""); void refresh(); }}/>;
}

const blank: Binding = { provider: "claude", alias: "", session: "", turn: "" };
function BindForm({ bindings, busy, run, close }: Actions & { bindings: Binding[]; close: () => void }) {
  const [fields, setFields] = useState(blank);
  const duplicate = bindings.some(b => b.alias.toLowerCase() === fields.alias.toLowerCase());
  const valid = validBinding(fields);
  return <form className="mail-card mail-bind" onSubmit={async e => {
    e.preventDefault();
    if (!busy && valid && !duplicate && await run({ op: "bind", ...fields })) close();
  }}>
    <div className="mail-line">
      <h2>{t("messageBind")}</h2>
      {bindings.length > 0 && <button disabled={busy} type="button" onClick={close}>{t("cancel")}</button>}
    </div>
    <p className="setting-help">{t("messageBindHelp")}</p>
    <div className="mail-inputs">
      <label>{t("messageAgent")}
        <select value={fields.provider} disabled={busy} onChange={e =>
          setFields({ ...fields, provider: e.target.value as Binding["provider"] })}>
          <option value="claude">Claude</option><option value="codex">Codex</option>
        </select>
      </label>
      <label>{t("messageAlias")}
        <input required value={fields.alias} maxLength={32} disabled={busy} placeholder={t("messageExample")}
          onChange={e => setFields({ ...fields, alias: e.target.value })}/>
      </label>
      <label className="mail-wide">{t("messageSessionId")}
        <input required value={fields.session} maxLength={128} disabled={busy} spellCheck={false}
          onChange={e => setFields({ ...fields, session: e.target.value })}/>
      </label>
      <label className="mail-wide">{t("messageTurn")}
        <input required value={fields.turn} maxLength={128} disabled={busy} placeholder={t("messageTurnExample")}
          onChange={e => setFields({ ...fields, turn: e.target.value })}/>
      </label>
    </div>
    {duplicate ? <p role="alert">{t("messageDuplicate")}</p> : <span className="setting-help">{t("messageFormat")}</span>}
    <button className="primary" disabled={busy || !valid || duplicate}>{t("messageBind")}</button>
  </form>;
}

type Draft = { label: string; text: string };
type Drafts = Record<string, Draft>;

function useDrafts() {
  const [drafts, setDrafts] = useState<Drafts>({});
  function edit(key: string, label: string, text: string) {
    setDrafts(previous => {
      const next = { ...previous };
      if (text) next[key] = { label, text };
      else delete next[key];
      return next;
    });
  }
  return { drafts, edit };
}

function Detached({ saved, active }: { saved: ReturnType<typeof useDrafts>; active: string[] }) {
  const keys = new Set(active);
  const detached = Object.entries(saved.drafts).filter(([key]) => !keys.has(key));
  if (!detached.length) return null;
  return <section className="mail-card">
    <h2>{t("messageDraft")}</h2>
    <p className="setting-help">{t("messageDetached")}</p>
    {detached.map(([key, { label, text }]) => <article key={key} className="mail-record">
      <div className="mail-line">
        <strong>{label}</strong>
        <button onClick={() => {
          if (window.confirm(t("messageDiscardConfirm"))) saved.edit(key, label, "");
        }}>{t("messageDiscard")}</button>
      </div>
      <p className="mail-content">{text}</p>
    </article>)}
  </section>;
}

function Sessions({ bindings, busy, run }: Actions & { bindings: Binding[] }) {
  const [binding, setBinding] = useState(!bindings.length);
  const [selected, setSelected] = useState(bindings.length ? bindingKey(bindings[0]) : "");
  const saved = useDrafts();
  useEffect(() => { if (!bindings.length) setBinding(true); }, [bindings.length]);
  const current = bindings.find(b => bindingKey(b) === selected);
  const draft = current ? saved.drafts[selected]?.text ?? "" : "";
  const nativeQuestion = current && isNativeQuestion(current);
  const request = directRequest(bindings, selected, draft);
  const setDraft = (text: string) => {
    if (current) saved.edit(selected, "@" + current.alias + " · " + agents[current.provider] + " · " + current.turn, text);
  };

  return <aside className="mail-column">
    {bindings.length > 0 && <div className="mail-card">
      <div className="mail-line">
        <h2>{t("messageSessions")} · {bindings.length}</h2>
        {!binding && <button disabled={busy} onClick={() => setBinding(true)}><Add16Regular/>{t("messageBind")}</button>}
      </div>
      <div className="mail-targets" role="group" aria-label={t("messageRecipient")}>
        {bindings.map(b => <button key={bindingKey(b)} type="button" className="item" title={b.session}
          aria-pressed={current === b} disabled={busy} onClick={() => setSelected(bindingKey(b))}>
          <span className="summary"><strong>{b.alias}</strong><small>{agents[b.provider]} · {b.turn}</small></span>
          {saved.drafts[bindingKey(b)] && <small>{t("messageDraft")}</small>}
        </button>)}
      </div>
      {current && <div className="mail-line">
        <span className="setting-help">{current.session}</span>
        <button disabled={busy} onClick={() => {
          if (window.confirm(t("messageUnbindConfirm").replace("{alias}", () => current.alias))) {
            const { alias, session, turn } = current;
            void run({ op: "unbind", alias, session, turn });
          }
        }}>{t("messageUnbind")}</button>
      </div>}
    </div>}

    {(binding || !bindings.length) && <BindForm bindings={bindings} busy={busy}
      run={async request => {
        if (!await run(request)) return false;
        if (request.op === "bind") setSelected(bindingKey(request));
        return true;
      }} close={() => setBinding(false)}/>}

    {nativeQuestion ? <p className="mail-card setting-help">{t("messageNative")}</p> :
      bindings.length > 0 && <form className="mail-card" onSubmit={async e => {
      e.preventDefault();
      if (!busy && request && await run(request)) setDraft("");
    }}>
      <h2>{t("messageDirect")}</h2>
      {current ? <strong className="mail-address">@{current.alias} · {agents[current.provider]}</strong>
        : <p className="mail-warning">{t(selected ? "messageChanged" : "messageRecipient")}</p>}
      <textarea aria-label={t("messageDirect")} placeholder={t("messageHint")} value={draft} maxLength={2000}
        disabled={busy || !current} rows={3} onChange={e => setDraft(e.target.value)}/>
      <div className="mail-line mail-compose">
        <small className="setting-help">{t("messageQueueHint")}</small>
        <button disabled={busy || !request} className="primary"><Send16Regular/>{t("messageSend")}</button>
      </div>
    </form>}

    <Detached saved={saved} active={bindings.map(bindingKey)}/>
    <div className="mail-setup setting-help">
      <p>{t("messageSetup")}</p>
      <code>{t("messageMcp")}</code>
    </div>
  </aside>;
}

const qq = {
  failed: "qqFailed", sent: "qqSent", sending: "qqSending", pending: "qqPending", unknown: "qqUnknown",
} as const;
const kinds = { direct: "messageOutgoing", ask: "messageAsk", notify: "messageNotify" } as const;
const status = {
  queued: "messageDelivering", received: "messageReceived", stale: "messageStale", held: "messageHeld",
} as const;

function RecordRow({ row, busy, run, draft, edit }: Actions & {
  row: Message; draft: string; edit: (text: string) => void;
}) {
  const { id, alias, kind, created_at, delivery } = row;
  const reply = pending(row);
  const date = new Date(created_at * 1000);
  const retry = canRetry(row);
  return <article className={reply ? "mail-card mail-question" : "mail-record"}>
    <div className="mail-line">
      <span className="mail-sender"><b>{id}</b> <strong>{alias}</strong> · {t(kinds[kind])}</span>
      <time className="setting-help" title={date.toLocaleString()}>
        {date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
      </time>
    </div>
    <p className="mail-content">{row.text}</p>
    {row.answer && <p className="mail-content mail-answer"><strong>{t("messageAnswer")}</strong>　{row.answer}</p>}
    <div className="mail-tags">
      {delivery !== "none" && <span className={retry ? "mail-warning" : "setting-help"}>{t(qq[delivery])}</span>}
      {row.status !== "pending" && (row.status === "stale" || kind !== "notify") &&
        <Badge appearance="tint" color={row.status === "received" ? "success" : "subtle"}>{t(status[row.status])}</Badge>}
      {retry && <>
        <small className="mail-warning">{t("qqRisk")}</small>
        <button disabled={busy} onClick={() => {
          if (window.confirm(t("qqRisk") + "\n" + t("qqConfirm").replace("{id}", id))) void run({ op: "retry", id });
        }}>{t("qqRetry")}</button>
      </>}
    </div>
    {reply ? <form onSubmit={async e => {
      e.preventDefault();
      if (!busy && draft.trim() && await run({ op: "answer", id, text: draft.trim() })) edit("");
    }}>
      <textarea aria-label={t("messageReply") + " " + id} rows={2} maxLength={2000} value={draft}
        placeholder={t("messageReplyHint")} disabled={busy} onChange={e => edit(e.target.value)}/>
      <button className="primary" disabled={busy || !draft.trim()}>{t("messageReply")} {id}</button>
    </form> : null}
  </article>;
}

const stages = {
  running: ["progressRunning", "informative"], done: ["progressDone", "success"],
  failed: ["failed", "danger"], cancelled: ["progressCancelled", "subtle"],
} as const;

function downloadProgress(row: Progress) {
  const blob = new Blob([progressReceipt(row, t(stages[row.status][0]))], { type: "text/markdown;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = row.id + ".md";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 4000);
}

function ScriptProgress({ rows, error }: { rows: Progress[]; error?: string }) {
  const [limit, setLimit] = useState(3);
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const filtered = rows.filter(row => [row.project, row.job, row.id].some(s => s.toLowerCase().includes(query)));
  return <section className="mail-column mail-progress" aria-label={t("scriptProgress")}>
    <div className="mail-line">
      <h2>{t("scriptProgress")}{!error && rows.length > 0 && " · " + rows.length}</h2>
      <span className="setting-help">{t("progressLocal")}</span>
    </div>
    {error ? <p role="alert">{error}</p> : !rows.length ?
      <p className="setting-help">{t("progressEmpty")}</p> : <>
      {(rows.length > 3 || search) && <div className="mail-inputs">
        <input type="search" aria-label={t("progressSearch")} placeholder={t("progressSearch")}
          className="mail-wide" value={search} onChange={e => { setSearch(e.target.value); setLimit(3); }}/>
      </div>}
      {filtered.length ? <div className="mail-card mail-records">
        {filtered.slice(0, limit).map(row => {
          const [label, color] = stages[row.status];
          return <article className="mail-record" key={row.id}>
            <div className="mail-line">
              <strong>{row.project} · {row.job}</strong>
              <Badge appearance="tint" color={color}>{t(label)}</Badge>
            </div>
            <p className="mail-content">{row.text}</p>
            <div className="mail-line setting-help">
              <time dateTime={row.updated}>{new Date(row.updated).toLocaleString("zh-CN")}</time>
              <span>{t("eventSeq")} {row.seq}</span>
              {row.status !== "running" &&
                <button onClick={() => downloadProgress(row)}>{t("downloadReceipt")}</button>}
            </div>
          </article>;
        })}
        {filtered.length > limit && <button onClick={() => setLimit(limit + 10)}>{t("messageMore")}</button>}
      </div> : <p className="setting-help">{t("progressMissing")}</p>}
    </>}
  </section>;
}

export function MessageBoard({ data, busy, error, failure, refresh, run }: Actions & {
  data: Overview; error: string; failure?: string; refresh: () => void;
}) {
  const saved = useDrafts();
  const [limit, setLimit] = useState(12);
  const questions = data.messages.filter(pending);
  const held = data.messages.filter(m => m.status === "held");
  const recent = data.messages.filter(m => !pending(m) && m.status !== "held");
  const blocked = busy || !!error;
  const render = (row: Message) => <RecordRow key={row.id} row={row} busy={blocked} run={run}
    draft={saved.drafts[row.id]?.text ?? ""}
    edit={text => saved.edit(row.id, row.id + " · " + row.alias, text)}/>;

  return <div className="mailbox">
    <div className="mail-line">
      <h1>{t("messages")}</h1>
      <Badge appearance="tint" color={!error && data.online ? "success" : "subtle"}>
        {t(error ? "bridgeUnknown" : data.online ? "bridgeOn" : "bridgeOff")}
      </Badge>
      <button onClick={refresh} disabled={busy}><ArrowSync16Regular/>{t("messageRefresh")}</button>
    </div>
    {!error && !data.online && <p className="mail-warning">{t("bridgeHint")}</p>}
    {error && <p role="alert">{error}　{t("messageReadError")}</p>}
    {failure && <p role="alert">{failure}</p>}
    <div className="mail-grid">
      <div className="mail-column">
        {held.length > 0 && <section className="mail-card">
          <h2>{t("messageHeld")} · {held.length}</h2>
          <p className="mail-warning">{t("messageHeldHint")}</p>
          {held.map(render)}
        </section>}
        <div className="mail-line">
          <h2>{t("messagePending")} · {questions.length}</h2>
          {questions.length > 0 && !error && data.online &&
            <span className="setting-help">{t("messageByQQ").replace("{id}", questions[0].id)}</span>}
        </div>
        {questions.length ? questions.map(render) : <div className="mail-quiet mail-card">
          <ChatEmpty20Regular/>
          {t(data.bindings.length ? "messageCaughtUp" : "messageIntro")}
        </div>}
        <Detached saved={saved} active={questions.map(q => q.id)}/>
        <ScriptProgress rows={data.progress ?? []} error={data.progress_error}/>
        <h2>{t("messageHistory")}</h2>
        {recent.length ? <div className="mail-card mail-records">
          {recent.slice(0, limit).map(render)}
          {recent.length > limit && <button onClick={() => setLimit(limit + 12)}>{t("messageMore")}</button>}
        </div> : <p className="setting-help">{t("messageEmpty")}</p>}
      </div>
      <Sessions bindings={data.bindings} run={run} busy={blocked}/>
    </div>
  </div>;
}
