// CC Desk 的原生 AskUserQuestion 适配器。只处理当前正在等待的一个问题。
// 使用本机既有 ccdt 客户端，不要求远端 Claude 通过 SSH 操作本机。
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { writeFileSync, lstatSync } from 'node:fs';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

// 原端明确换题或数据不适用时不能重试。查询连接异常可以稍后重新核对。
class ReviewRequired extends Error {}
const run = promisify(execFile);
export function client(ccdt) {
  const dir = dirname(resolve(ccdt));
  const guard = fileURLToPath(new URL('./ccdt-guard.mjs',import.meta.url));
  async function command(action,session,text,expected) {
    try {
      const job = run(join(dir,'node.exe'),[guard,join(dir,'ccdt.mjs')],
        { windowsHide:true, timeout:30000, maxBuffer:4*1024*1024, encoding:'utf8' });
      job.child.stdin.on('error',()=>job.child.kill());
      job.child.stdin.end(JSON.stringify({action,session,text,expected}));
      const r=await job;
      return JSON.parse(r.stdout);
    } catch (error) {
      // ccdt status 对「正在等待回答」约定使用退出码 2，仍返回完整 JSON。
      if (action === 'status' && error.code === 2 && !error.killed) {
        const r = JSON.parse(error.stdout);
        if (r.state === 'awaiting_answer' || r.state === 'awaiting_approval') return r;
      }
      throw Error('CC Desk 命令没有返回可确认的结果');
    }
  }
  return {
    status:id=>command('status',id),
    answer:(id,text,stamp)=>command('answer',id,text,stamp),
  };
}

async function read(host,session) {
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(session)) throw new ReviewRequired('需要完整的 CC Desk 会话 ID');
  const row = await host.status(session);
  const {state,approval,updated_at,questionStamp} = row;
  if (!/^[a-f0-9]{64}$/.test(questionStamp)) throw new ReviewRequired('无法验证原题编号');
  if (row.session_id !== session || state !== 'awaiting_answer' || !updated_at ||
      approval?.kind !== 'question' || approval.questions?.length !== 1) {
    throw new ReviewRequired('仅支持指定会话当前的单个问题，审批和多问题须在原端处理');
  }
  const item = approval.questions[0];
  if (typeof item.question !== 'string' || !item.question.trim()) throw new ReviewRequired('未找到问题正文');
  const choices = (item.options ?? []).map(v=>typeof v==='string' ? v : v.label);
  const text = item.question + (choices.length ? '\n' + choices.join(' / ') : '') +
    (item.multiSelect ? '\n多选请用英文逗号分隔' : '');
  if (Array.from(text).length > 2000) throw new ReviewRequired('请在 CC Desk 阅读完整问题');
  const digest = createHash('sha256').update(JSON.stringify([session,updated_at,approval,questionStamp])).digest('hex');
  return {text,turn:'ccdt-'+digest,questionStamp};
}

export async function forward(host,alias,session) {
  const {turn,text} = await read(host,session);
  const route = {alias,session,turn};
  const {id} = await host.rpc({op:'native_ask',...route,text});
  if (!/^Q\d+$/.test(id)) throw Error('原生接问登记未确认');
  return {id,route};
}

export async function deliver(host,{route,id}) {
  const {message} = await host.rpc({op:'poll',...route});
  if (!message) return false;
  if (message.id !== id || message.kind !== 'ask' || message.status !== 'queued') {
    throw new ReviewRequired('存在其他留言，暂停转交。请先在本机核对');
  }
  const answer = message.answer?.trim();
  if (!answer || /^[-/]/.test(answer) || answer.includes('\0')) throw new ReviewRequired('请在原会话输入该答案');
  const {turn,questionStamp} = await read(host,route.session);
  if (turn !== route.turn) throw new ReviewRequired('Claude 已换问题，请在本机核对');
  const current = (await host.rpc({op:'poll',...route})).message;
  if (current?.id !== id || current.kind !== 'ask' || current.status !== 'queued' ||
      current.answer !== message.answer) throw new ReviewRequired('会话已变更');
  const receipt = await host.answer(route.session,answer,questionStamp);
  if (receipt?.session_id !== route.session || receipt.answered !== true || receipt.is_error) {
    throw new ReviewRequired('CC Desk 未确认接收，请在原会话核对，不自动重试');
  }
  await host.rpc({op:'ack',...route,id});
  return true;
}

// 命令最多执行 30 秒，本机回执另有 15 秒。仍在使用的标记可能属于另一个桥进程。
// 旧标记仅含题号，同样保留。超时只标记待核对，绝不通过删除标记来重发。
const SENDING_WINDOW_MS = 120_000;
const MAX_CHECKS = 3;
const stat = path => lstatSync(path, {throwIfNoEntry:false});

export function adapter(host, directory, log) {
  let active = true, version = 0, busy = false;
  const checks = new Map();

  async function start(alias, session) {
    try {
      return (await forward(host, alias, session)).id;
    } finally {
      // 即使事务已成功而本机响应丢失，下一次轮询也能发现新问题。
      active = true;
      version++;
    }
  }

  async function release(route, id) {
    try {
      if (!(await host.rpc({op:'poll', ...route})).message) {
        await host.rpc({op:'unbind', ...route});
      }
    } catch {
      // 已领取是终态。重启或下轮只补解绑，绝不再答题。
      log('CC Desk 临时会话清理未确认', id);
    }
  }

  async function hold(route, id, attempted = false) {
    checks.set(id, {count:MAX_CHECKS, attempted});
    await host.rpc({op:'native_hold', ...route, id});
    log('CC Desk 接问待核对', id);
  }

  async function processOne(route, entry, ownerValid) {
    const {id} = entry;
    if (entry.status === 'received') return release(route, id);

    // 本进程亲自调用了 answer 且挂起写入失败，可以直接补挂起，不再调用原端。
    const check = checks.get(id);
    if (check?.attempted) return hold(route, id, true);
    const flag = join(directory, 'attempt-' + route.turn);
    const previous = stat(flag) ?? stat(join(directory, 'attempt-' + id + '-' + route.turn));
    if (previous) {
      if (Date.now() - previous.mtimeMs >= SENDING_WINDOW_MS) await hold(route, id);
      return;
    }
    const count = check?.count ?? 0;
    if (count >= MAX_CHECKS) return hold(route, id);

    let attempted = false;
    const guarded = {
      ...host,
      async answer(session, text, stamp) {
        if (!ownerValid()) throw Error('主人已变更');
        // 先复核题面和队首，再在最后一个出站边界独占写入。两个进程只能有一方发送。
        writeFileSync(flag, id, {flag:'wx', mode:0o600, flush:true});
        attempted = true;
        return host.answer(session, text, stamp);
      },
    };
    try {
      if (!(await deliver(guarded, {route, id}))) return;
    } catch (error) {
      if (!attempted) {
        // 其他进程可能在本进程查询状态期间提交。由它决定接收或待核对。
        if (!ownerValid() || stat(flag)) return;
        if (!(error instanceof ReviewRequired) && count + 1 < MAX_CHECKS) {
          checks.set(id, {count:count + 1});
          log('CC Desk 复核暂时失败，稍后重查', id);
          return;
        }
      }
      return hold(route, id, attempted);
    }
    log('CC Desk 已接收', id);
    await release(route, id);
  }

  async function tick(ownerValid) {
    if (!active || busy) return;
    busy = true;
    try {
      const generation = version;
      const {bindings, messages} = await host.rpc({op:'overview'});
      if (generation === version) active = false;
      const jobs = [];
      const live = new Set();
      for (const binding of bindings) {
        const {alias, session, turn} = binding;
        if (binding.provider !== 'claude' || !/^ccdt-[a-f0-9]{64}$/.test(turn)) continue;
        // 兼容未提供 native_id 的旧视图，但不能凭旧别名的已领取记录解绑。
        const entry = messages.find(m => m.alias === alias && m.kind === 'ask' &&
          (binding.native_id === undefined
            ? ['pending', 'queued'].includes(m.status)
            : m.id === binding.native_id));
        if (!entry || !/^Q\d+$/.test(entry.id) ||
            !['pending', 'queued', 'received'].includes(entry.status)) continue;
        active = true;
        live.add(entry.id);
        if (entry.status !== 'pending' && ownerValid()) {
          jobs.push(processOne({alias, session, turn}, entry, ownerValid)
            .catch(() => log('CC Desk 接问状态同步失败', entry.id)));
        }
      }
      for (const id of checks.keys()) if (!live.has(id)) checks.delete(id);
      await Promise.all(jobs);
    } finally {
      busy = false;
    }
  }
  return {start, tick};
}
