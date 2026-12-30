import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// 不经 cmd 或 PowerShell。CC Desk 正文走 stdin，Codex 的 --message 只接受单个参数。
function invoke(command, args, input = '', env = process.env) {
  if (!command || !isAbsolute(command[0])) throw Error('本机程序不可用');
  return new Promise((resolve,reject) => {
    const child = execFile(command[0],[...command.slice(1),...args],{
      windowsHide:true, timeout:20000, maxBuffer:8*1024*1024, encoding:'utf8', env,
    },(error,stdout) => error ? reject(Error('平台命令未确认')) : resolve(stdout));
    child.stdin.on('error',() => reject(Error('平台输入失败')));
    child.stdin.end(input);
  });
}

function codexCommand() {
  // 只在绝对 PATH 目录查找程序，不从 QQ 桥工作目录启动同名脚本。
  for (const root of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(root)) continue;
    const bin = join(root,process.platform === 'win32' ? 'codex.exe' : 'codex');
    if (existsSync(bin)) return [bin];
  }
  if (process.env.APPDATA) {
    const cli = join(process.env.APPDATA,'npm','node_modules','@openai','codex','bin','codex.js');
    if (existsSync(cli)) return [process.execPath,cli];
  }
}

// 最近修改时间会受改标题等操作影响。按平台轮次顺序读最新一条，不读正文。
// 取不到历史时仍展示目录，但不把会话说成空闲。
function withTurnStates(home, rows) {
  let history;
  try {
    history = new DatabaseSync(join(home,'thread_history_1.sqlite'),{readOnly:true, timeout:1500});
    const last = history.prepare('SELECT status,completed_at FROM thread_turns ' +
      'WHERE thread_id=? ORDER BY rollout_ordinal DESC LIMIT 1');
    history.exec('BEGIN');
    return rows.map(row => {
      const turn = last.get(row.id);
      let state = 'unknown';
      if (turn?.status === 'inProgress' && turn.completed_at === null) state = 'running';
      if (['completed','interrupted','failed'].includes(turn?.status)) state = 'idle';
      return {...row,state};
    });
  } catch {
    return rows.map(row => ({...row,state:'unknown'}));
  } finally { history?.close(); }
}

export function codex({home = process.env.CODEX_HOME || join(homedir(),'.codex'), command = codexCommand()} = {}) {
  return {
    async list() {
      if (!command || !isAbsolute(home)) throw Error('Codex 未安装');
      // 当前桌面版将用户侧栏记录为 vscode，title 可能是完整首条消息，只取 name。
      const db = new DatabaseSync(join(home,'state_5.sqlite'),{ readOnly:true, timeout:1500 });
      try {
        const rows = db.prepare("SELECT id, cwd AS project, name AS title FROM threads " +
          "WHERE archived=0 AND source='vscode' AND thread_source IN ('user','chatgpt_handoff') " +
          "AND attached_thread_parent_id IS NULL ORDER BY COALESCE(recency_at_ms,updated_at*1000) DESC,id")
          .all();
        return withTurnStates(home,rows);
      } finally { db.close(); }
    },
    async send(id,text) {
      await invoke(command,['queue','--thread',id,'--message='+text],'',{ ...process.env, CODEX_HOME:home });
      return 'queued';
    },
  };
}

export function ccdesk({ ccdt, command } = {}) {
  if (!command && ccdt && isAbsolute(ccdt)) {
    command = [join(dirname(ccdt),'node.exe'),join(dirname(ccdt),'ccdt.mjs')];
  }
  return {
    async list() {
      const rows = JSON.parse(await invoke(command,['sessions','--all','--json']));
      return rows.map(({session_id:id,project,title,state,device}) => ({id,project,title,state,device}));
    },
    async send(id,text) {
      const r = JSON.parse(await invoke(command,['tell',id,'--queue','--json'],text));
      if (r.session_id !== id || r.is_error || typeof r.sent !== 'boolean') throw Error('CC Desk 回执异常');
      if (r.sent) return 'sent';
      return r.queued?.paused ? 'paused' : 'queued';
    },
  };
}
