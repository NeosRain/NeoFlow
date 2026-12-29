// 仅被动读取指定进程、心跳和维护窗口。无 QQ 连接，不管理桥进程。
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs, promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const probeLimit = 8000;
const usage = 'node soak.mjs --home <NeoFlow 根目录> --pid-file <桥 PID 文本文件> --out <独立验收目录> [--seconds 86400] [--every 30]';
const command = String.raw`$ErrorActionPreference = 'Stop'
try { $p = [Diagnostics.Process]::GetProcessById([int]$env:NF_WATCH_PID) }
catch [ArgumentException] { '{"state":"dead"}'; exit 0 }
if ($p.ProcessName -ne 'node') { '{"state":"other"}'; exit 0 }
@{
  state = 'alive'
  startMs = ([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds()
  privateBytes = [long]$p.PrivateMemorySize64
  cpuMs = [long]$p.TotalProcessorTime.TotalMilliseconds
} | ConvertTo-Json -Compress`;

async function windowsProbe(pid) {
  const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const {stdout} = await run(shell, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden',
    '-Command', command], {
    windowsHide:true, timeout:probeLimit, maxBuffer:4096,
    env:{SystemRoot:process.env.SystemRoot, TEMP:process.env.TEMP, TMP:process.env.TMP, NF_WATCH_PID:String(pid)},
  });
  return JSON.parse(stdout);
}

function regular(file) {
  const entry = lstatSync(file, {throwIfNoEntry:false});
  if (entry && (!entry.isFile() || entry.nlink !== 1)) throw Error('需要独立的普通文件');
  return entry;
}

function numberFile(file, max) {
  try {
    const entry = regular(file);
    if (!entry) return null;
    if (entry.size > 64) return NaN;
    const bytes = readFileSync(file);
    const raw = bytes.toString(bytes[0] === 255 && bytes[1] === 254 ? 'utf16le' : 'utf8').trim();
    const n = Number(raw);
    return /^\d+$/.test(raw) && Number.isSafeInteger(n) && n > 0 && n <= max ? n : NaN;
  } catch {
    return NaN;
  }
}

function windows(file) {
  try {
    const entry = regular(file);
    if (!entry) return [];
    if (entry.size > 65_536) return null;
    const rows = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (Array.isArray(rows) && rows.every(w => Number.isSafeInteger(w?.from) &&
        Number.isSafeInteger(w?.to) && w.from > 0 && w.to > w.from)) return rows;
  } catch {
    return null;
  }
  return null;
}

function atomic(file, data) {
  regular(file);
  const tmp = file + '.' + randomUUID() + '.tmp';
  writeFileSync(tmp, data, {flag:'wx', mode:0o600, flush:true});
  renameSync(tmp, file);
}

async function observe(options, now, probe) {
  const {pidFile, home, out} = options;
  const began = now();
  const pid = numberFile(pidFile, 2147483647) || null;
  let proc = pid ? 'unknown' : 'missingPid';
  let data;
  if (pid) {
    try {
      data = await probe(pid);
      if (['alive', 'dead', 'other'].includes(data?.state)) proc = data.state;
      if (pid !== numberFile(pidFile, 2147483647)) proc = 'changed';
    } catch (e) {
      if (e?.killed || e?.code === 'ETIMEDOUT') proc = 'timeout';
    }
  }
  const heartbeat = numberFile(join(home, 'messages.pulse'), 9999999999);
  const at = now();
  if (at - began >= probeLimit) proc = 'timeout';
  const age = Number.isFinite(heartbeat) ? Math.floor(at / 1000) - heartbeat : null;
  const pulse = heartbeat === null ? 'missing' : age === null ? 'invalid'
    : age < 0 ? 'future' : age < 30 ? 'fresh' : 'stale';
  const status = pulse === 'fresh' && proc === 'alive' ? 'healthy'
    : ['missing', 'stale'].includes(pulse) || proc === 'dead' ? 'interrupted' : 'unknown';

  const metric = value => proc === 'alive' && Number.isSafeInteger(value) && value >= 0 ? value : null;
  const startMs = metric(data?.startMs);
  const plan = windows(join(out, 'planned.json'));
  const planned = ts => plan === null ? null : plan.some(w => ts >= w.from * 1000 && ts < w.to * 1000);
  return {
    at, pid, proc, pulse, age, status, startMs,
    cpuMs:metric(data?.cpuMs), privateBytes:metric(data?.privateBytes),
    planned:planned(at), startPlanned:startMs === null ? null : planned(startMs),
  };
}

function summary(meta, rows, asOfMs) {
  const {startedMs, deadlineMs, periodMs} = meta;
  const expected = Math.ceil((deadlineMs - startedMs) / periodMs);
  const complete = asOfMs >= deadlineMs;
  const due = complete ? expected : Math.min(expected, Math.floor((asOfMs - startedMs) / periodMs) + 1);
  const s = {
    startedMs, deadlineMs, periodMs, asOfMs, complete, expected, due, sampled:rows.length,
    missed:due - rows.length, longestGapMs:0, counts:{healthy:0, interrupted:0, unknown:0},
    plannedInterruptions:0, invalidPlans:0, restarts:0, plannedRestarts:0, peakPrivateBytes:null,
    observedCpuMs:0, cpuPairs:0, timeouts:0, latest:rows.at(-1) ?? null, events:[],
  };
  let prev, lastAlive;
  const note = (time, text) => {
    s.events.push({time, text});
    if (s.events.length > 20) s.events.shift();
  };
  for (const r of rows) {
    const gap = r.at - (prev?.at ?? startedMs);
    s.longestGapMs = Math.max(s.longestGapMs, gap);
    const skipped = r.slot - (prev?.slot ?? -1) - 1;
    if (skipped) note(r.at, '缺少 ' + skipped + ' 个采样点');
    s.counts[r.status]++;
    if (r.proc === 'timeout') s.timeouts++;
    if (r.planned === null) s.invalidPlans++;
    if (r.status === 'interrupted' && r.planned) s.plannedInterruptions++;
    if (r.status !== prev?.status) note(r.at, {
      healthy:'心跳新鲜且指定进程存活', interrupted:'观测到间断', unknown:'观测状态不明',
    }[r.status]);
    if (r.privateBytes !== null) s.peakPrivateBytes = Math.max(s.peakPrivateBytes ?? 0, r.privateBytes);
    if (r.proc === 'alive' && r.startMs !== null) {
      if (lastAlive && (r.pid !== lastAlive.pid || r.startMs !== lastAlive.startMs)) {
        s.restarts++;
        if (r.startPlanned) s.plannedRestarts++;
        note(r.at, r.startPlanned ? '计划窗口内启动新进程' : '检测到进程更替');
      }
      if (prev && prev === lastAlive && !skipped && gap <= periodMs * 1.5 &&
          r.pid === prev.pid && r.startMs === prev.startMs &&
          prev.cpuMs !== null && r.cpuMs !== null && r.cpuMs >= prev.cpuMs) {
        s.cpuPairs++;
        s.observedCpuMs += r.cpuMs - prev.cpuMs;
      }
      lastAlive = r;
    }
    prev = r;
  }
  const tail = due - ((prev?.slot ?? -1) + 1);
  if (tail > 0) note(asOfMs, '末尾缺少 ' + tail + ' 个采样点');
  s.longestGapMs = Math.max(s.longestGapMs, Math.min(asOfMs, deadlineMs) - (prev?.at ?? startedMs));
  return s;
}

const stamp = time => new Date(time).toISOString();
function markdown(s) {
  const r = s.latest;
  const memory = bytes => bytes === null ? '不可用' : (bytes / 1048576).toFixed(1) + ' MiB';
  const health = s.sampled ? (100 * s.counts.healthy / s.sampled).toFixed(2) + '%' : '无样本';
  return [
    '# NeoFlow QQ 桥被动观察 · ' + (s.complete ? '已结束' : '进行中'),
    '',
    '观察时段 ' + stamp(s.startedMs) + ' 至 ' + stamp(s.deadlineMs) + '，时间均为 UTC。',
    '计量截至 ' + stamp(s.asOfMs) + '，每 ' + s.periodMs / 1000 + ' 秒一个采样点。',
    '',
    '| 指标 | 观测值 |', '| --- | --- |',
    '| 全期计划采样 | ' + s.expected + ' |',
    '| 截至当前的应采 / 实采 / 缺样 | ' + [s.due, s.sampled, s.missed].join(' / ') + ' |',
    '| 健康 / 间断 / 不明 | ' + Object.values(s.counts).join(' / ') + ' |',
    '| 实采健康比例 | ' + health + ' |',
    '| 最长采样间隔 | ' + (s.longestGapMs / 1000).toFixed(1) + ' 秒 |',
    '| 维护窗口内的间断采样 | ' + s.plannedInterruptions + ' |',
    '| 进程更替 / 其中计划窗口内启动 | ' + s.restarts + ' / ' + s.plannedRestarts + ' |',
    '| 进程查询超时 / 维护计划无效 | ' + s.timeouts + ' / ' + s.invalidPlans + ' |',
    '| 最近心跳年龄 | ' + (r?.age == null ? '不可用' : r.age + ' 秒') + ' |',
    '| 最近进程状态 | ' + (r?.proc ?? '无样本') + ' |',
    '| 最近 / 峰值私有内存 | ' + memory(r?.privateBytes ?? null) + ' / ' + memory(s.peakPrivateBytes) + ' |',
    '| 可比采样间 CPU 用时 | ' + (s.cpuPairs ? (s.observedCpuMs / 1000).toFixed(3) + ' 秒' : '不可用') + ' |',
    '',
    '心跳年龄在 0 至 29 秒且指定 PID 对应的 Node 进程存活才记为健康。该指标无法证明真实消息送达。',
    '休眠、关机和观察器暂停均可能造成缺样。只计算实采比例，不推算全天在线时长。',
    'CPU 只累加同一进程相邻且无长间隔的读数差。维护窗口按预登记的时间匹配，未排除任何间断。',
    '', '## 最近变化', '',
    ...s.events.map(e => '- ' + stamp(e.time) + '　' + e.text), '',
  ].join('\n');
}

// 内置 SQLite 的独占锁随进程退出释放。断电后仍按原始截止时间继续，不靠 PID 回收锁。
function open(file) {
  regular(file);
  regular(file + '-journal');
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; ' +
      'CREATE TABLE IF NOT EXISTS run (id INTEGER PRIMARY KEY, meta TEXT); ' +
      'CREATE TABLE IF NOT EXISTS samples (slot INTEGER PRIMARY KEY, data TEXT); COMMIT;');
    return db;
  } catch {
    db.close();
    throw Error('验收目录已被占用或数据库不可写');
  }
}

function inside(parent, child) {
  const name = relative(parent, child);
  return name !== '..' && !name.startsWith('..' + sep) && !isAbsolute(name);
}

export async function soak({home, pidFile, out, seconds = 86400, every = 30},
    {now = Date.now, wait = sleep, probe = windowsProbe} = {}) {
  if (![seconds, every].every(v => Number.isInteger(v) && v > 0) ||
      seconds > 86400 || every > 3600 || !home || !pidFile || !out) throw Error(usage);
  home = realpathSync(home);
  pidFile = resolve(pidFile);
  out = resolve(out);
  if (inside(home, out)) throw Error('请指定独立验收目录');
  if (/^(?:observations\.sqlite(?:-.+)?|report\.md|state\.json|planned\.json|samples\.ndjson)$/i.test(basename(pidFile))) {
    throw Error('请单独指定桥 PID 文件');
  }
  mkdirSync(out, {recursive:true});
  out = realpathSync(out);
  if (inside(home, out)) throw Error('请指定独立验收目录');
  const signature = createHash('sha256').update(JSON.stringify([home, pidFile, seconds, every])).digest('hex');
  const db = open(join(out, 'observations.sqlite'));
  try {
    const saved = db.prepare('SELECT meta FROM run WHERE id=1').get();
    let meta;
    if (saved) {
      meta = JSON.parse(saved.meta);
      if (meta.signature !== signature) throw Error('该验收目录已用于其他观察参数');
    } else {
      if (['report.md','state.json','samples.ndjson'].some(name => regular(join(out,name)))) {
        throw Error('目录已有其他验收文件，拒绝覆盖');
      }
      const startedMs = now();
      meta = {startedMs, deadlineMs:startedMs + seconds * 1000, periodMs:every * 1000, signature};
      db.prepare('INSERT INTO run VALUES (1, ?)').run(JSON.stringify(meta));
    }
    const {startedMs, deadlineMs, periodMs} = meta;
    const rows = db.prepare('SELECT data FROM samples ORDER BY slot').all().map(r => JSON.parse(r.data));
    const insert = db.prepare('INSERT INTO samples VALUES (?, ?)');
    function publish(at) {
      const s = summary(meta, rows, at);
      if (s.complete) atomic(join(out, 'samples.ndjson'), rows.map(r => JSON.stringify(r) + '\n').join(''));
      atomic(join(out, 'report.md'), markdown(s));
      atomic(join(out, 'state.json'), JSON.stringify(s, null, 2) + '\n');
      return s;
    }
    for (;;) {
      const at = now();
      if (at < (rows.at(-1)?.at ?? startedMs)) throw Error('系统时间倒退，暂停观察');
      if (at >= deadlineMs) return publish(deadlineMs);
      const next = startedMs + ((rows.at(-1)?.slot ?? -1) + 1) * periodMs;
      if (next > at) {
        await wait(Math.min(next, deadlineMs) - at);
        continue;
      }
      const row = await observe({home, pidFile, out}, now, probe);
      if (row.at < at) throw Error('系统时间倒退，暂停观察');
      if (row.at >= deadlineMs) return publish(deadlineMs);
      // 以观测完成时的墙钟时隙入账，休眠后不会为错过的时隙补写新鲜心跳。
      row.slot = Math.floor((row.at - startedMs) / periodMs);
      row.gapMs = row.at - (rows.at(-1)?.at ?? startedMs);
      row.probeMs = row.at - at;
      insert.run(row.slot, JSON.stringify(row));
      rows.push(row);
      publish(row.at);
    }
  } finally {
    db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const {values} = parseArgs({options:{
    home:{type:'string'}, 'pid-file':{type:'string'}, out:{type:'string'},
    seconds:{type:'string', default:'86400'}, every:{type:'string', default:'30'},
    help:{type:'boolean'},
  }});
  if (values.help) console.log(usage);
  else {
    try {
      const s = await soak({home:values.home, pidFile:values['pid-file'], out:values.out,
        seconds:Number(values.seconds), every:Number(values.every)});
      console.log('观察完成，实采 ' + s.sampled + '，缺样 ' + s.missed);
    } catch (e) {
      console.error(e.code ? '观察器停止 ' + e.code : e.message);
      process.exitCode = 1;
    }
  }
}
