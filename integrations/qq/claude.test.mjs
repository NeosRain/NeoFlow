import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, utimesSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adapter, forward, deliver } from './claude.mjs';

const session = '01234567-1234-4444-8888-abcdef123456';
const waiting = {questionStamp:'1'.repeat(64),session_id:session,state:'awaiting_answer',updated_at:'2026-01-01T00:00:00Z',
  approval:{kind:'question',questions:[{question:'选哪个？',options:['深色','浅色']}]}
};
const pending = {id:'Q1',kind:'ask',status:'queued',answer:'浅色'};
test('换成同文同秒的新问题也不能转交', async()=>{
  // 场景：只有原端题号变化时，旧答复不得提交（issue #028）。
  const h=mock(), t=await forward(h,'测试',session);
  h.raw={...waiting,questionStamp:'2'.repeat(64)};
  await assert.rejects(deliver(h,t));
  assert.deepEqual(h.sent,[]);
  await assert.rejects(forward(mock({...waiting,questionStamp:undefined}),'测试',session));
});
test('复核后换题，提交时仍必须核对原生题号', async()=>{
  // 场景：最后一次读取和写入之间切换问题，提交端只能接受带原题约束的请求（issue #028）。
  const h=mock(), ticket=await forward(h,'测试',session);
  let currentStamp='2'.repeat(64);
  h.answer=async(session_id,text,expected)=>{
    if(expected!==currentStamp) throw Error('原题已失效');
    h.sent.push(text);
    return {session_id,answered:true};
  };
  await assert.rejects(deliver(h,ticket));
  assert.deepEqual(h.accepted,[]);
  currentStamp=waiting.questionStamp;
  assert.equal(await deliver(h,ticket),true);
  assert.deepEqual(h.sent,['浅色']);
});
function mock(initial = waiting) {
  return {
    raw:initial, sent:[], accepted:[],
    async status(){return this.raw},
    async answer(session_id,answer){this.sent.push(answer);return {session_id,answered:true}},
    async rpc(r){
      if(r.op==='ask' || r.op==='native_ask')return {id:'Q1'};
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

// 仅模拟进程边界。状态覆盖发送、确认与解绑三个可独立失败的步骤。
function account(t) {
  const dir = mkdtempSync(join(tmpdir(), 'native-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const h = mock();
  h.row = null;
  h.binding = null;
  h.rpc = async r => {
    const {alias, session, turn} = r;
    switch (r.op) {
      case 'native_ask':
        if (h.rejectAsk) throw Error('写入失败');
        h.binding = {alias, session, turn, provider:'claude', native_id:'Q1'};
        h.row = {...pending, alias, text:r.text};
        return {id:'Q1'};
      case 'bind':
        h.binding = {alias, session, turn, provider:'claude'};
        return {};
      case 'ask':
        if (h.rejectAsk) throw Error('写入失败');
        h.row = {...pending, alias, text:r.text};
        return {id:'Q1'};
      case 'overview':
        return {bindings:h.binding ? [h.binding] : [], messages:h.row ? [h.row] : []};
      case 'poll':
        return {message:h.row?.status === 'queued' ? h.row : null};
      case 'ack':
        if (h.rejectAck) throw Error('回执丢失');
        h.row.status = 'received';
        return {id:'Q1'};
      case 'native_hold':
        if (h.row.status !== 'queued' || h.binding.turn !== turn || r.id !== h.row.id) throw Error('错误目标');
        h.row.status = 'held';
        return {id:'Q1'};
      case 'unbind':
        if (h.rejectUnbind) throw Error('暂时不可用');
        h.binding = null;
        return {};
      default: throw Error('未知操作');
    }
  };
  const open = () => adapter(h, dir, () => {});
  return {h, dir, open};
}

test('接问写入中断不占用临时别名', async t => {
  // 场景：创建问题失败时不能只留下绑定（issue #024）。
  const {h, open} = account(t);
  h.rejectAsk = true;
  await assert.rejects(open().start('问答', session));
  assert.equal(h.binding, null);
  assert.equal(h.row, null);
});

test('查询短暂断开后自动恢复，失败查询不产生尝试标志', async t => {
  // 场景：发送前客户端暂时离线，恢复后仍能交付一次（issue #024）。
  const {h, dir, open} = account(t);
  const bridge = open();
  await bridge.start('问答', session);
  const status = h.status;
  h.status = async () => {throw Error('暂时离线')};
  await bridge.tick(() => true);
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(h.row.status, 'queued');
  h.status = status;
  await bridge.tick(() => true);
  assert.deepEqual(h.sent, ['浅色']);
  assert.equal(h.row.status, 'received');
  assert.equal(h.binding, null);
});

test('原题切换或长期无法核对时明确暂停交付', async t => {
  // 场景：原题已过期时立即暂停，临时错误多次仍不恢复时转待核对（issue #024）。
  for (const unavailable of [false,true]) {
    const {h, open} = account(t);
    const bridge = open();
    await bridge.start('问答', session);
    if (unavailable) h.status = async () => {throw Error('连接失败')};
    else h.raw = {...waiting, updated_at:'2026-01-01T00:01:00Z'};
    for (let i = 0; i < (unavailable ? 3 : 1); i++) await bridge.tick(() => true);
    assert.equal(h.row.status, 'held');
    assert.deepEqual(h.sent, []);
  }
});

test('原端结果不明时待核对，重启不能盲发', async t => {
  // 场景：原端已取得答案但回执不可用或本地确认中断，不能再发（issue #024）。
  for (const failure of ['network', 'receipt', 'ack']) {
    const {h, open} = account(t);
    const bridge = open();
    await bridge.start('问答', session);
    h.rejectAck = failure === 'ack';
    h.answer = async (session_id, text) => {
      h.sent.push(text);
      if (failure === 'network') throw Error('回执丢失');
      return {session_id, answered:failure !== 'receipt'};
    };
    await bridge.tick(() => true);
    assert.equal(h.row.status, 'held');
    await open().tick(() => true);
    assert.deepEqual(h.sent, ['浅色']);
  }
});

test('另一个进程看到进行中标志不能提前挂起，陈旧标志才待核对', async t => {
  // 场景：原有单题标志可能属于其他正在答题的桥，过期后才核对（issue #024）。
  const {h, dir, open} = account(t);
  const bridge = open();
  await bridge.start('问答', session);
  const flag = join(dir, 'attempt-' + h.binding.turn);
  writeFileSync(flag, 'Q1');
  await bridge.tick(() => true);
  assert.equal(h.row.status, 'queued');
  const old = new Date(Date.now() - 125000);
  utimesSync(flag, old, old);
  await open().tick(() => true);
  assert.equal(h.row.status, 'held');
  assert.deepEqual(h.sent, []);
});

test('两个桥同时处理同一题，先拿到标志的桥可完成确认', async t => {
  // 场景：两边同时查到同一个问题，其中一个独占发送，另一个不能误挂起（issue #024）。
  const {h, open} = account(t);
  const left = open(), right = open();
  await left.start('问答', session);
  let release;
  const wait = new Promise(resolve => {release = resolve});
  h.answer = async (session_id, text) => {
    h.sent.push(text);
    await wait;
    return {session_id, answered:true};
  };
  const a = left.tick(() => true), b = right.tick(() => true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.row.status, 'queued');
  release();
  await Promise.all([a,b]);
  assert.deepEqual(h.sent, ['浅色']);
  assert.equal(h.row.status, 'received');
});

test('确认后解绑失败时重启只补解绑', async t => {
  // 场景：原端已确认接收但解绑失败，用 native_id 精确恢复原题（issue #024）。
  const {h, open} = account(t);
  const bridge = open();
  await bridge.start('问答', session);
  h.rejectUnbind = true;
  await bridge.tick(() => true);
  assert.equal(h.row.status, 'received');
  assert.ok(h.binding);
  h.rejectUnbind = false;
  await open().tick(() => true);
  assert.equal(h.binding, null);
  assert.deepEqual(h.sent, ['浅色']);
});

test('同别名历史领取记录不得解除另一绑定', async t => {
  // 场景：旧问题仍在历史列表，新题编号不同，不清除当前绑定（issue #024）。
  const {h, open} = account(t);
  const bridge = open();
  await bridge.start('问答', session);
  h.row.status = 'received';
  h.binding.native_id = 'Q2';
  await bridge.tick(() => true);
  assert.equal(h.binding.native_id, 'Q2');
});

test('原端结果不明且本地挂起失败，下轮只补挂起', async t => {
  // 场景：已进入 answer 但未得到确认，挂起时本机暂时离线，应继续同步状态而不重答（issue #024）。
  const {h, open} = account(t);
  const bridge = open();
  await bridge.start('问答', session);
  const rpc = h.rpc;
  h.rpc = request => {
    if (request.op === 'native_hold') throw Error('本机暂时中断');
    return rpc(request);
  };
  h.answer = async (_, text) => {
    h.sent.push(text);
    throw Error('结果不明');
  };
  await bridge.tick(() => true);
  assert.equal(h.row.status, 'queued');
  h.rpc = rpc;
  await bridge.tick(() => true);
  assert.equal(h.row.status, 'held');
  assert.deepEqual(h.sent, ['浅色']);
});

test('登记成功但回执丢失时仍能在本轮服务恢复', async t => {
  // 场景：空闲服务刚收到启用请求，事务提交后网络异常，轮询仍需恢复（issue #024）。
  const {h, open} = account(t);
  const bridge = open();
  await bridge.tick(() => true);
  const rpc = h.rpc;
  h.rpc = async request => {
    const result = await rpc(request);
    if (request.op === 'native_ask') throw Error('登记回执丢失');
    return result;
  };
  await assert.rejects(bridge.start('问答', session));
  await bridge.tick(() => true);
  assert.equal(h.row.status, 'received');
  assert.deepEqual(h.sent, ['浅色']);
});
