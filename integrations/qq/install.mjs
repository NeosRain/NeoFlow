// 只给用户指定的已有桥加挂钩。识别不了的版本、已更换的主人和目录链接一律停下。
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const get = path => readFileSync(path,'utf8');
const json = p => JSON.parse(get(p).replace(/^\uFEFF/,''));
function safe(path, folder = false) {
  if (!existsSync(path)) return;
  const file = lstatSync(path);
  if (file.isSymbolicLink() || (folder ? !file.isDirectory() : !file.isFile())) throw Error('拒绝不安全的接入路径');
}
function put(path, data) {
  safe(path);
  const tmp = path + '.' + randomUUID() + '.tmp';
  writeFileSync(tmp,data,{flag:'wx',mode:0o600});
  renameSync(tmp,path);
}
function inject(source) {
  const marker = '// NeoFlow QQ v1';
  if (source.includes(marker)) throw Error('此版本已接线，请核对备份');
  function once(anchor, text) {
    if (source.split(anchor).length !== 2) throw Error('原桥版本不匹配，未安装');
    source = source.replace(anchor, () => text);
  }
  const token = "let token = '', tokenExp = 0, busy = false;";
  const inbound = "  replyTo = { openid, msgId: d.id, seq: 0, at: Date.now() };";
  const ready = "if (p.t === 'C2C_MESSAGE_CREATE')";
  const closed = 'ws.onclose = e => { clearInterval(hb);';
  if (!source.includes('if (!owners.includes(String(openid)') ||
      source.indexOf('if (!owners.includes(String(openid)') > source.indexOf(inbound)) {
    throw Error('未找到主人白名单');
  }
  once(token, [token, marker,
    "import { link as neoConnect } from './neoflow/link.mjs';",
    "const neoLink = neoConnect({ dir: DIR, api, log, legacyProject: name => Object.hasOwn(projectsOf(), name) });",
  ].join('\n'));
  once(inbound, '  if (neoLink && await neoLink.handle(d)) return;\n' + inbound);
  once(ready, "if (p.t === 'READY' || p.t === 'RESUMED') neoLink?.online();\n        " + ready);
  once(closed, closed + ' neoLink?.offline();');
  // 数据出站与换令牌均须在租约内结束。只对已知原桥加超时。
  for (const anchor of ["fetch(API + p, { method,", "fetch('https://bots.qq.com/app/getAppAccessToken', { method: 'POST',"]) {
    if (source.includes(anchor)) once(anchor, anchor + ' signal: AbortSignal.timeout(30000),');
  }
  return source;
}

export function install(path, executable, dry = false) {
  const dir = realpathSync(path), exe = realpathSync(executable);
  const original = join(dir, 'bridge.mjs'), sub = join(dir,'neoflow'), cfg = join(sub,'link.json');
  const saved = join(sub,'bridge.original');
  safe(original); safe(sub,true); safe(cfg); safe(saved);
  const owners = json(join(dir, 'bridge.config.json')).ownerIds;
  if (!Array.isArray(owners) || owners.length !== 1 || typeof owners[0] !== 'string' ||
      !owners[0].replace(/^qq:/,'').trim()) throw Error('请先在原桥绑定唯一主人');
  const ownerDigest = createHash('sha256').update(owners[0].replace(/^qq:/,'')).digest('hex');
  const config = existsSync(cfg) ? json(cfg) : {ownerDigest,exe,enabled:true};
  if (config.ownerDigest !== ownerDigest || config.exe !== exe) throw Error('原主人或程序路径发生变化，请先检查待发送内容');
  const current = get(original);
  const before = existsSync(saved) ? get(saved) : current;
  const after = inject(before);
  if (current !== before && current !== after) throw Error('原桥已被修改，保留用户改动');
  const check = spawnSync(process.execPath,['--input-type=module','--check'],{input:after,windowsHide:true});
  if (check.status !== 0) throw Error('接线语法检查失败');
  if (dry) return;
  mkdirSync(sub,{recursive:true});
  if (!existsSync(saved)) writeFileSync(saved,before,{flag:'wx',mode:0o600});
  for (const script of ['bridge.mjs','link.mjs','claude.mjs']) put(join(sub,script),get(join(here,script)));
  if (!existsSync(cfg)) writeFileSync(cfg,JSON.stringify(config,null,2),{flag:'wx',mode:0o600});
  if (current !== after) put(original,after);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, exe, mode] = process.argv.slice(2);
  if (!dir || !exe || (mode && mode !== '--check')) throw Error('用法 node install.mjs <已有桥目录> <neoflow.exe> [--check]');
  install(dir,exe,mode === '--check');
  console.log(mode ? '原桥适配检查通过' : '已接入。重启原桥后生效。');
}
