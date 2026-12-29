import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { questionStamp, constrain } from './ccdt-guard.mjs';

const session='01234567-1234-4444-8888-abcdef123456';
const original={kind:'question',questions:[{question:'选哪项？'}],approvalId:'first',runId:'A'};
test('原题约束涵盖会话、轮次、题号和内容，禁止审批或题号缺失',()=>{
  // 场景：同文换题和同号改选项都需要重新征询（issue #028）。
  const stamp=questionStamp(session,original);
  assert.match(stamp,/^[a-f0-9]{64}$/);
  assert.notEqual(stamp,questionStamp('another',original));
  for(const changed of [{approvalId:'second'},{runId:'B'},{questions:[{question:'选哪项？',options:['新选项']}]}]) {
    assert.notEqual(stamp,questionStamp(session,{...original,...changed}));
  }
  for(const bad of [{kind:'plan'},{approvalId:''},{runId:undefined},{questions:[]}]){
    assert.equal(questionStamp(session,{...original,...bad}),null);
  }
});
test('提交绑定到最后一次由客户端选中的原题，原题变化直接终止', async t=>{
  // 场景：隔离的客户端样例在交给原生发送函数前换题，必须保留原有检查且拒绝发送（issue #028）。
  const sample=[
    'export function read(current,stop,followed){return {...stop?.approval ? { approval: followed.result(stop).approval } : {},}}',
    'export async function answer(session,approval,context,reply){',
    'if (approval.kind!=="question") throw Error("仅问题");',
    'const values={},service={},answers=["答复"];',
    'return reply(context, values, service, session, approval, {',
    'allowed: true, answers: Object.fromEntries(approval.questions.map(q=>[q.question,answers[0]]))});}',
  ].join('\n');
  assert.throws(()=>constrain(sample+sample));
  assert.throws(()=>constrain(sample.replace('Object.fromEntries','another')));
  const fixture=await import('data:text/javascript,'+encodeURIComponent(constrain(sample)));
  t.after(()=>{delete globalThis.neoGuard});
  const expected=questionStamp(session,original);
  globalThis.neoGuard={stamp:questionStamp,matches:(s,q)=>questionStamp(s,q)===expected};
  const shown=fixture.read({id:session},{approval:original},{result:()=>({approval:{}})});
  assert.equal(shown.questionStamp,expected);
  const send=q=>fixture.answer({id:session},q,{release:async()=>{}},(_c,_v,_s,_id,_a,body)=>body.answers);
  await assert.rejects(send({...original,approvalId:'second'}),/问题已变化/);
  await assert.rejects(send({...original,kind:'plan'}),/仅问题/);
  assert.deepEqual(await send(original),{'选哪项？':'答复'});
});
test('不认识的客户端不能执行提交，异常不暴露用户输入', t=>{
  // 场景：升级后的客户端未经核对，既不执行入口也不退回按会话作答（issue #028）。
  const dir=mkdtempSync(join(tmpdir(),'接问测试-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'ccdt.mjs');
  writeFileSync(path,"import {writeFileSync} from 'node:fs';writeFileSync('ran','!');");
  const input=JSON.stringify({action:'answer',session,text:'仅保存在本机的回答',expected:questionStamp(session,original)});
  const r=spawnSync(process.execPath,[fileURLToPath(new URL('./ccdt-guard.mjs',import.meta.url)),path],
    {input,cwd:dir,windowsHide:true,timeout:10000,encoding:'utf8'});
  assert.equal(r.status,1);
  assert.equal(existsSync(join(dir,'ran')),false);
  assert.doesNotMatch(r.stdout+r.stderr,/仅保存在本机的回答/);
});
