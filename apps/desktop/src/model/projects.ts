import type { Progress } from "./messages";

export const stages = { active: "本轮推进", later: "以后再做", done: "已完成", archived: "已归档" };
export type Stage = keyof typeof stages;
export const kinds = {
  skill: "Skill",
  component: "组件",
  environment: "开发环境",
  software: "我的软件",
  device: "共享设备",
};
export type Kind = keyof typeof kinds;
export type Resource = { id: string; name: string; kind: Kind; target: string };
export type Template = { name: string; steps: string[]; resources: string[] };
export type Project = Template & {
  id: string;
  path: string;
  goal: string;
  acceptance: string;
  later: string;
  blocker: string;
  agent: string;
  stage: Stage;
  completed: number;
  parent: string | null;
};
export type Ticket = { ticket: string; project: string; resource: string; owner: string };
export type Idea = { id: string; text: string };
export type Board = {
  ideas: Idea[];
  revision: number;
  limit: number;
  projects: Project[];
  resources: Resource[];
  templates: Template[];
  queue: Ticket[];
};

export function linkedResources(projects: Project[], p: Project) {
  const children = projects.filter((child) => child.parent === p.id);
  return [...new Set([p, ...children].flatMap((item) => item.resources))];
}

export function projectProgress(project: Project, progress: Progress[]) {
  return progress.find((row) => row.project === project.name);
}

export function status(p: Project, queue: Ticket[], report?: Progress) {
  if (p.blocker) return "有阻塞";
  const position = queue.findIndex((t) => t.project === p.id);
  if (position >= 0) return position === 0 ? "占用设备" : "设备排队";
  if (p.stage === "done") return "已完成";
  if (report)
    return { failed: "脚本失败", running: "脚本运行中", done: "脚本已完成", cancelled: "脚本已取消" }[
      report.status
    ];
  return stages[p.stage];
}
