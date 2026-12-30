// 由现有 QQ 桥注入单聊 API 和 NeoFlow CLI，本模块不读取凭据、不建立新连接。
import { createHash } from 'node:crypto';

const hash = value => createHash('sha256').update(value, 'utf8').digest('hex');
class OwnerChanged extends Error {}
const hint = '请引用问题、发送「Q编号 回答」或「@会话 留言」。用 /会话 或 /待答 查看列表，发「帮助」看教程。';
const tutorial = [
  'NeoFlow · 找会话',
  '运行中　看正在工作的会话',
  '分类　按项目查找，发 P编号 展开',
  '分类 CC Desk　只列这边的项目',
  '待处理　看需要你操作的会话',
  '/会话　看总览，发 Codex 或 CC Desk 分开看',
  '/会话 搜索词　按标题或项目查找',
  '',
  '发任务前，把 04 换成你的编号',
  '@04　只看目标',
  '@04 继续上次的工作',
  '每次都带编号，结果在原会话看。',
  '',
  '发 /待答 找问题。题号是 Q7 就发',
  'Q7 先做搜索',
].join('\n');
const legacy = /^(?:\/?(?:模型|model|思考|effort|项目|project)\s*\S*|\/?(?:新会话|new|跟随|follow|状态|status|停|stop)|\/?(?:接|resume)\s+[0-9a-f-]{4,})$/i;

function clipped(text, length, suffix = '…') {
  const chars = Array.from(text);
  return chars.length <= length ? text : chars.slice(0, length - Array.from(suffix).length).join('') + suffix;
}

// 扩展值本身可能含有 '='。只取指定索引，不向下游传整个 ext。
function index(ext, name) {
  const prefix = name + '=';
  const matches = ext.filter(s => typeof s === 'string' && s.startsWith(prefix));
  if (!matches.length) return undefined;
  const value = matches[0].slice(prefix.length);
  if (matches.length !== 1 || !value.trim() || value.length > 256) throw Error('无效索引');
  return value;
}

function detail(pending, id, page) {
  const question = pending.find(q => q.id === id);
  if (!question) return '这个问题不在待答列表。请用 /待答 查看。';
  const chars = Array.from(question.text);
  const pages = Math.ceil(chars.length / 1200);
  if (page < 1 || page > pages) return '请使用 /待答 ' + id + ' 查看第一页。';
  const next = page < pages ? '\n下一页 /待答 ' + id + ' ' + (page + 1) : '';
  return id + ' · ' + question.alias + ' ' + page + '/' + pages + '\n'
    + chars.slice((page - 1) * 1200, page * 1200).join('') + next + '\n用 ' + id + ' 回答';
}

function listing(command, page, bindings, pending) {
  const sessions = command !== '待答';
  const rows = sessions ? bindings : pending;
  if (!rows.length) return sessions ? '还没有会话。请在 NeoFlow 消息中心绑定。' : '目前没有待答问题。';
  const pages = Math.ceil(rows.length / 6);
  if (page < 1 || page > pages) return '请使用 /' + command + ' 1 到 /' + command + ' ' + pages + '。';
  const lines = rows.slice((page - 1) * 6, page * 6).map(row =>
    sessions
      ? '@' + row.alias + ' · ' + (row.provider === 'codex' ? 'Codex' : 'Claude')
      : row.id + ' · ' + row.alias + '  ' + clipped(row.text.replace(/\s+/gu, ' '), 130));
  const next = page < pages ? '\n下一页 /' + command + ' ' + (page + 1) : '';
  return command + ' ' + page + '/' + pages + '\n' + lines.join('\n') + next
    + (sessions ? '\n用 @会话 留言' : '\n用 Q编号 回答，或 /待答 Q编号 看全文');
}

// false 仅允许当前主人进入原桥。缺失配置、路由失败和不明引用均不能回退。
export function createBridge({ rpc, api, owners, ownerDigest, native, sessions, legacyProject = () => false, log }) {
  const seen = new Set();
  let pumping = false;

  function owner() {
    const ids = owners();
    if (!Array.isArray(ids) || ids.length !== 1 || typeof ids[0] !== 'string') return null;
    const id = ids[0].replace(/^qq:/, '');
    return id && hash(id) === ownerDigest ? id : null;
  }

  function post(id, body) {
    if (owner() !== id) throw new OwnerChanged();
    return api('POST', '/v2/users/' + encodeURIComponent(id) + '/messages', { msg_type: 0, ...body });
  }

  async function route(d, event, timestamp, ref) {
    if (![0, 103].includes(d.message_type ?? 0)) return '消息中心仅支持文字和引用回复。';
    const text = String(d.content ?? '').trim();
    // 帮助先于引用解析，避免把查教程的请求当成待答问题的答案。
    if (/^\/?(?:帮助|help)$/i.test(text)) return tutorial;
    if (sessions) {
      const command = text.replace(/^\//,'').replace(/\s+/g,' ')
        .replace(/^(?:项目分类|会话分类)(?= |$)/,'分类')
        .replace(/^(?:正在运行|运行中)(?:的?会话)?(?= |$)/,'运行中');
      const catalog = /^会话(?:\s|$)/.test(command);
      const shortcut = /^(?:分类|运行中|待处理|状态未知|空闲|codex|cc ?desk|p\d+)(?:\s+\d+)?$/i.test(command);
      const filtered = /^(?:分类|运行中|待处理|空闲|状态未知) (?:codex|cc ?desk)(?: \d+)?$/i.test(command)
        || /^(?:运行中|待处理|空闲|状态未知) p\d+(?: \d+)?$/i.test(command);
      if (catalog || shortcut || filtered) {
        if (d.attachments?.length) return hint;
        return sessions.list(catalog ? command.slice(2).trim() : command);
      }
      if (/^p\d+\s/i.test(command)) return '项目编号只能查看会话，未发送。请用 @会话编号 内容。';
    }
    const explicit = /^([Qq]\d+)(?:[\s:：]+([\s\S]+))?$/.exec(text);
    const quote = ref || d.message_type === 103 || d.msg_elements?.length || d.message_reference;
    if (quote || explicit || /^[qQ]\d/.test(text)) {
      if ((quote && !ref) || d.attachments?.length || text.startsWith('@') || text.startsWith('/')) return hint;
      if (!explicit && /^[qQ]\d/.test(text)) return hint;
      const quoted = ref && (await rpc({ op: 'resolve', ref })).id;
      const numbered = explicit?.[1].toUpperCase();
      if (ref && (!quoted || (numbered && numbered !== quoted))) return '引用和编号不一致。' + hint;
      const id = quoted || numbered;
      const answer = explicit ? explicit[2]?.trim() : text;
      if (!answer || !/^Q\d+$/.test(id)) return hint;
      const result = await rpc({ op: 'answer', id, text: answer, event });
      if (result.id !== id) throw Error('未确认');
      return id + ' 已存入 NeoFlow，待领取。';
    }

    if (sessions && /^[@＠][0-9０-９]+(?:\s|$)/u.test(text)) {
      const match = /^@(\d+)(?:\s+([\s\S]+))?$/.exec(text);
      if (!match || d.attachments?.length) return '未发送。请单独发 @编号 内容，只用文字。';
      const [, number, body] = match;
      const { bindings, retired_aliases = [], retired_unknown } = await rpc({ op:'overview' });
      if (bindings.some(b => b.alias === number) || legacyProject(number) ||
          retired_unknown || retired_aliases.includes(hash(number))) {
        return '编号和旧地址冲突或缺少历史，未发送。请在电脑核对。';
      }
      return sessions.direct(number, body, event, () => owner() !== null);
    }
    if (text.startsWith('/接问')) {
      const parsed = /^\/接问\s+(\S+)\s+([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i.exec(text);
      if (!parsed || d.attachments?.length) return '用法 /接问 专用别名 完整的Claude会话ID';
      if (!native) return '当前桥未配置 CC Desk。';
      try {
        const id = await native.start(parsed[1],parsed[2]);
        return id + ' 已登记。请按编号或引用问题回复。';
      } catch {
        return '接问未确认。请核对会话、专用别名和 /待答。仅支持正在等待回答的一道题。';
      }
    }
    if (!d.attachments?.length && legacy.test(text)) return false;
    const { bindings, messages, retired_aliases = [], retired_unknown } = await rpc({ op: 'overview' });
    const pending = messages.filter(m => m.kind === 'ask' && m.status === 'pending');
    const read = /^\/待答\s+(Q\d+)(?:\s+(\d+))?$/i.exec(text);
    if (read) return detail(pending, read[1].toUpperCase(), Number(read[2] ?? 1));
    const aliases = /^\/绑定(?:\s+(\d+))?$/.exec(text);
    if (aliases) return listing('绑定', Number(aliases[1] ?? 1), bindings, pending);
    const list = /^\/(会话|待答)(?:\s+(\d+))?$/.exec(text);
    if (list) return listing(list[1], Number(list[2] ?? 1), bindings, pending);
    if (text.startsWith('@')) {
      const direct = /^@(\S+)\s+([\s\S]+)$/.exec(text);
      if (!direct) return hint;
      const [, name, body] = direct;
      const target = bindings.find(b => b.alias.toLowerCase() === name.toLowerCase());
      if (!target) {
        if (retired_unknown || retired_aliases.includes(hash(name.toLowerCase()))) {
          return '别名已解绑或缺少绑定历史，不能转给同名旧项目。请用 /会话 核对。';
        }
        return legacyProject(name) === true ? false : '未找到此会话。请用 /会话 查看完整别名。';
      }
      if (d.attachments?.length) return '消息中心目前仅接收文字，附件未转发。';
      if (target.provider === 'claude' && /^ccdt-[a-f0-9]{64}$/.test(target.turn)) return '临时接问只处理原问题，请用 Q 编号回复。';
      // 重绑后缺少平台时间或时间与绑定相同，无法证明目标。首次绑定仍兼容旧事件格式。
      const bound = target.bound_ms ?? target.bound_at * 1000;
      if (target.rebound
        ? !d.timestamp || !Number.isFinite(bound) || timestamp <= bound
        : d.timestamp && timestamp < target.bound_at * 1000) {
        return '会话绑定已经变化，请用 /会话 确认后重发。';
      }
      const { alias, session, turn } = target;
      const { id } = await rpc({ op: 'direct', alias, session, turn, text: body, event });
      if (!/^M\d+$/.test(id)) throw Error('未确认');
      return id + ' 已存入 ' + alias + '，待领取。';
    }
    if (bindings.length || pending.length || /^\/(?:会话|待答|发给|切换)/.test(text)) return hint;
    return false;
  }

  async function handle(d) {
    try {
      const id = owner();
      const sender = d.author?.user_openid ?? d.author?.id;
      if (!id || id !== sender || d.author?.bot || typeof d.id !== 'string' || !d.id) return true;
      const timestamp = d.timestamp === undefined ? Date.now() : Date.parse(d.timestamp);
      if (!Number.isFinite(timestamp) || Date.now() - timestamp >= 3600000) return true;

      let result;
      try {
        const ext = d.message_scene?.ext ?? [];
        const idx = index(ext, 'msg_idx');
        const event = hash(JSON.stringify(['c2c', id, idx ? 'index' : 'id', idx ?? d.id]));
        // 窗口内平台重放不重复回复。重启后由消息中心或编号投递记录去重。
        if (seen.has(event)) return true;
        seen.add(event);
        if (seen.size > 1024) seen.delete(seen.values().next().value);
        result = await route(d, event, timestamp, index(ext, 'ref_msg_idx'));
      } catch {
        log('NeoFlow 入站未确认');
        result = '未确认投递，请先在 NeoFlow 核对会话和待答状态。' + hint;
      }
      if (result === false) return owner() !== id;
      if (Date.now() - timestamp < 3600000) {
        await post(id, { msg_id: d.id, msg_seq: 1, content: clipped(result, 1500) });
      }
    } catch {
      log('NeoFlow 主人校验或被动回复失败');
    }
    return true;
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      const id = owner();
      if (!id) return;
      if (native?.tick) void native.tick(() => owner() === id).catch(() => log('CC Desk 待答同步失败'));
      const { message, attempt } = await rpc({ op: 'claim' });
      if (!message) return;
      const ask = message.kind === 'ask';
      const prefix = message.id + ' · ' + message.alias + '\n';
      const suffix = ask ? '\n引用回复或发送「' + message.id + ' 回答」' : '';
      const more = ask ? '…（全文 /待答 ' + message.id + '）' : '…（全文在 NeoFlow）';
      const content = clipped(prefix + message.text, 1500 - suffix.length, more) + suffix;
      const receipt = { op: 'settle', id: message.id, delivery: 'unknown' };
      if (attempt !== undefined) receipt.attempt = attempt;
      try {
        const response = await post(id, { content });
        if (typeof response?.id === 'string' && response.id) {
          receipt.delivery = 'sent';
          const ref = response.ext_info?.ref_idx;
          if (ask && typeof ref === 'string' && ref.trim() && ref.length <= 256) receipt.ref = ref;
        }
      } catch (e) {
        // 原桥 API 将 HTTP 状态写在异常消息开头。断网、超时或 5xx 不可推断为未发送。
        if (e instanceof OwnerChanged || /^4(?!08)\d\d\b/.test(e?.message)) receipt.delivery = 'failed';
      }
      await rpc(receipt);
      if (receipt.delivery !== 'sent') log('NeoFlow 出站', receipt.id, receipt.delivery);
    } catch {
      // 回执落盘出错不补发。由核心把超时的 sending 标为结果不明。
      log('NeoFlow 领取或回执失败');
    } finally {
      pumping = false;
    }
  }

  return { handle, pump, owner };
}
