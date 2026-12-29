// CC Desk 的原生 AskUserQuestion 适配器。只处理当前正在等待的一个问题。
// 使用本机既有 ccdt 客户端，不要求远端 Claude 通过 SSH 操作本机。
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { writeFileSync, existsSync } from 'node:fs';
import { promisify } from 'node:util';


const run = promisify(execFile);
export function client(ccdt) {
  const dir = dirname(resolve(ccdt));
  async function command(args) {
    try {
      const r = await run(join(dir,'node.exe'),[join(dir,'ccdt.mjs'),...args],
        { windowsHide:true, timeout:30000, maxBuffer:4*1024*1024, encoding:'utf8' });
      return JSON.parse(r.stdout);
    } catch (error) {
      // ccdt status 对「正在等待回答」约定使用退出码 2，仍返回完整 JSON。
      if (args[0] === 'status' && error.code === 2 && !error.killed) {
        const r = JSON.parse(error.stdout);
        if (r.state === 'awaiting_answer') return r;
      }
      throw Error('CC Desk 命令没有返回可确认的结果，请在原会话核对，不自动重试');
    }
  }
  return {

    status:id=>command(['status',id,'--json']),
    answer:(id,text)=>command(['answer',id,text,'--bg','--output-format','json']),
  };
}

async function read(host,session) {
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(session)) throw Error('需要完整的 CC Desk 会话 ID');
  const row = await host.status(session);
  const {state,approval,updated_at} = row;
  if (row.session_id !== session || state !== 'awaiting_answer' || !updated_at ||
      approval?.kind !== 'question' || approval.questions?.length !== 1) {
    throw Error('仅支持指定会话当前的单个问题，审批和多问题须在原端处理');
  }
  const item = approval.questions[0];
  if (typeof item.question !== 'string' || !item.question.trim()) throw Error('未找到问题正文');
  const choices = (item.options ?? []).map(v=>typeof v==='string' ? v : v.label);
  const text = item.question + (choices.length ? '\n' + choices.join(' / ') : '') +
    (item.multiSelect ? '\n多选请用英文逗号分隔' : '');
  if (Array.from(text).length > 2000) throw Error('请在 CC Desk 阅读完整问题');
  const digest = createHash('sha256').update(JSON.stringify([session,updated_at,approval])).digest('hex');
  return {text,turn:'ccdt-'+digest};
}

export async function forward(host,alias,session) {
  const {turn,text} = await read(host,session);
  const route = {alias,session,turn};
  await host.rpc({op:'bind',provider:'claude',...route});
  const {id} = await host.rpc({op:'ask',...route,key:'native-question',text});
  return {id,route};
}

export async function deliver(host,{route,id}) {
  const {message} = await host.rpc({op:'poll',...route});
  if (!message) return false;
  if (message.id !== id || message.kind !== 'ask' || message.status !== 'queued') {
    throw Error('存在其他留言，暂停转交。请先在本机核对');
  }
  const answer = message.answer?.trim();
  if (!answer || /^[-/]/.test(answer) || answer.includes('\0')) throw Error('请在原会话输入该答案');
  const {turn} = await read(host,route.session);
  if (turn !== route.turn) throw Error('Claude 已换问题，请在本机核对');
  const current = (await host.rpc({op:'poll',...route})).message;
  if (current?.id !== id || current.answer !== message.answer) throw Error('会话已变更');
  const receipt = await host.answer(route.session,answer);
  if (receipt?.session_id !== route.session || receipt.answered !== true || receipt.is_error) {
    throw Error('CC Desk 未确认接收，请在原会话核对，不自动重试');
  }
  await host.rpc({op:'ack',...route,id});
  return true;
}

// 只在启动、接问或存在待答时查表。CC Desk 运行中断不阻塞 QQ 发送队列。
export function adapter(host, directory, log) {
  let active = true, version = 0, busy = false;
  const failed = new Set();
  async function start(alias,session) {
    const ticket = await forward(host,alias,session);
    active = true;
    version++;
    return ticket.id;
  }
  async function processOne(route, entry, ownerValid) {
    const { id } = entry;
    if (!/^Q\d+$/.test(id) || failed.has(id)) return;
    const flag = join(directory, 'attempt-' + route.turn);
    if (existsSync(flag)) return;
    try {
      const guarded = {
        ...host, async answer(session,text) {
          if (!ownerValid()) throw Error('主人已变更');
          // 独占写入时只留消息编号，同题使用同一个标记。回执丢失或进程崩溃不得再次自动作答。
          writeFileSync(flag, id, {flag:'wx',mode:0o600});
          return host.answer(session,text);
        }
      };
      if (await deliver(guarded,{route,id})) {
        log('CC Desk 已接收',id);
        if (!(await host.rpc({op:'poll',...route})).message) await host.rpc({op:'unbind',...route});
      }
    } catch {
      failed.add(id);
      log('CC Desk 接问未确认，请在原会话核对',id);
    }
  }
  async function tick(ownerValid) {
    if (!active || busy) return;
    busy = true;
    try {
      const generation = version;
      const {bindings,messages} = await host.rpc({op:'overview'});
      if (generation === version) active = false;
      const jobs = [];
      for (const binding of bindings) {
        const {alias,session,turn} = binding;
        if (binding.provider !== 'claude' || !/^ccdt-[a-f0-9]{64}$/.test(turn)) continue;
        const entry = messages.find(m=>m.alias===alias && m.kind==='ask' && ['queued','pending'].includes(m.status));
        if (!entry) continue;
        active = true;
        if (entry.status==='queued' && ownerValid()) jobs.push(processOne({alias,session,turn},entry,ownerValid));
      }
      await Promise.all(jobs);
    } finally { busy = false; }
  }
  return {start,tick};
}
