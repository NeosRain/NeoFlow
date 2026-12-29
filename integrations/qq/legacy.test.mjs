import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createLegacy, replies, confirmed } from './legacy.mjs';
import { link, rpcFor } from './link.mjs';

const exe = process.env.NEOFLOW_TEST_BIN;
const owner = () => 'owner';
const ready = dir => readdirSync(dir).filter(name => name.endsWith('.ready'));
const legacy = 'outbox-90e50667-fec6-40d3-8540-8d5040f95eed.pending';

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), '旧通知-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  return root;
}

test('旧通知中途失败保留原文，新进程使用相同编号重新入队', async t => {
  // 场景：本地入队回执丢失时又写入了新通知，恢复后两条内容均可找回，历史待核对通知不重发（issue #027）。
  const dir = workspace(t), file = join(dir,'outbox.txt'), logs = [];
  const log = (...x) => logs.push(x);
  writeFileSync(file, '初始消息');
  writeFileSync(join(dir, legacy), '不确定的平台消息');
  let first;
  const drain = createLegacy(dir, owner, log, async request => {
    first = request;
    writeFileSync(file, '第二条');
    await drain();
    throw Error(request.text);
  });
  await drain();
  assert.equal(readFileSync(file, 'utf8'), '第二条');
  assert.match(first.key, /^[\da-f-]{36}$/);
  assert.deepEqual(first, {op:'script_notify', source:'旧桥', key:first.key, text:'初始消息'});
  assert.deepEqual(ready(dir), ['outbox-' + first.key + '-' + createHash('sha256').update('初始消息').digest('hex') + '.ready']);
  assert.equal(readFileSync(join(dir, ready(dir)[0]), 'utf8'), '初始消息');
  const stored = new Map();
  const retry = createLegacy(dir, owner, log, async r => {
    stored.set(r.key, r.text);
    return {id:'N' + stored.size};
  });
  await retry();
  assert.equal(stored.get(first.key), '初始消息');
  assert.deepEqual([...stored.values()].sort(), ['初始消息', '第二条']);
  assert.deepEqual(readdirSync(dir), [legacy]);
  assert.doesNotMatch(JSON.stringify(logs), /初始消息|第二条|不确定的平台消息/);
});

test('旧桥回复乱序完成时仍用各自原消息，通知不能借其他消息作答', async t => {
  // 场景：两个消息并行，一条旧通知插队，原消息关联不随到达顺序改变（issue #027）。
  const dir = workspace(t);
  const relay = createLegacy(dir,owner,()=>{},async () => {
    assert.equal(replies.getStore().msgId,null);
    return {id:'N1'};
  });
  writeFileSync(join(dir,'outbox.txt'),'通知');
  let unblock;
  const barrier = new Promise(resolve => {unblock=resolve});
  const slow = replies.run({msgId:'slow'},async () => {await barrier;return replies.getStore().msgId});
  const fast = await replies.run({msgId:'fast'},async () => {
    await relay();
    return replies.getStore().msgId;
  });
  unblock();
  assert.deepEqual([await slow,fast], ['slow','fast']);
  assert.deepEqual(readdirSync(dir), []);
});

test('主人无效时保留旧通知，缺回执时不得报成功', async t => {
  // 场景：仅允许唯一已绑定的主人处理通知，只有消息中心返回正式通知编号才能删除（issue #027）。
  const dir = workspace(t);
  writeFileSync(join(dir,'outbox.txt'),'通知');
  await createLegacy(dir,()=>null,()=>{},async () => ({id:'N1'}))();
  assert.deepEqual(readdirSync(dir), ['outbox.txt']);
  for (const id of [null, 'Q1', 'N0', 'N1abc', 8, true]) {
    await createLegacy(dir,owner,()=>{},async () => ({id}))();
    assert.equal(readFileSync(join(dir, ready(dir)[0]), 'utf8'), '通知');
  }
  await createLegacy(dir,owner,()=>{},async () => ({id:'N1'}))();
  assert.deepEqual(readdirSync(dir), []);
  await assert.rejects(confirmed(async()=>({}), 'POST','/test',{}));
  await confirmed(async()=>({id:'confirmed'}),'POST','/test',{});
});

test('图片、超长文本、空文件和非法编码保留原始字节待核对', async t => {
  // 场景：旧桥可能自动提取附件，文本通知不得将图片路径泄露给手机。
  const dir = workspace(t), logs = [], sent = [];
  const drain = createLegacy(dir,owner,(...x) => logs.push(x),async r => {
    sent.push(r.text);
    return {id:'N1'};
  });
  const cases = [
    '私有图注 /demo/private.jpeg', '![私有图注](demo)', '私有'.repeat(1001),
    '私有\u0000内容', ' ', Buffer.from([0xf0, 0x80, 0x80]),
  ];
  for (const data of cases) {
    writeFileSync(join(dir,'outbox.txt'),data);
    await drain();
  }
  const files = readdirSync(dir);
  assert.ok(files.every(name => name.endsWith('.review')));
  assert.deepEqual(files.map(name => readFileSync(join(dir,name)).toString('hex')).sort(),
    cases.map(value => Buffer.from(value).toString('hex')).sort());
  writeFileSync(join(dir, 'outbox.txt'), '\ufeff有效的通知');
  await drain();
  assert.deepEqual(sent, ['有效的通知']);
  assert.doesNotMatch(JSON.stringify(logs), /私有|private|有效的通知/);
});

test('等待回执时被改写的文件不删除', async t => {
  // 场景：旧写入者还持有打开的文件，内容变更后不得用先前回执删除新字节。
  const dir = workspace(t);
  writeFileSync(join(dir,'outbox.txt'),'初稿');
  await createLegacy(dir,owner,()=>{},async () => {
    writeFileSync(join(dir,ready(dir)[0]), '新稿');
    return {id:'N1'};
  })();
  const names = readdirSync(dir);
  assert.equal(readFileSync(join(dir, names[0]), 'utf8'), '新稿');
});

test('入队回执丢失后再改写旧文件，重启只能保留待核对', async t => {
  // 场景：最初提交可能已经生效，绝不能再以原编号投递新稿（issue #029）。
  const dir = workspace(t);
  writeFileSync(join(dir,'outbox.txt'),'初稿');
  await createLegacy(dir,owner,()=>{},async()=>{throw Error('回执丢失')})();
  writeFileSync(join(dir,ready(dir)[0]),'新稿');
  const sent=[];
  await createLegacy(dir,owner,()=>{},async r=>{sent.push(r.text);return {id:'N1'}})();
  assert.deepEqual(sent,[]);
  const names=readdirSync(dir);
  assert.equal(names.length,1);
  assert.match(names[0],/\.review$/);
  assert.equal(readFileSync(join(dir,names[0]),'utf8'),'新稿');
});

test('真实隔离消息核心入队后丢失回执，重启只领取一条脚本通知', {skip:!exe}, async t => {
  // 场景：复制待测命令行到隔离根目录，实际执行 script_notify、overview 和 claim。没有 QQ 连接。
  const dir = workspace(t), bin = join(dir, 'neoflow.exe');
  copyFileSync(resolve(exe), bin);
  const rpc = rpcFor(bin);
  writeFileSync(join(dir, 'outbox.txt'), '进度完成');
  writeFileSync(join(dir, legacy), '历史待核对');
  await createLegacy(dir,owner,()=>{},async r => {
    await rpc(r);
    throw Error('模拟丢失回执');
  })();
  assert.equal(ready(dir).length, 1);
  mkdirSync(join(dir, 'neoflow'));
  writeFileSync(join(dir, 'bridge.config.json'), JSON.stringify({ownerIds:['owner']}));
  writeFileSync(join(dir, 'neoflow', 'link.json'), JSON.stringify({
    enabled:true, exe:bin, ownerDigest:createHash('sha256').update('owner').digest('hex'),
  }));
  const make = () => link({dir, log:()=>{}, api:async () => {throw Error('禁止外发')}});
  await Promise.all([make().drainLegacy(), make().drainLegacy()]);
  assert.deepEqual(ready(dir), []);
  assert.equal(readFileSync(join(dir, legacy), 'utf8'), '历史待核对');
  const snapshot = await rpc({op:'overview'});
  assert.deepEqual(snapshot.bindings, []);
  assert.deepEqual(snapshot.messages.map(m => [m.id,m.kind,m.alias,m.text]),
    [['N1','notify','脚本/旧桥','进度完成']]);
  const first = await rpc({op:'claim'});
  assert.equal(first.message.id,'N1');
  assert.equal(first.attempt,1);
  assert.deepEqual(await rpc({op:'claim'}), {message:null});
});
