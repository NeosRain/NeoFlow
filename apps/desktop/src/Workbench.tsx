import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowSync16Regular, Speaker216Regular, SpeakerMute16Regular } from "@fluentui/react-icons";
import { Badge } from "@fluentui/react-components";
import { t } from "./i18n";
import { poll } from "./poll";
import { canSubmit, dispatch, filterTasks, speech, type Command, type Snapshot, type Task } from "./model/workbench";

type Props = { notify: (message: string) => void };
type Controls = { busy: boolean; run: (body: Command) => Promise<boolean> };
type Destination = { project: string; task?: Task };

const statuses = {
  queued: "taskQueued", running: "running", reported: "taskReported", handoff: "taskHandoff",
  failed: "failed", done: "taskDone", cancelled: "taskCancelled",
} as const;

export function Workbench({ notify }: Props) {
  const [data, setData] = useState<Snapshot>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision(n => n + 1);
  useEffect(() => {
    let active = true;
    const stop = poll(async () => {
      try {
        const result = await invoke<Snapshot>("workbench", { body: { op: "snapshot" } });
        if (active) { setError(""); setData(result); }
      } catch (e) {
        if (active) setError(String(e));
      }
      return 3000;
    });
    return () => { active = false; stop(); };
  }, [revision]);

  return <div className="workbench">
    {error && <p role="alert">{error} <button onClick={refresh}>{t("retry")}</button></p>}
    {data ? <TaskBoard data={data} refresh={refresh} notify={notify}/> : !error && <p>{t("loading")}</p>}
  </div>;
}

function LocalModels({ data, busy, run }: Controls & { data: Snapshot }) {
  const { engine, quota } = data;
  return <section className="task-card">
    <div className="task-line">
      <h2>{t("modelsQuota")}</h2>
      <button disabled={busy || (!engine.owned && !engine.installed)}
        onClick={() => run({ op: engine.owned ? "stop" : "start" })}>
        {t(engine.owned ? "stopModel" : "startModel")}
      </button>
    </div>
    {data.models.filter(m => m.id !== "demo" && m.id !== "cc").map(m => {
      const active = m.online && (m.id !== "9b" || engine.owned);
      const starting = m.id === "9b" && engine.owned;
      return <div className="task-line" key={m.id}>
        <span>{m.name}</span>
        <Badge appearance="tint" color={active ? "success" : "subtle"}>
          {t(active ? "online" : starting ? "modelStarting" : m.installed ? "offline" : "unavailable")}
        </Badge>
      </div>;
    })}
    {engine.error && <p role="alert">{engine.error}</p>}
    <div className="task-line">
      <label htmlFor="task-usage">{t("quotaToday")}</label>
      <strong>{quota.used} / {quota.limit}</strong>
    </div>
    <progress id="task-usage" max={quota.limit || 1} value={quota.used}/>
    <form className="metadata" key={quota.limit} onSubmit={event => {
      event.preventDefault();
      const limit = Number(new FormData(event.currentTarget).get("limit"));
      void run({ op: "quota", limit });
    }}>
      <label htmlFor="task-limit">{t("quotaLimit")}</label>
      <input id="task-limit" name="limit" type="number" defaultValue={quota.limit}
        required min={0} max={1000} step={1} disabled={busy}/>
      <button disabled={busy}>{t("save")}</button>
    </form>
    <span className="setting-help">{t("quotaHelp")}</span>
  </section>;
}

function ImportSession({ destination, close, run, busy, failure }: Controls & {
  destination: Destination; close: () => void; failure: string;
}) {
  const { project, task } = destination;
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);

  async function read(file?: File) {
    setText("");
    setError("");
    if (!file) return;
    if (file.size > 4_000_000) return setError(t("ccFileLarge"));
    setReading(true);
    try {
      const contents = await file.text();
      if (!contents.trim()) setError(t("ccFileHint"));
      else setText(contents);
    } catch (e) { setError(String(e)); }
    finally { setReading(false); }
  }

  return <dialog className="task-import" ref={el => { if (el && !el.open) el.showModal(); }}
    onCancel={e => busy ? e.preventDefault() : close()}>
    <h2>{t(task ? "ccFill" : "ccImport")}</h2>
    <p>{project || t("generalProject")} · {task ? task.id + " · " + task.prompt.slice(0, 100) : t("ccSaveAs")}</p>
    <p>{t("ccFileHint")}</p>
    <input type="file" accept=".md,.markdown,text/markdown" aria-label={t("ccFileHint")}
      disabled={busy || reading} onChange={e => read(e.target.files?.[0])}/>
    {text && <><p>{t("ccReview")}</p><pre>{text.slice(-650)}</pre></>}
    {(error || failure) && <p role="alert">{error || failure}</p>}
    <footer>
      <button disabled={busy} onClick={close}>{t("cancel")}</button>
      <button className="primary" disabled={busy || !text || reading} onClick={async () => {
        if (await run({ op: "import", project, text, id: task?.id })) close();
      }}>{t("ccConfirm")}</button>
    </footer>
  </dialog>;
}

function Status({ status }: { status: Task["status"] }) {
  return <Badge appearance="tint" color={status === "done" ? "success" : status === "failed" ? "danger"
    : status === "cancelled" ? "subtle" : status === "handoff" ? "warning" : "brand"}>
    {t(statuses[status])}
  </Badge>;
}

async function download(id: string) {
  const { name, text } = await invoke<{ name: string; text: string }>("workbench", { body: { op: "receipt", id } });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 4000);
}

function taskHint(data: Snapshot, target: string) {
  if (target === "demo") return t("demoNote");
  if (target === "cc") return t("ccNote");
  if (canSubmit(data, target)) return t("localNote");
  if (data.quota.used >= data.quota.limit) return t("noQuota");
  if (target !== "9b") return t("otherModelHint");
  if (!data.engine.installed) return t("missingModelHint");
  return t(data.engine.owned ? "loadingModelHint" : "startModelHint");
}

function Receipt({ task, data, busy, run, notify, draft, fill }: Props & Controls & {
  task: Task; data: Snapshot; draft: () => void; fill: () => void;
}) {
  const { id, target, status, result } = task;
  const handoff = target === "cc" && status === "handoff";
  const script = target === "script";
  const retry = !script && target !== "cc" && status === "failed";
  const blocked = retry && !canSubmit(data, target);
  return <article className="task-card task-receipt">
    <div className="task-line">
      <strong>{task.project} · {t("taskReceipt")}</strong>
      <Status status={status}/>
    </div>
    <div className="setting-help">{id} · {t("taskAttempt").replace("{n}", String(task.attempt))} · {task.step}</div>
    <p className="task-content">{task.prompt}</p>
    {task.error && <p role="alert">{task.error}</p>}
    {result && <pre>{result}</pre>}
    {blocked && <p className="setting-help">{taskHint(data, target)}</p>}
    {script && <p className="setting-help">{t("scriptReadOnly")}</p>}
    {handoff && <p className="setting-help">{t("ccInstructions")}</p>}
    <div className="metadata">
      {!script && ["queued", "running", "handoff"].includes(status) &&
        <button disabled={busy} onClick={() => run({ op: "cancel", id })}>{t("cancelTask")}</button>}
      {retry &&
        <button disabled={busy || blocked} onClick={() => run({ op: "retry", id })}>{t("retryTask")}</button>}
      {handoff && <button className="primary" disabled={busy} onClick={fill}>{t("ccFill")}</button>}
      {result && (status === "done" || script) && <>
        <button onClick={async () => {
          try { await navigator.clipboard.writeText(result); notify(t("copiedAnswer")); }
          catch (e) { notify(String(e)); }
        }}>{t("copyAnswer")}</button>
        <button onClick={() => run(speech(result))}>
          {t(Array.from(result).length > 120 ? "readFirst" : "readAnswer")}
        </button>
      </>}
      {task.path && status !== "cancelled" &&
        <button onClick={() => download(id).catch(e => notify(String(e)))}>{t(handoff ? "downloadOrder" : "downloadReceipt")}</button>}
      <button disabled={busy} onClick={draft}>{t("toDraft")}</button>
    </div>
    {task.path && status !== "cancelled" && <small className="setting-help">{task.path}</small>}
  </article>;
}

export function TaskBoard({ data, notify, refresh }: Props & { data: Snapshot; refresh: () => void }) {
  const [project, setProject] = useState("");
  const [prompt, setPrompt] = useState("");
  const [target, setTarget] = useState("demo");
  const [scope, setScope] = useState("");
  const [status, setStatus] = useState("");
  const [selected, setSelected] = useState("");
  const [older, setOlder] = useState<Task>();
  const [destination, setDestination] = useState<Destination>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const editor = useRef<HTMLTextAreaElement>(null);

  const current = data.tasks.some(row => row.id === selected);
  // 重复提交可能返回最近任务列表之外的旧回执。按编号读取，不再提交。
  useEffect(() => {
    if (!selected || current) return;
    let active = true;
    invoke<Task>("workbench", { body: { op: "get", id: selected } }).then(task => {
      if (active) setOlder(task);
    }).catch(e => {
      if (active) { setFailure(String(e)); setSelected(""); }
    });
    return () => { active = false; };
  }, [selected, current, data]);

  const rows = older && older.id === selected && !current ? [older, ...data.tasks] : data.tasks;
  const projects = Array.from(new Set(rows.map(row => row.project)));
  const filtered = filterTasks(rows, scope, status);
  const task = selected ? filtered.find(row => row.id === selected) : filtered[0];
  const models = data.models.filter(m => m.id !== "demo" && m.id !== "cc");
  const canRun = canSubmit(data, target);

  function select(id: string) {
    setScope(""); setStatus(""); setSelected(id); setFailure("");
  }

  async function run(body: Command) {
    const voice = body.op === "say" || body.op === "silence";
    if (!voice) setBusy(true);
    setFailure("");
    try {
      const response = await dispatch(body);
      if (response.id) select(response.id);
      notify(response.message);
      if (!voice) refresh();
      return true;
    } catch (e) {
      setFailure(String(e));
      return false;
    } finally {
      if (!voice) setBusy(false);
    }
  }

  function openImport(task?: Task) {
    setFailure("");
    setDestination({ project: task?.project ?? project.trim(), task });
  }

  return <>
    <div className="task-line">
      <h1>{t("workbench")}</h1>
      <div className="metadata">
        <button onClick={() => run(speech())}><Speaker216Regular/>{t("speakStatus")}</button>
        <button onClick={() => run({ op: "silence" })}><SpeakerMute16Regular/>{t("silence")}</button>
        <button aria-label={t("refreshTasks")} title={t("refreshTasks")} onClick={refresh}><ArrowSync16Regular/></button>
      </div>
    </div>
    {failure && !destination && <p role="alert">{failure}</p>}
    <div className="task-grid">
      <form className="task-card" onSubmit={async e => {
        e.preventDefault();
        if (!canRun || busy || !prompt.trim()) return;
        if (await run({ op: "submit", target, project: project.trim(), prompt: prompt.trim() })) setPrompt("");
      }}>
        <div className="task-line">
          <h2>{t("newTask")}</h2>
          <button type="button" disabled={busy} onClick={() => openImport()}>{t("ccImport")}</button>
        </div>
        <div className="task-inputs">
          <label>{t("taskProject")}
            <input list="task-projects" maxLength={50} value={project} placeholder={t("generalProject")}
              disabled={busy} onChange={e => setProject(e.target.value)}/>
            <datalist id="task-projects">{projects.map(name => <option key={name} value={name}/>)}</datalist>
          </label>
          <label>{t("taskTarget")}
            <select value={target} disabled={busy} onChange={e => setTarget(e.target.value)}>
              <option value="demo">{t("demoTask")}</option>
              <option value="cc">{t("ccTask")}</option>
              {models.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </label>
        </div>
        <textarea ref={editor} aria-label={t("taskPrompt")} placeholder={t("taskPromptHint")} required
          maxLength={2000} value={prompt} rows={2} disabled={busy} onChange={e => setPrompt(e.target.value)}/>
        <div className="task-line">
          <small className="setting-help">{taskHint(data, target)}</small>
          <small className="setting-help">{prompt.length}/2000</small>
          <button className="primary" disabled={!prompt.trim() || !canRun || busy}>
            {t(target === "cc" ? "makeHandoff" : "submitTask")}
          </button>
        </div>
      </form>
      <LocalModels data={data} run={run} busy={busy}/>
    </div>
    <div className="task-line task-filters">
      <h2>{t("taskHistory")} · {filtered.length}</h2>
      <select aria-label={t("allProjects")} value={scope} onChange={e => { setScope(e.target.value); setSelected(""); }}>
        <option value="">{t("allProjects")}</option>
        {projects.map(name => <option key={name} value={name}>{name}</option>)}
      </select>
      <select aria-label={t("allStatuses")} value={status} onChange={e => { setStatus(e.target.value); setSelected(""); }}>
        <option value="">{t("allStatuses")}</option>
        <option value="open">{t("taskOpen")}</option>
        {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
      </select>
      <form className="metadata" onSubmit={event => {
        event.preventDefault();
        const id = String(new FormData(event.currentTarget).get("id")).trim();
        if (id) select(id);
      }}>
        <input name="id" required aria-label={t("taskId")} placeholder={t("taskId")} maxLength={64}/>
        <button>{t("findTask")}</button>
      </form>
    </div>
    {task ? <div className="task-history">
      <div className="task-list" aria-label={t("taskHistory")}>
        {filtered.map(row => <button key={row.id} className="item" aria-current={row.id === task.id}
          onClick={() => setSelected(row.id)}>
          <span className="summary"><strong>{row.prompt}</strong>
            <small>{row.project} · {row.target === "script" ? t("scriptReport") : row.target === "demo" ? t("demoTask")
              : row.target === "cc" ? "CC Desk" : models.find(m => m.id === row.target)?.name ?? row.target}
              {" · "}{row.updated.slice(5, 16).replace("T", " ")}</small>
          </span>
          <Status status={row.status}/>
        </button>)}
      </div>
      <Receipt key={task.id} task={task} data={data} run={run} busy={busy} notify={notify} fill={() => openImport(task)}
        draft={() => {
          if (prompt.trim() && !window.confirm(t("replaceDraft"))) return;
          setProject(task.project);
          setPrompt(task.prompt);
          editor.current?.focus();
        }}/>
    </div> : <p className="task-placeholder">{t(selected ? "loading" : rows.length ? "noMatchingTasks" : "noTasks")}</p>}
    {destination && <ImportSession destination={destination} close={() => setDestination(undefined)}
      busy={busy} run={run} failure={failure}/>}
  </>;
}
