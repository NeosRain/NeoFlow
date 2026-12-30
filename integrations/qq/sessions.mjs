import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { lstatSync, writeFileSync } from 'node:fs';

const names = {codex:'Codex', ccdesk:'CC Desk'};
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const digest = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const display = n => '@' + String(n).padStart(2, '0');
const size = 6;
const available = row => ['idle','running','background'].includes(row.state) ||
  (row.key === 'codex' && row.state === 'unknown');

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
    return { key, id:row.id, state:row.state, caption, address, project, group:projectKey(row.project) };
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

// 一条运行中会话对应平台上的进行中轮次，后台工作也计入，等待确认单列。
const states = new Map([
  ['running', '运行中'], ['background', '后台运行'], ['idle', '空闲'],
  ['awaiting_approval', '待审批'], ['awaiting_answer', '待回答'], ['terminal', '终端接管'],
]);
const stateName = row => states.get(row.state) ?? '状态未知';
function category(row) {
  if (['running','background'].includes(row.state)) return '运行中';
  if (['awaiting_answer','awaiting_approval','terminal'].includes(row.state)) return '待处理';
  return stateName(row);
}
const rank = row => ['运行中','待处理','空闲','状态未知'].indexOf(category(row));
const active = row => category(row) === '运行中';
const pending = row => category(row) === '待处理';

// 只对展示用的项目归类做规范化。会话地址仍比对原始路径、平台、设备和完整 ID。
function projectKey(path) {
  const windows = path.replace(/^\\\\\?\\/u, '').replaceAll('\\','/');
  return digest(/^(?:[a-z]:\/|\/\/)/i.test(windows)
    ? windows.toLowerCase().replace(/\/+$/,'') : path.replace(/\/+$/,''));
}

function query(args) {
  const parts = args ? args.trim().split(/\s+/) : [];
  const page = /^\d+$/.test(parts.at(-1)) ? Number(parts.pop()) : 1;
  const term = parts.join(' ');
  const status = term.match(/^(运行中|待处理|空闲|状态未知)(?: |$)/)?.[1];
  const groups = /^分类(?: (?:codex|cc ?desk))?$/i.test(term);
  const rest = groups ? term.slice(2).trim() : status ? term.slice(status.length).trim() : term;
  const platform = /^(?:cc ?desk|claude)$/i.test(rest) ? 'ccdesk' : /^codex$/i.test(rest) ? 'codex' : null;
  const project = /^p\d+$/i.test(rest) ? rest.toUpperCase() : null;
  const shortcut = status && (!rest || platform) || groups || project;
  return {page,status,project,platform,home:!args,groups,
    filter:platform || project || rest==='全部' ? '' : rest.toLowerCase(),
    next:shortcut ? '/'+term : '/会话'+(term ? ' '+term : '')};
}

function collectProjects(db, owner, rows) {
  db.exec('CREATE TABLE IF NOT EXISTS projects (' +
    'n INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, address TEXT NOT NULL, UNIQUE(owner,address))');
  const find = db.prepare('SELECT n FROM projects WHERE owner=? AND address=?');
  const add = db.prepare('INSERT INTO projects (owner,address) VALUES (?,?)');
  const groups = new Map();
  for (const row of rows) {
    let group = groups.get(row.group);
    if (!group) {
      const n = find.get(owner,row.group)?.n ?? add.run(owner,row.group).lastInsertRowid;
      group = {code:'P'+n, name:row.project, rows:[], platforms:new Set(), running:0};
      groups.set(row.group,group);
    }
    group.rows.push(row);
    group.platforms.add(row.key);
    if (active(row)) group.running++;
  }
  return [...groups.values()].sort((a,b) => b.running-a.running);
}

function projectLine(group) {
  return group.code+' '+group.name+' · '+group.rows.length+' 条'+
    (group.running ? ' · '+group.running+' 运行中' : '');
}

function projectMenu(groups, q, warnings) {
  if (!groups.length) return [...warnings,'没有可查看的项目。'].join('\n');
  const pages = Math.ceil(groups.length/24);
  if (q.page < 1 || q.page > pages) return '分类页码范围 1 到 '+pages;
  const sections = [
    ['两个平台',g => g.platforms.size > 1],
    ['Codex',g => g.platforms.size === 1 && g.platforms.has('codex')],
    ['CC Desk',g => g.platforms.size === 1 && g.platforms.has('ccdesk')],
  ];
  const result = ['按项目分类 · '+groups.length+' 项','发 P编号 展开项目，发「运行中」看任务',...warnings];
  let skip=(q.page-1)*24, left=24;
  for (const [name,keep] of sections) {
    const all=groups.filter(keep);
    const part=all.slice(skip,skip+left);
    if (part.length) result.push('', '【'+name+'】', ...part.map(projectLine));
    skip=Math.max(0,skip-all.length);
    left-=part.length;
  }
  if (q.page < pages) result.push('下一页 '+q.next+' '+(q.page+1));
  return result.join('\n');
}

function sessionLines(db, owner, rows) {
  const insert = db.prepare('INSERT INTO targets (owner,platform,address) VALUES (?,?,?)');
  const find = db.prepare('SELECT n FROM targets WHERE owner=? AND platform=? AND address=?');
  // 同一页首次分配沿用旧目录次序，活动优先只影响显示顺序。
  const numbers = new Map();
  for (const row of rows.toSorted((a,b)=>a.order-b.order)) {
    const key = [owner,row.key,row.address];
    numbers.set(row,find.get(...key)?.n ?? insert.run(...key).lastInsertRowid);
  }
  return rows.map(row=>display(numbers.get(row))+' '+row.caption+' · '+stateName(row)+
    (available(row) ? '' : '（需在原端处理）'));
}

function homePage(db, owner, rows, groups, warnings, keys) {
  const counts = keys.map(key=>names[key]+' '+rows.filter(r=>r.key===key).length);
  const running = rows.filter(active).length, waiting = rows.filter(pending).length;
  const result = [...(counts.length ? [counts.join('　')] : []),...warnings];
  if (!rows.length) return [...result,'未找到可用会话。用 /绑定 查看原别名。'].join('\n');
  result.push('运行中 '+running+'　待处理 '+waiting);
  const shown = rows.length <= size ? rows : rows.filter(r=>active(r)||pending(r)).slice(0,size);
  result.push(...sessionLines(db,owner,shown));
  if (waiting && running+waiting > size) result.push('发「待处理」查看需要操作的会话');
  result.push('', '项目分类 · 发「分类」看全部 '+groups.length+' 项');
  for (const group of groups.slice(0,4)) result.push(projectLine(group));
  result.push('发 '+groups[0].code+' 看项目，发 Codex 或 CC Desk 按平台看',
    '发「运行中」只看任务，/会话 关键词 搜索');
  return result.join('\n');
}

function filteredPage(db,owner,rows,groups,q,warnings) {
  if (q.groups) return projectMenu(groups,q,warnings);
  if (q.project) {
    const group = groups.find(g=>g.code===q.project);
    if (!group) return [...warnings,'找不到这个项目。发「分类」重新查看。'].join('\n');
    rows=group.rows;
  }
  if (q.status) rows=rows.filter(r=>category(r)===q.status);
  if (q.filter) rows=rows.filter(r=>r.caption.toLowerCase().includes(q.filter));
  if (!rows.length) {
    const reason = q.status==='运行中'
      ? (warnings.length ? '可核对的会话里未发现运行中的任务。' : '当前没有运行中的会话。')
      : '没有匹配的会话。发「分类」按项目找。';
    return [...warnings,reason].join('\n');
  }
  const pages = Math.ceil(rows.length/size);
  if (q.page < 1 || q.page > pages) return '页码范围 1 到 ' + pages;
  const title = [q.status,q.platform && names[q.platform],q.project].filter(Boolean).join(' · ') || '会话';
  const result = [title+' · '+rows.length+' 条　'+q.page+'/'+pages,...warnings];
  result.push(...sessionLines(db,owner,rows.slice((q.page-1)*size,q.page*size)));
  if (q.page < pages) result.push('下一页 '+q.next+' '+(q.page+1));
  result.push('单发 @编号 核对，加内容发任务');
  return result.join('\n');
}

export function directory({ dir, ownerDigest, platforms }) {
  const store = run => storage(dir, run);
  async function read(key) {
    return validated(key, await platforms[key].list());
  }
  async function list(args) {
    const q = query(args);
    // 指定平台时不必等待另一端连接。
    const keys = q.platform ? [q.platform] : Object.keys(names);
    const results = await Promise.allSettled(keys.map(read));
    const warnings = [], online = [], buckets = [];
    results.forEach((result,i) => {
      const key = keys[i];
      if (result.status === 'rejected') {
        warnings.push(names[key]+' 未连接或列表不可用');
        return;
      }
      const unknown = result.value.filter(r => category(r)==='状态未知').length;
      if (unknown) warnings.push(names[key]+' 有 '+unknown+' 条状态未知');
      online.push(key);
      buckets.push(result.value);
    });
    const rows = [];
    for (let i=0; i<Math.max(0,...buckets.map(b=>b.length)); i++) {
      for (const bucket of buckets) if (bucket[i]) rows.push({...bucket[i],order:rows.length});
    }
    rows.sort((a,b)=>rank(a)-rank(b));
    return store(db => {
      const groups = collectProjects(db,ownerDigest,rows);
      return q.home ? homePage(db,ownerDigest,rows,groups,warnings,online)
        : filteredPage(db,ownerDigest,rows,groups,q,warnings);
    });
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
    const to = display(n) + ' ' + row.caption + ' · ' + stateName(row);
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
