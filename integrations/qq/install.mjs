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

// 仅修改有完整旧版发送逻辑的宿主。允许由上一版安装器原样生成的 v1 升级。
function isolateLegacy(source) {
  if (!source.includes('async function send(text)') && !source.includes('outbox.txt')) return source;
  const once=(a,b)=>{
    if (source.split(a).length!==2) throw Error('无法匹配原桥兼容逻辑，未安装');
    source=source.replace(a,()=>b);
  };
  once('// NeoFlow QQ v1', "// NeoFlow QQ v2\nimport { replies as neoReplies, confirmed as neoConfirmed } from './neoflow/legacy.mjs';");
  once('async function onC2C(d) {', [
    'async function onC2C(d) {',
    '  if (!neoLink) return neoHandle(d);',
    '  const target = {openid:d.author?.user_openid ?? d.author?.id, msgId:d.id, seq:0};',
    '  return neoReplies.run(target, () => neoHandle(d));',
    '}',
    'async function neoHandle(d) {',
  ].join('\n'));
  once("  const ob = path.join(DIR, 'outbox.txt');",
    "  if (neoLink) return neoLink.drainLegacy(send);\n  const ob = path.join(DIR, 'outbox.txt');");
  once('  const t = replyTo;', '');
  once('  if (!replyTo) return log(',[
    '  const t = neoReplies.getStore() ?? replyTo;',
    '  let complete = true;',
    '  const deliver = async (method, path, body) => {',
    '    if (!neoLink) return api(method, path, body);',
    '    if (!t || neoLink.owner() !== t.openid) throw Error("原桥主人已变更");',
    '    return path.endsWith("/messages") ? neoConfirmed(api, method, path, body) : api(method, path, body);',
    '  };',
    '  if (!t) return log(',
  ].join('\n'));
  once('  const max = 5 - imgs.length,', '  const max = (neoLink ? 4 : 5) - imgs.length,');
  once('    if (parts.length === max && s.length) parts',
    '    if (parts.length === max && s.length) complete = false;\n    if (parts.length === max && s.length) parts');
  const apiCall = "await api('POST', '/v2/users/' + t.openid";
  if (source.split(apiCall).length !== 4) throw Error('原桥发送入口已变化，未安装');
  source=source.replaceAll(apiCall, "await deliver('POST', '/v2/users/' + t.openid");
  once("    catch (e) { log('回复失败', e.message); break; }",
    "    catch (e) { complete = false; log('回复失败'); break; }");
  once("    } catch (e) { log('发图失败', p, e.message); }",
    "    } catch (e) { complete = false; log('发图失败'); }");
  const end = source.match(/\r?\n  }\r?\n}\r?\n\/\/ 主动通知：/g);
  if (end?.length!==1) throw Error('原桥通知段变化，未安装');
  once(end[0], '\n  }\n  return complete;\n}\n// 主动通知：');
  const tell="await ccdt(['tell', s, text]); return send('↪ 已追加到正在进行的这一轮');";
  if(source.includes(tell)) once(tell, "const result = await ccdt(['tell', s, text]); return send(result.code === 0 ? '↪ 已追加到正在进行的这一轮' : '追加未确认，请在原会话核对');");
  return source;
}

// 旧备份一律保留。历史 .pending 不能判定是否已送达，由人工核对。
function migrateLegacy(source) {
  if (!source.includes('// NeoFlow QQ v2')) return source;
  const once=(from,to)=>{
    if(source.split(from).length!==2) throw Error('旧版通知段不匹配，未安装');
    source=source.replace(from,()=>to);
  };
  const timer=source.match(/\/\/ 主动通知：[^\n]*\nsetInterval\(async \(\) => \{\r?\n  if \(neoLink\) return neoLink\.drainLegacy\(send\);[\s\S]*?\r?\n\}, 15000\);/g);
  if (timer?.length!==1 || !timer[0].includes("path.join(DIR, 'outbox.txt')")) throw Error('缺少已知通知入口');
  once(timer[0], [
    '// 兼容入站仅向本机消息中心交件。停用时文件留在原处。',
    'if (neoLink) setInterval(() => neoLink.drainLegacy(), 15000);',
  ].join('\n'));
  once('// NeoFlow QQ v2','// NeoFlow QQ v3');
  const hint='请用「/接问 专用别名 完整会话ID」登记原题，再按 Q 编号回答。';
  once("  if (/^答\\s+/.test(text) && s) return run(['answer', s, ...text.replace(/^答\\s+/, '').split(/\\s+/)]);",
    "  if (/^答(?:\\s|$)/.test(text)) return send(neoLink ? '"+hint+"' : '请在原会话作答。');");
  once("  if (j.state === 'awaiting_approval') {",
    "  if (j.state === 'awaiting_approval' && j.approval?.kind === 'question') return send(neoLink ? '"+hint+"' : '请在原会话作答。');\n  if (j.state === 'awaiting_approval') {");
  once("${a.kind === 'question' ? '，或「答 选项」' : ''}",'');
  once('有提问，请回复「答 你的答案」',"有提问。${neoLink ? '"+hint+"' : '请在原会话作答。'}");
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
  const v1 = inject(before);
  const v2 = isolateLegacy(v1);
  const after = migrateLegacy(v2);
  if (current !== before && current !== v1 && current !== v2 && current !== after) throw Error('原桥已被修改，保留用户改动');
  const check = spawnSync(process.execPath,['--input-type=module','--check'],{input:after,windowsHide:true});
  if (check.status !== 0) throw Error('接线语法检查失败');
  const scripts = ['bridge.mjs','link.mjs','sessions.mjs','providers.mjs','claude.mjs','ccdt-guard.mjs','legacy.mjs','notify.ps1'];
  const updates = scripts.map(name=>{
    const to = join(sub,name);
    safe(to);
    return [to,get(join(here,name))];
  });
  if (dry) return;
  mkdirSync(sub,{recursive:true});
  if (!existsSync(saved)) writeFileSync(saved,before,{flag:'wx',mode:0o600});
  for (const [to,content] of updates) put(to,content);
  if (!existsSync(cfg)) writeFileSync(cfg,JSON.stringify(config,null,2),{flag:'wx',mode:0o600});
  if (current !== after) put(original,after);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, exe, mode] = process.argv.slice(2);
  if (!dir || !exe || (mode && mode !== '--check')) throw Error('用法 node install.mjs <已有桥目录> <neoflow.exe> [--check]');
  install(dir,exe,mode === '--check');
  console.log(mode ? '原桥适配检查通过' : '已接入。重启原桥后生效。');
}
