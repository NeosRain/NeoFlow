import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adapter, forward, deliver } from './claude.mjs';

const session = '01234567-1234-4444-8888-abcdef123456';
const waiting = {session_id:session,state:'awaiting_answer',updated_at:'2026-01-01T00:00:00Z',
  approval:{kind:'question',questions:[{question:'选哪个？',options:['深色','浅色']}]}
};
const pending = {id:'Q1',kind:'ask',status:'queued',answer:'浅色'};
function mock(initial = waiting) {
  return {
    raw:initial, sent:[], accepted:[],
    async status(){return this.raw},
    async answer(session_id,answer){this.sent.push(answer);return {session_id,answered:true}},
    async rpc(r){
      if(r.op==='ask')return {id:'Q1'};
      if(r.op==='poll')return {message:pending};
      if(r.op==='ack')this.accepted.push(r.id);
      return {ok:true};
    }
  };
}
test('只接受当前完整会话的单个原生问题',async()=>{
  // 场景：工具审批、错误会话、普通输出不能作为提问发送。
  for(const bad of [{state:'awaiting_approval'},{session_id:'abc'},{approval:{kind:'plan'}},{state:'idle'}]){
    await assert.rejects(forward(mock({...waiting,...bad}),'桌面',session));
  }
});
test('领取前重核当前问题，变化时不答，成功后再确认',async()=>{
  // 场景：同一会话的问题换了轮次，即使题面相同也不能送出旧答案。
  const host=mock(), ticket=await forward(host,'桌面',session);
  host.raw={...waiting,updated_at:'2026-01-01T00:01:00Z'};
  await assert.rejects(deliver(host,ticket));assert.deepEqual(host.sent,[]);
  host.raw=waiting;
  assert.equal(await deliver(host,ticket),true);
  assert.deepEqual(host.sent,['浅色']);assert.deepEqual(host.accepted,['Q1']);
});
test('缺少接收回执不冒充成功',async()=>{
  // 场景：投递命令失败或回执不是原会话，不标记已领取。
  const host=mock(), ticket=await forward(host,'桌面',session);
  host.answer=async()=>({session_id:'wrong'});
  await assert.rejects(deliver(host,ticket));assert.deepEqual(host.accepted,[]);
});
test('重启后原生接问只发送一次，回执不明不自动重答',async t=>{
  // 场景：CC Desk 收到数据后进程失去确认，重新启动不能盲目发送。
  const dir=mkdtempSync(join(tmpdir(),'native-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const host=mock();
  const {route}=await forward(host,'单题',session);
  const rpc=host.rpc.bind(host);
  host.rpc=async r=>r.op==='overview'
    ? {bindings:[{provider:'claude',...route}],messages:[{...pending,alias:'单题'}]}
    : rpc(r);
  host.answer=async (_,text)=>{host.sent.push(text);throw Error('lost')};
  await adapter(host,dir,()=>{}).tick(()=>true);
  await adapter(host,dir,()=>{}).tick(()=>true);
  assert.deepEqual(host.sent,['浅色']);
  assert.deepEqual(host.accepted,[]);
});
