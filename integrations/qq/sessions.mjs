import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { lstatSync, writeFileSync } from 'node:fs';

const names = {codex:'Codex', ccdesk:'CC Desk'};
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const digest = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const display = n => '@' + String(n).padStart(2, '0');
const size = 6;
const available = row => ['idle','running','background'].includes(row.state);

// 只展示一行短名称，避免在列表中携带目录、命令或伪造的下一行地址。
function label(text, max) {
  const clean = String(text ?? '').replace(/[\p{C}\s]+/gu, ' ').trim();
  if (/(?:[a-z]:[\\/]|\\\\|\/\w+\/|https?:\/\/|sk-[\w-]{12,}|(?:token|password|api[_-]?key)\s*[:=])/i.test(clean)) return '已隐藏';
  const chars = Array.from(clean);
  return chars.length > max ? chars.slice(0,max-1).join('') + '…' : clean;
}

function validated(key, rows) {
  const seen = new Set(), counts = new Map();
  const result = rows.map(row => {
    if (!uuid.test(row.id) || seen.has(row.id.toLowerCase()) ||
        typeof row.project !== 'string' || !row.project.trim()) throw Error('会话目录异常');
    seen.add(row.id.toLowerCase());
    const project = label(row.project.split(/[\\/]/).filter(Boolean).at(-1),22) || '无项目';
    const title = label(row.title,42) || '未命名';
    const caption = names[key] + ' · ' + project + ' · ' + title;
    counts.set(caption,(counts.get(caption) ?? 0)+1);
    const address = digest([key, row.id, row.project, row.device ?? null]);
    return { key, id:row.id, state:row.state, caption, address };
  });
  for (const row of result) {
    if (counts.get(row.caption) > 1) row.caption += ' · ' + row.id.slice(-6);
  }
  return result;
}

// 长期只保存不可复用的序号、目标摘要和防重摘要。事务内不等待任何远程操作。
function storage(dir, run) {
  const path = join(dir, 'sessions.sqlite');
  const marker = join(dir,'sessions.initialized');
  const file = lstatSync(path, {throwIfNoEntry:false});
  const marked = lstatSync(marker, {throwIfNoEntry:false});
  if (!!file !== !!marked || (marked && !marked.isFile())) throw Error('编号库不完整');
  if (file && (!file.isFile() || file.nlink !== 1)) throw Error('编号库路径异常');
  const db = new DatabaseSync(path, {timeout:2000});
  try {
    db.exec('BEGIN IMMEDIATE');
    if (!file) {
      // 首次建库后另存一个空标记。库意外丢失或变空时不能重新从 01 分配。
      writeFileSync(marker,'',{flag:'wx',mode:0o600});
      db.exec('CREATE TABLE targets (' +
        'n INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, platform TEXT NOT NULL, ' +
        'address TEXT NOT NULL, UNIQUE(owner,platform,address));' +
        'CREATE TABLE attempts (event TEXT PRIMARY KEY);');
    }
    const value = run(db);
    db.exec('COMMIT');
    return value;
  } finally {
    db.close();
  }
}

export function directory({ dir, ownerDigest, platforms }) {
  const store = run => storage(dir, run);
  async function read(key) {
    return validated(key, await platforms[key].list());
  }
  async function list(args) {
    const parts = args ? args.split(/\s+/) : [];
    const page = /^\d+$/.test(parts.at(-1)) ? Number(parts.pop()) : 1;
    const filter = parts.join(' ').toLowerCase();
    const offline = [], buckets = await Promise.all(Object.keys(names).map(async key => {
      try { return await read(key); }
      catch { offline.push(names[key] + ' 未连接或列表不可用'); return []; }
    }));
    const rows = [];
    // 按各端的最近顺序交替展示，防止活跃平台挤掉另一端。
    for (let i=0; i<Math.max(...buckets.map(b => b.length)); i++) {
      for (const bucket of buckets) {
        const row = bucket[i];
        if (!row) continue;
        if (row.caption.toLowerCase().includes(filter) || (row.key === 'ccdesk' && ['ccdesk','claude'].includes(filter))) rows.push(row);
      }
    }
    const pages = Math.ceil(rows.length / size);
    if (!pages) return [...offline,'未找到可用会话。用 /绑定 查看原别名。'].join('\n');
    if (page < 1 || page > pages) return '页码范围 1 到 ' + pages;
    const lines = store(db => {
      const insert = db.prepare('INSERT INTO targets (owner,platform,address) VALUES (?,?,?)');
      const find = db.prepare('SELECT n FROM targets WHERE owner=? AND platform=? AND address=?');
      return rows.slice((page-1)*size,page*size).map(row => {
        const key = [ownerDigest,row.key,row.address];
        const n = find.get(...key)?.n ?? insert.run(...key).lastInsertRowid;
        return display(n) + ' ' + row.caption + (available(row) ? '' : '（需在原端处理）');
      });
    });
    if (page < pages) lines.push('下一页 /会话 ' + [...parts,String(page+1)].join(' '));
    return ['会话 ' + page + '/' + pages, ...lines, ...offline, '发 @编号 内容 继续工作，/绑定 看旧别名'].join('\n');
  }

  async function direct(number, body, event, authorized) {
    const n = Number(number);
    const target = Number.isSafeInteger(n) && n > 0 && store(db =>
      db.prepare('SELECT platform,address FROM targets WHERE owner=? AND n=?').get(ownerDigest,n));
    if (!target) return '未知编号，未发送。请先用 /会话 核对。';
    const key = target.platform, header = display(n) + ' ' + names[key];
    let rows;
    try { rows = await read(key); }
    catch { return header + ' 未连接或列表异常，未发送。'; }
    const row = rows.find(r => r.address === target.address);
    if (!row) return header + ' 会话已失效或位置变化，未发送。请用 /会话 核对。';
    const to = display(n) + ' ' + row.caption;
    if (!available(row)) return to + '\n需在原端处理，未发送。';
    if (!body) return to + '\n仅查看，未发送。要继续请发送 ' + display(n) + ' 内容';
    if (!authorized() || body.includes('\0') || body.length > 8000) return to + '\n未发送，请核对身份或消息内容。';
    // 取得发送权后无论超时、重启或回执丢失都不自动重投。
    const claimed = store(db => db.prepare('INSERT OR IGNORE INTO attempts VALUES (?)').run(event).changes);
    if (!claimed) return '重复消息，未再次发送。请到原会话核对。';
    try {
      const result = await platforms[key].send(row.id,body);
      if (result === 'sent') return to + '\n已发送';
      if (result === 'queued') return to + '\n已排队';
      if (result === 'paused') return to + '\n已排队，队列暂停中';
    } catch { /* 可能已递交，统一报告未确认。 */ }
    return to + '\n投递未确认，请到原会话核对，勿重复发送。';
  }
  // 目录异常与平台已经尝试投递但没有回执分开报告。
  const checked = action => async (...args) => {
    try { return await action(...args); }
    catch { return '编号库或目录异常，未发送。请在电脑核对原编号库。'; }
  };
  return { list:checked(list), direct:checked(direct) };
}
