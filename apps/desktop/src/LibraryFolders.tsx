import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Add16Regular, ChevronDown16Regular, ChevronRight16Regular, Edit16Regular,
  Folder20Filled, FolderOpen20Filled, Search16Regular,
} from "@fluentui/react-icons";
import { Icon } from "./Detail";
import { filterApps, folderOf, type AppView, type LibraryFolder } from "./model/apps";
import { t } from "./i18n";

type FolderChange =
  | { action: "save"; original?: string; name: string; apps: string[] }
  | { action: "move"; id: string; target: string | null }
  | { action: "remove"; name: string };

export function useLibraryFolders() {
  const [folders, setFolders] = useState<LibraryFolder[]>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [collapsed, setCollapsed] = useState(new Set<string>());

  useEffect(() => {
    let active = true;
    invoke<LibraryFolder[]>("get_folders").then(result => {
      if (active) setFolders(result);
    }).catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, []);

  function collapse(name: string, value: boolean) {
    setCollapsed(old => {
      const next = new Set(old);
      if (value) next.add(name);
      else next.delete(name);
      return next;
    });
  }

  async function edit(change: FolderChange) {
    setSaving(true);
    try {
      setFolders(await invoke<LibraryFolder[]>("edit_folders", { change }));
      const target = change.action === "move" ? change.target : change.name;
      if (target) collapse(target, false);
      if (change.action === "save" && change.original && change.original !== target) collapse(change.original, false);
    } finally {
      setSaving(false);
    }
  }

  return { folders: folders ?? [], disabled: !folders || saving, error, collapsed, collapse, edit };
}

export function FolderHeader({ name, count, expanded, toggle, manage, disabled }: {
  name: string; count: number; expanded: boolean; toggle: () => void; manage: () => void; disabled: boolean;
}) {
  const label = t("editFolder") + "「" + name + "」";
  return <>
    <div className="folder-header">
      <button className="folder-toggle" onClick={toggle} aria-expanded={expanded} title={name}>
        {expanded ? <ChevronDown16Regular/> : <ChevronRight16Regular/>}
        {expanded ? <FolderOpen20Filled/> : <Folder20Filled/>}
        <strong>{name}</strong><small>{count}</small>
      </button>
      <button className="more" disabled={disabled} onClick={manage} title={label} aria-label={label}>
        <Edit16Regular/>
      </button>
    </div>
    {expanded && !count && <button className="folder-empty" disabled={disabled} onClick={manage}>
      <Add16Regular/>{t("addFolderMembers")}
    </button>}
  </>;
}

export function FolderDialog({ apps, folder, library, close, saved }: {
  apps: AppView[]; folder?: LibraryFolder; library: ReturnType<typeof useLibraryFolders>;
  close: () => void; saved: () => void;
}) {
  const [name, setName] = useState(folder?.name ?? "");
  const [selected, setSelected] = useState(folder?.apps ?? []);
  const [filter, setFilter] = useState("");
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");
  const { folders, disabled, edit } = library;
  const trimmed = name.trim();
  const duplicate = folders.some(f => f.name === trimmed && f.name !== folder?.name);
  const visible = filterApps(apps, filter, folders);
  const count = apps.filter(app => selected.includes(app.id)).length;

  async function submit() {
    setError("");
    try {
      if (removing && folder) await edit({ action: "remove", name: folder.name });
      else await edit({ action: "save", original: folder?.name, name: trimmed, apps: selected });
      saved();
    } catch (e) { setError(String(e)); }
  }

  return <dialog className="folder-dialog" aria-labelledby="folder-title"
    ref={el => { if (el && !el.open) el.showModal(); }}
    onCancel={e => { if (disabled) e.preventDefault(); else close(); }}>
    {removing && folder ? <>
      <h2 id="folder-title">{t("deleteFolderConfirm").replace("{name}", folder.name)}</h2>
      <p>{t("deleteFolderHint")}</p>
      <footer>
        <button disabled={disabled} onClick={() => { setRemoving(false); setError(""); }}>{t("cancel")}</button>
        <button className="danger" disabled={disabled} onClick={submit}>{t("deleteFolder")}</button>
      </footer>
    </> : <form onSubmit={e => { e.preventDefault(); void submit(); }}>
      <h2 id="folder-title">{t(folder ? "editFolder" : "newFolder")}</h2>
      <fieldset disabled={disabled}>
        <label>{t("folderName")}
          <input autoFocus required placeholder={t("folderExample")} value={name} onChange={e => setName(e.target.value)}/>
        </label>
      </fieldset>
      {duplicate && <p role="alert">{t("folderDuplicate")}</p>}
      <div className="folder-picker-title">
        <strong>{t("folderMembers")}</strong>
        <span>{t("folderSelected").replace("{n}", String(count))}</span>
      </div>
      <div className="search"><Search16Regular/>
        <input type="search" aria-label={t("search")} placeholder={t("search")} value={filter}
          onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }}
          onChange={e => setFilter(e.target.value)}/>
      </div>
      <div className="folder-picker">
        {visible.map(app => {
          const owner = folderOf(folders, app.id);
          const checked = selected.includes(app.id);
          const moving = checked && owner && owner !== folder?.name;
          return <label key={app.id}>
            <input type="checkbox" checked={checked} disabled={disabled} aria-label={app.name}
              onChange={() => setSelected(checked ? selected.filter(id => id !== app.id) : [...selected, app.id])}/>
            <Icon app={app}/>
            <span className="summary"><strong>{app.name}</strong><small>{app.id}</small></span>
            <small title={owner} className={moving ? "moving" : undefined}>
              {moving ? t("folderMoveFrom").replace("{name}", owner) : owner ?? app.category}
            </small>
          </label>;
        })}
        {!visible.length && <p>{t("none")}</p>}
      </div>
      <p className="setting-help">{t("folderHint")}</p>
      <footer>
        {folder && <button type="button" className="remove-folder" disabled={disabled}
          onClick={() => { setRemoving(true); setError(""); }}>{t("deleteFolder")}</button>}
        <button type="button" disabled={disabled} onClick={close}>{t("cancel")}</button>
        <button className="primary" disabled={disabled || !trimmed || duplicate}>{t("save")}</button>
      </footer>
    </form>}
    {error && <p role="alert">{error}</p>}
  </dialog>;
}
