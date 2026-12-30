import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createBridge } from './bridge.mjs';

const ownerDigest = createHash('sha256').update('owner').digest('hex');
const event = (content, id = 'e1', extra = {}) => ({
  id, content, author: { user_openid: 'owner' }, ...extra,
});

function fixture(options = {}) {
  const messages = [
    { id: 'Q8', alias: '桌面', kind: 'ask', text: '通知方式？', status: 'pending' },
    { id: 'Q7', alias: '输入法', kind: 'ask', text: '先做哪个？', status: 'pending' },
    { id: 'Q6', alias: '旧', kind: 'ask', text: '旧问题', status: 'stale' },
  ];
  const bindings = [
    { alias: '输入法', provider: 'codex', session: 'private-a', turn: 'first' },
    { alias: '桌面', provider: 'claude', session: 'private-b', turn: 'second' },
  ];
  const outputs = [], inbox = [], logs = [], receipts = [], outgoing = [];
  const optionsForBridge = {
    ownerDigest,
    owners: () => ['qq:owner'],
    legacyProject: alias => ['书签', '桌面'].includes(alias),
    log: (...args) => logs.push(args),
    api: async (method, path, body) => {
      outputs.push({ method, path, ...body });
      return { id: 'sent7', ext_info: { ref_idx: 'REFIDX_abc==' } };
    },
    rpc: async request => {
      switch (request.op) {
        case 'overview': return { bindings, messages };
        case 'claim': return { message: outgoing.shift() ?? null };
        case 'settle': receipts.push(request); return {};
        case 'resolve': {
          const match = receipts.find(r => r.ref === request.ref);
          if (!match) throw Error('unknown reference');
          return { id: match.id };
        }
        case 'answer': case 'direct':
          inbox.push(request);
          return { id: request.id ?? 'M9' };
        default: throw Error('unexpected operation');
      }
    },
    ...options,
  };
  return {
    messages, bindings, outputs, inbox, logs, receipts, outgoing,
    ...createBridge(optionsForBridge), restart: () => createBridge(optionsForBridge),
  };
}

test('引用和编号分别进入原问题且不包含引用的旧正文', async () => {
  // 场景：两个问题先后发出，主人先用编号回答后一个，再引用前一个，去向准确。
  const f = fixture();
  f.outgoing.push(f.messages[1]);
  await f.pump();
  assert.deepEqual(f.receipts, [{ op: 'settle', id: 'Q7', delivery: 'sent', ref: 'REFIDX_abc==' }]);
  assert.match(f.outputs[0].content, /Q7.*输入法.*先做哪个/s);
  assert.equal(f.outputs[0].msg_id, undefined);
  assert.equal(f.outputs[0].path, '/v2/users/owner/messages');
  assert.equal(f.outputs[0].method, 'POST');
  await f.handle(event('q8 只汇总', 'e8'));
  await f.handle(event('先离线', 'e7', {
    message_type: 103, msg_elements: [{ content: 'Q8 旧内容' }],
    message_scene: { ext: ['auth_token=never-log', 'ref_msg_idx=REFIDX_abc==', 'msg_idx=own=='] },
  }));
  assert.deepEqual(f.inbox.map(({ id, text }) => [id, text]), [['Q8', '只汇总'], ['Q7', '先离线']]);
  assert.deepEqual(f.outputs.slice(1).map(m => [m.msg_id, m.msg_seq, m.msg_type]),
    [['e8', 1, 0], ['e7', 1, 0]]);
  assert.doesNotMatch(JSON.stringify([f.logs, f.inbox, f.receipts]), /never-log|旧内容/);
});

test('引用不完整、未知或冲突时拒绝转交', async () => {
  // 场景：引用编号、指向和明确命令冲突，原桥也不得接手。
  const f = fixture();
  f.outgoing.push(f.messages[1]);
  await f.pump();
  for (const [content, ext] of [
    ['Q8 同意', ['ref_msg_idx=REFIDX_abc==']],
    ['同意', ['ref_msg_idx=unknown']],
    ['@桌面 同意', ['ref_msg_idx=REFIDX_abc==']],
    ['项目', []],
    ['可以', ['ref_msg_idx=REFIDX_abc==', 'ref_msg_idx=other']],
  ]) {
    assert.equal(await f.handle(event(content, content, { message_type: 103, message_scene: { ext } })), true);
  }
  assert.deepEqual(f.inbox, []);
});

test('别名精确匹配，直发绑定原轮次，重放键跨进程稳定', async () => {
  // 场景：平台更换消息 ID 但保留了 msg_idx，提交唯一去重键，重启后仍能被核心识别。
  const f = fixture();
  const extra = { message_scene: { ext: ['msg_idx=original=='] } };
  await Promise.all(['e0', 'e1'].map(id => f.handle(event('@桌面 单独\n留言', id, extra))));
  const key = f.inbox[0].event;
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.deepEqual(f.inbox, [
    { op: 'direct', event: key, text: '单独\n留言', alias: '桌面', session: 'private-b', turn: 'second' },
  ]);
  assert.match(f.outputs[0].content, /M9.*待领取/);
  await f.restart().handle(event('@桌面 单独\n留言', 'e2', extra));
  assert.equal(f.inbox[1].event, key);
});

test('主人只能查到短名和待答内容', async () => {
  // 场景：查看会话与待答，不含底层标识、旧问答和已领取内容。
  const f = fixture();
  await f.handle(event('/会话'));
  await f.handle(event('/待答', 'e2'));
  assert.match(f.outputs[0].content, /@输入法.*Codex.*@桌面.*Claude/s);
  assert.match(f.outputs[1].content, /Q8.*通知方式.*Q7.*先做哪个/s);
  assert.doesNotMatch(JSON.stringify(f.outputs), /旧问题|private-|first|second/);
});

test('歧义消息不误入旧桥，旧项目指令兼容', async () => {
  // 场景：绑定期只放行明确的旧命令和旧项目，无绑定无问题则允许普通消息。
  const f = fixture();
  for (const text of ['可以', '@输入 方案', 'Q7', 'Q7答复', '/发给 小李 hi', '批准', 'Q8 文字附图']) {
    const extra = text.includes('附图') ? { attachments: [{ url: 'ignored' }] } : {};
    assert.equal(await f.handle(event(text, text, extra)), true);
  }
  for (const text of ['/项目', '模型 opus', '状态', '@书签 老项目']) {
    assert.equal(await f.handle(event(text, text)), false);
  }
  f.bindings.length = 0;
  f.messages.length = 0;
  assert.equal(await f.handle(event('日常交流', 'e4')), false);
  assert.deepEqual(f.inbox, []);
});

test('时间早于新绑定的直发拒绝投给新轮次', async () => {
  // 场景：项目重绑前发出的消息迟到，新会话不能领取。
  const f = fixture();
  f.bindings[0].bound_at = Math.floor(Date.now() / 1000);
  await f.handle(event('@输入法 好', 'late', { timestamp: new Date(Date.now() - 5000).toISOString() }));
  assert.deepEqual(f.inbox, []);
});

test('白名单异常或发送人不符时不读写队列', async () => {
  // 场景：多人、换主人、缺少配置或收到他人消息，均不能路由或透传。
  for (const owners of [[], ['owner', 'other'], ['other']]) {
    const f = fixture({ owners: () => owners });
    f.outgoing.push(f.messages[0]);
    await f.pump();
    assert.equal(await f.handle(event('状态', 'e2', { author: { id: 'other' } })), true);
    assert.equal(f.outgoing[0]?.id, 'Q8');
    assert.deepEqual(f.outputs, []);
  }
  const f = fixture();
  assert.equal(await f.handle(event('@桌面 消息', 'e3', { author: { id: 'other' } })), true);
  assert.deepEqual([f.inbox, f.outputs], [[], []]);
});

test('网络中断与明确拒绝使用不同回执，日志不泄露正文', async () => {
  // 场景：超时或缺失成功 ID 时结果不明，HTTP 4xx 明确拒绝时允许人工重试。
  for (const [error, delivery] of [['403 hidden', 'failed'], ['network hidden', 'unknown'], [null, 'unknown']]) {
    const f = fixture({ api: async () => { if (error) throw Error(error); return {}; } });
    f.outgoing.push({ id: 'N8', kind: 'notify', alias: '桌面', text: 'private-note' });
    await f.pump();
    assert.deepEqual(f.receipts, [{ op: 'settle', id: 'N8', delivery }]);
    assert.doesNotMatch(JSON.stringify(f.logs), /hidden|private-note/);
  }
});

test('本地服务异常时不落回旧桥，旧消息过期即丢弃', async () => {
  // 场景：无法确认结果不显示已发送，失效消息不再写入队列。
  const f = fixture({ rpc: async () => { throw Error('private failure'); } });
  assert.equal(await f.handle(event('Q8 收到')), true);
  assert.doesNotMatch(JSON.stringify([f.outputs, f.logs]), /private|已发送|已接收|收到/);
  const g = fixture();
  assert.equal(await g.handle(event('Q8 收到', 'old', { timestamp: '2020-01-01T00:00:00Z' })), true);
  assert.deepEqual([g.outputs, g.inbox], [[], []]);
});

test('旧命令带附件时不在多会话模式下降级，大小写不会切到同名旧项目', async () => {
  // 场景：附件进入旧桥后会改变命令；同名别名按已登记大小写写入，避免路由到其他项目。
  const f = fixture({ legacyProject: () => true });
  f.bindings[0].alias = 'Desk';
  assert.equal(await f.handle(event('项目', 'attachment', { attachments: [{ url: 'ignored' }] })), true);
  assert.equal(await f.handle(event('@desk 调整', 'case')), true);
  assert.equal(f.inbox[0]?.alias, 'Desk');
});

test('并发泵不重复领取，主人换绑时不发出刚领到的问题', async () => {
  // 场景：等待队列返回期间桥更换了主人，不能向任何一方泄露问题。
  let owners = ['owner'];
  const f = fixture({ owners: () => owners });
  f.outgoing.push(f.messages[0], f.messages[1]);
  const pumping = Promise.all([f.pump(), f.pump()]);
  owners = ['other'];
  await pumping;
  assert.deepEqual(f.outputs, []);
  assert.deepEqual(f.receipts, [{ op: 'settle', id: 'Q8', delivery: 'failed' }]);
  assert.equal(f.outgoing[0]?.id, 'Q7');
});

test('没有引用回执时不能用平台普通消息编号代替，长消息保留操作提示', async () => {
  // 场景：只得到平台消息 ID，问题仍可用 Q 编号回答。
  const sent = [];
  const f = fixture({ api: async (_, __, body) => { sent.push(body.content); return { id: 'regular' }; } });
  f.outgoing.push({ ...f.messages[1], text: '汉'.repeat(2000) });
  await f.pump();
  assert.deepEqual(f.receipts, [{ op: 'settle', id: 'Q7', delivery: 'sent' }]);
  assert.ok(sent[0].length <= 1500);
  assert.match(sent[0], /Q7 回答/);
});

test('待答可以翻页且每次只回复原消息一次', async () => {
  // 场景：积压的问题超过一页时，剩余问题可在手机继续查看。
  const f = fixture();
  f.messages.unshift(...Array.from({ length: 6 }, (_, i) => ({ ...f.messages[1], id: 'Q' + (i + 10) })));
  await f.handle(event('/待答 1', 'page1'));
  await f.handle(event('/待答 2', 'page2'));
  assert.deepEqual(f.outputs.map(m => [m.msg_id, m.msg_seq]), [['page1', 1], ['page2', 1]]);
  assert.match(f.outputs[0].content, /下一页 \/待答 2/);
  assert.match(f.outputs[1].content, /Q8.*Q7/s);
});

test('待答长问题可凭编号分段补收，失效问题不展示', async () => {
  // 场景：QQ 主动消息被用户关闭或截断，仍能逐段读取完整待答，无须回电脑。
  const f = fixture();
  f.messages[1].text = '首段' + '汉'.repeat(1800) + '末段';
  await f.handle(event('/待答 Q7', 'a'));
  await f.handle(event('/待答 Q7 2', 'b'));
  await f.handle(event('/待答 Q6', 'c'));
  assert.match(f.outputs[0].content, /首段.*\/待答 Q7 2/s);
  assert.match(f.outputs[1].content, /末段.*Q7 回答/s);
  assert.doesNotMatch(f.outputs[2].content, /旧问题/);
  assert.deepEqual(f.inbox, []);
});

test('非文本事件不能被当成主人回复', async () => {
  // 场景：卡片、聊天记录和戳一戳的展示文案含可执行样式时，只按展示内容处理。
  const f = fixture();
  for (const type of [3, 102, 104]) {
    assert.equal(await f.handle(event('Q8 这样做', 'nontext' + type, { message_type: type })), true);
  }
  assert.deepEqual(f.inbox, []);
});
test('只由主人接入正在等回答的 Claude 会话', async () => {
  // 场景：主人带完整 ID 接问，非主人不能登记，错误格式不送到旧桥。
  const id = '01234567-1234-4444-8888-abcdef123456';
  const f = fixture({ native: { start: async (alias, sid) => {
    assert.equal(alias,'问答');assert.equal(sid,id);return 'Q3';
  }}});
  await f.handle(event('/接问 问答 ' + id,'other',{author:{user_openid:'other'}}));
  assert.equal(f.outputs.length,0);
  await f.handle(event('/接问 问答 ' + id,'new'));
  assert.match(f.outputs[0].content,/Q3/);
  await f.handle(event('/接问 问答 abc','bad'));
  assert.match(f.outputs[1].content,/完整/);
});

test('同秒重绑不接早发、时间缺失或精度不足的旧留言', async () => {
  // 场景：新会话在同一秒后半段绑定，原会话消息迟到，不能用本地接收时刻猜目标（issue #026）。
  const base = Math.floor(Date.now()/1000)*1000 - 5000;
  const f = fixture();
  Object.assign(f.bindings[1], {bound_at:base/1000,bound_ms:base+710,rebound:true});
  await f.handle(event('@桌面 早发', 'a', {timestamp:new Date(base+400).toISOString()}));
  await f.handle(event('@桌面 未知', 'b'));
  await f.handle(event('@桌面 同刻', 'c', {timestamp:new Date(base+710).toISOString()}));
  await f.handle(event('@桌面 整秒', 'd', {timestamp:new Date(base).toISOString().replace('.000Z','Z')}));
  await f.handle(event('@桌面 清楚', 'e', {timestamp:new Date(base+850).toISOString()}));
  assert.deepEqual(f.inbox.map(x=>x.text),['清楚']);
  assert.match(f.outputs[0].content,/绑定/);
});

test('已解绑的别名不能回落到同名旧项目',async()=>{
  // 场景：别名已撤销，旧项目同名也不应接手迟到的指示（issue #026）。
  const retired = createHash('sha256').update('desk').digest('hex');
  for(const history of [{retired_aliases:[retired]},{retired_unknown:true}]){
    const f = fixture({legacyProject:()=>true,rpc:async()=>({messages:[],bindings:[],...history})});
    assert.equal(await f.handle(event('@Desk 不要改','late')),true);
    assert.match(f.outputs[0].content,/解绑|绑定/);
    if(!history.retired_unknown)assert.equal(await f.handle(event('@other 继续','other')),false);
  }
});

test('平台回执带回本次领取的发送序号',async()=>{
  // 场景：人工重试后迟到的发送结果应带自身序号供核心拒绝（issue #023）。
  const results=[];
  const f=fixture({rpc:async request=>{
    if(request.op==='claim')return{attempt:2,message:{id:'Q4',kind:'ask',alias:'桌面',text:'确定？'}};
    results.push(request);
  }});
  await f.pump();
  assert.deepEqual(results,[{op:'settle',id:'Q4',attempt:2,delivery:'sent',ref:'REFIDX_abc=='}]);
});

test('主人发送帮助直接收到一条手机教程', async () => {
  // 场景：两端和消息服务都不可用，主人应能用一条短回复学会找会话、核对和发送。
  for (const command of ['帮助', ' /帮助 ', 'help', '/HELP']) {
    const f = fixture({ rpc: async () => { throw Error('消息服务离线'); } });
    assert.equal(await f.handle(event(command)), true);
    const [reply] = f.outputs;
    assert.deepEqual(f.outputs.map(r => r.msg_id), ['e1']);
    assert.match(reply.content, /\/会话.*Codex.*CC Desk/s);
    assert.match(reply.content, /替换|换成/);
    assert.match(reply.content, /@04.*只看.*@04 继续/s);
    assert.match(reply.content, /\/待答.*Q7 /s);
    assert.ok(Array.from(reply.content).length <= 240);
    assert.deepEqual(f.logs, []);
  }
});

test('帮助不会误答也不会截走指定内容', async () => {
  // 场景：引用待答时单发帮助只看教程，明确写上别名或题号时仍按原意投递。
  const f = fixture();
  f.outgoing.push(f.messages[1]);
  await f.pump();
  await f.handle(event('帮助','quoted',{ message_type:103, message_scene:{ext:['ref_msg_idx=REFIDX_abc==']} }));
  assert.match(f.outputs.at(-1).content, /\/会话/);
  assert.deepEqual(f.inbox, []);
  await f.handle(event('@桌面 帮助','direct'));
  await f.handle(event('Q7 帮助','answer'));
  assert.deepEqual(f.inbox.map(r => [r.op,r.text]), [['direct','帮助'],['answer','帮助']]);
  f.bindings.length = f.messages.length = 0;
  assert.equal(await f.handle(event('帮助我检查代码','ordinary')), false);
  assert.equal(await f.handle(event('帮助','local')), true);
  assert.match(f.outputs.at(-1).content, /\/会话/);
});

test('帮助沿用主人核验和事件去重', async () => {
  // 场景：陌生人、过期事件和重复消息都不能额外触发教程。
  const f = fixture();
  await f.handle(event('帮助','stranger',{author:{user_openid:'other'}}));
  await f.handle(event('帮助','old',{timestamp:'2020-01-01T00:00:00Z'}));
  await f.handle(event('帮助','valid'));
  await f.handle(event('帮助','valid'));
  assert.deepEqual(f.outputs.map(r => r.msg_id), ['valid']);
  assert.match(f.outputs[0].content, /@04/);
  assert.deepEqual(f.inbox, []);
});
