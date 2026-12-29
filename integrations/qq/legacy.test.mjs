import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLegacy, replies, confirmed } from './legacy.mjs';

function workspace(t) {
  const root=mkdtempSync(join(tmpdir(),'旧通知-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}
test('旧通知中途失败保留原文，同时写入的新通知不受影响',async t=>{
  // 场景：一次发送中断时另一个调用者写入，新旧内容均可找回，旧通知不能静默重发（issue #027）。
  const dir=workspace(t), file=join(dir,'outbox.txt'), logs=[];
  const relay=createLegacy(dir,()=> 'owner',(...x)=>logs.push(x));
  writeFileSync(file,'初始消息');
  const received=[];
  await relay(async text=>{
    writeFileSync(file,'第二条');
    await relay(async value=>{received.push(value);return true});
    throw Error(text);
  });
  assert.deepEqual(received,[]);
  assert.equal(readFileSync(file,'utf8'),'第二条');
  await relay(async text=>{received.push(text);return true});
  await relay(async text=>{received.push(text);return true});
  assert.deepEqual(received,['第二条']);
  const files=readdirSync(dir);
  assert.equal(files.length,1);
  assert.equal(readFileSync(join(dir,files[0]),'utf8'),'初始消息');
  assert.doesNotMatch(JSON.stringify(logs),/初始消息|第二条/);
});
test('旧桥回复乱序完成时仍用各自原消息，通知不能借其他消息作答',async t=>{
  // 场景：两个消息并行，一条旧通知插队，原消息关联不随到达顺序改变（issue #027）。
  const dir=workspace(t);
  const relay=createLegacy(dir,()=> 'owner',()=>{});
  writeFileSync(join(dir,'outbox.txt'),'通知');
  let unblock;
  const barrier=new Promise(resolve=>{unblock=resolve});
  const slow=replies.run({msgId:'slow'},async()=>{await barrier;return replies.getStore().msgId});
  const fast=await replies.run({msgId:'fast'},async()=>{
    await relay(async ()=>{assert.equal(replies.getStore().msgId,null);return true});
    return replies.getStore().msgId;
  });
  unblock();
  assert.deepEqual([await slow,fast],['slow','fast']);
  assert.deepEqual(readdirSync(dir),[]);
});
test('主人无效时保留旧通知，缺回执时不得报成功',async t=>{
  // 场景：只有唯一已绑定的主人和平台回执能够确认兼容通知（issue #027）。
  const dir=workspace(t);
  const relay=createLegacy(dir,()=>null,()=>{});
  writeFileSync(join(dir,'outbox.txt'),'通知');
  await relay(async()=>true);
  assert.deepEqual(readdirSync(dir),['outbox.txt']);
  await assert.rejects(confirmed(async()=>({}), 'POST','/test',{}));
  await confirmed(async()=>({id:'confirmed'}),'POST','/test',{});
});
