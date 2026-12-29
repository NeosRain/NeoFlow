import { invoke } from "@tauri-apps/api/core";

export type Task = {
  id: string; project: string; prompt: string; target: string; attempt: number;
  status: "queued" | "running" | "reported" | "handoff" | "failed" | "done" | "cancelled";
  step: string; result: string; error: string; path: string; updated: string;
};
export type Snapshot = {
  tasks: Task[];
  quota: { limit: number; used: number };
  models: { id: string; name: string; port?: number | null; online: boolean; installed: boolean }[];
  engine: { owned: boolean; installed: boolean; error: string };
};
export type Command =
  | { op: "submit"; project: string; target: string; prompt: string }
  | { op: "import"; project: string; id?: string; text: string }
  | { op: "cancel" | "retry"; id: string }
  | { op: "quota"; limit: number }
  | { op: "say"; text?: string }
  | { op: "start" | "stop" | "silence" };

export function dispatch(body: Command) {
  return invoke<{ message: string; id?: string }>("workbench", { body });
}

export function filterTasks(rows: Task[], project: string, status: string) {
  return rows.filter(row => (!project || row.project === project) &&
    (!status || row.status === status || (status === "open" && ["queued", "running", "reported"].includes(row.status))));
}

export function canSubmit(data: Snapshot, target: string) {
  if (target === "cc" || target === "demo") return true;
  return data.quota.used < data.quota.limit && (target !== "9b" || data.engine.owned)
    && data.models.some(model => model.id === target && model.online);
}

export function speech(text?: string): Command {
  return text ? { op: "say", text: Array.from(text).slice(0, 120).join("") } : { op: "say" };
}
