import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { install } from './install.mjs';
import { link, rpcFor } from './link.mjs';

const exe = process.env.NEOFLOW_TEST_BIN;
const fixture = `const log = () => {};
let token = '', tokenExp = 0, busy = false;
async function onC2C(d) {
  if (!owners.includes(String(openid).replace(/^qq:/, ''))) return log('忽略非白名单消息');
  replyTo = { openid, msgId: d.id, seq: 0, at: Date.now() };
}
function connect() {
  if (p.t === 'C2C_MESSAGE_CREATE') onC2C(p.d).catch(e => log('处理出错', e.message));
  ws.onclose = e => { clearInterval(hb); };
}
`;
function temp(t){
  const root=mkdtempSync(join(tmpdir(),'消息中心-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}
test('原桥接线保留完整备份，重复安装不改变桥内容，拒绝未知版本', t=>{
  // 场景：更新后的原桥不再有必需的锚点，不做部分修改。
  const dir=temp(t), path=join(dir,'bridge.mjs');
  writeFileSync(path,'unknown');
  writeFileSync(join(dir,'bridge.config.json'),JSON.stringify({ownerIds:['qq:owner']}));
  assert.throws(()=>install(dir,process.execPath));
  assert.equal(readFileSync(path,'utf8'),'unknown');
  writeFileSync(path,fixture);
  install(dir,process.execPath);
  const first=readFileSync(path,'utf8');
  assert.equal(readFileSync(join(dir,'neoflow','bridge.original'),'utf8'),fixture);
  assert.ok(first.indexOf('await neoLink.handle(d)') < first.indexOf('replyTo ='));
  assert.ok(first.includes('await neoLink.handle(d)'));
  install(dir,process.execPath);
  assert.equal(readFileSync(path,'utf8'),first);
  writeFileSync(join(dir,'bridge.config.json'),JSON.stringify({ownerIds:['qq:different']}));
  assert.throws(()=>install(dir,process.execPath));
});
test('真实 NeoFlow 进程与 QQ 边界交叉收发且无旧桥串线',{skip:!exe},async t=>{
  // 场景：并发提问、倒序引用、直发、重启去重，由原桥 API 边界提供合成回执。
  const dir=temp(t), bin=join(dir,'neoflow.exe');
  copyFileSync(resolve(exe),bin);
  const rpc=rpcFor(bin);
  const a={alias:'输入法',session:'session-code',turn:'notebook'};
  const b={alias:'桌面',session:'session-cc',turn:'version1'};
  await Promise.all([rpc({op:'bind',...a,provider:'codex'}),rpc({op:'bind',...b,provider:'claude'})]);
  writeFileSync(join(dir,'bridge.mjs'),fixture);
  writeFileSync(join(dir,'bridge.config.json'),JSON.stringify({ownerIds:['owner']}));
  install(dir,bin);
  const posted=[];
  const make=()=>link({dir,api:async (method,path,body)=>{
    assert.equal(path,'/v2/users/owner/messages');
    posted.push(body);
    return {id:'test',ext_info:{ref_idx:'ref'+posted.length}};
  },log:()=>{}});
  const hub=make();
  const qa=await rpc({op:'ask',...a,key:'1',text:'语音？'});
  const qb=await rpc({op:'ask',...b,key:'1',text:'汇总？'});
  await hub.pump();await hub.pump();
  assert.equal(posted.length,2);
  assert.ok(posted[0].content.includes('输入法'));
  const event=(id,content,ext=[])=>({id,content,author:{user_openid:'owner'},message_scene:{ext}});
  await hub.handle(event('x','只要汇总',['ref_msg_idx=ref2']));
  await hub.handle(event('y',qa.id+' 离线优先'));
  const m=event('z','@输入法 加手柄');
  await hub.handle(m);await make().handle(m);
  assert.equal((await rpc({op:'poll',...b})).message.answer,'只要汇总');
  assert.equal((await rpc({op:'poll',...a})).message.answer,'离线优先');
  await rpc({op:'ack',...a,id:qa.id});
  const next=(await rpc({op:'poll',...a})).message;
  assert.equal(next.text,'加手柄');
  await rpc({op:'ack',...a,id:next.id});
  assert.equal((await rpc({op:'poll',...a})).message,null);
  const overview=await rpc({op:'overview'});
  assert.equal(overview.online,true);
  assert.equal(overview.messages.length,3);
  assert.equal(overview.messages.find(x=>x.id===qb.id).delivery,'sent');
});