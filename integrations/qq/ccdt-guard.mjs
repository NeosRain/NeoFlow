// 仅在专用子进程中附加题号校验。原客户端的权限、问答类型、答案数量、发送和回执检查全部保留。
// 此构建的公开 status 省略了题号，answer 则会重新读取当前题。未知版本必须停在原端核对。
import { registerHooks } from 'node:module';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const supported = '210ecaf17320f5c9575de53d7cbdbe1fe1faed1d9e85d7716a86ae5d8a5eb182';
const sha = value => createHash('sha256').update(value).digest('hex');

export function questionStamp(session, a) {
  if (a?.kind !== 'question' || a.questions?.length !== 1 ||
      ![session,a.runId,a.approvalId].every(x=>typeof x === 'string' && x.trim())) return null;
  return sha(JSON.stringify([session,a.runId,a.approvalId,a.questions]));
}

// 只增加拒绝条件，不生成或修改原生请求。任何参数都不拼入源码。
export function constrain(source) {
  function before(anchor, added) {
    if (source.split(anchor).length !== 2) throw Error('CC Desk 构建不匹配');
    source=source.replace(anchor,()=>added+'\n'+anchor);
  }
  before('...stop?.approval ? { approval: followed.result(stop).approval } : {},',
    'questionStamp: globalThis.neoGuard.stamp(current.id,stop?.approval),');
  const submit = /return reply\(context, values, service, session, approval, \{\s+allowed: true,\s+answers: Object\.fromEntries/g;
  const matches=source.match(submit);
  if (matches?.length !== 1) throw Error('无法验证原题');
  before(matches[0], [
    'if (!globalThis.neoGuard.matches(session.id,approval)) {',
    '  await context.release(service);',
    '  throw Error("问题已变化，请在原端核对");',
    '}',
  ].join('\n'));
  return source;
}

async function run() {
  const entry=realpathSync(process.argv[2]);
  const target=pathToFileURL(entry).href;
  const {session,expected,text,action}=JSON.parse(readFileSync(0,'utf8'));
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(session)) throw Error();
  const submit=action==='answer';
  if (submit ? (!/^[a-f0-9]{64}$/.test(expected) || typeof text!=='string' ||
      !text.trim() || /^[-/]/.test(text.trim()) || text.includes('\0')) : action!=='status') throw Error();
  globalThis.neoGuard=Object.freeze({
    stamp:questionStamp,
    matches:(id,a)=>submit && session===id && questionStamp(id,a)===expected,
  });
  // 只在精确版本、入口和两个锚点均匹配后设置实参。未加载校验时绝不执行 answer。
  process.argv=[process.execPath,entry,'--help'];
  registerHooks({load(url,context,next){
    const result=next(url,context);
    if(url!==target) return result;
    const bytes=Buffer.from(result.source);
    if(result.format!=='module' || sha(bytes)!==supported) throw Error('未验证的 CC Desk 版本');
    const source=constrain(bytes.toString('utf8'));
    process.argv=[process.execPath,entry,...(submit
      ? ['answer',session,text,'--bg','--output-format','json']
      : ['status',session,'--json'])];
    return {...result,source};
  }});
  await import(target);
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  try { await run(); }
  catch { process.stderr.write('无法验证 CC Desk 入口或题号，已停止。\n'); process.exitCode=1; }
}
