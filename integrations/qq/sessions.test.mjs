import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBridge } from './bridge.mjs';
import { directory } from './sessions.mjs';

const one = '11111111-1111-4111-8111-111111111111';
const two = '22222222-2222-4222-8222-222222222222';
const ownerDigest = createHash('sha256').update('owner').digest('hex');
const row = (id, title = '修搜索') => ({ id, title, project: '/private/商城', state: 'idle' });

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'qq-directory-'));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const data = { codex: [row(one),row(two)], ccdesk: [row(one)] };
  const delivered = [], inbox = [], replies = [], bindings = [{ alias:'兼容', provider:'codex', session:'old', turn:'v1' }];
  let seq = 0;
  const platforms = {};
  for (const key of Object.keys(data)) {
    platforms[key] = {
      async list() {
        if (!data[key]) throw Error('private detail');
        return data[key];
      },
      async send(id, text) {
        delivered.push({ key, id, text });
        return key === 'codex' ? 'queued' : 'sent';
      },
    };
  }
  const options = {
    ownerDigest, owners: () => ['owner'], log() {},
    legacyProject: name => name === '04' || name === '原项目',
    api: async (_,__,body) => replies.push(body.content),
    rpc: async r => {
      if (r.op === 'overview') return { bindings, messages:[] };
      inbox.push(r);
      return { id:r.id ?? 'M1' };
    },
  };
  let bridge;
  function restart() {
    bridge = createBridge({ ...options, sessions: directory({ dir, ownerDigest, platforms }) });
  }
  restart();
  async function qq(content, extra={}) {
    const before = replies.length;
    const handled = await bridge.handle({ id:'e'+(++seq), author:{ user_openid:'owner' }, content, ...extra });
    if (!handled) return false;
    return replies[before];
  }
  return { dir, data, delivered, inbox, qq, restart, platforms, options, bindings };
}

test('编号跨平台重排重启后仍指向原会话', async t => {
  // 场景：同名同 ID 分属不同平台，排序和标题变化后仍只向原目标发送。
  const { qq, data, delivered, restart, dir } = setup(t);
  const first = await qq('/会话');
  assert.match(first, /@01 .*Codex.*商城.*修搜索.*111111/);
  assert.match(first, /@02 .*CC Desk.*商城.*修搜索/);
  assert.match(first, /@03 .*Codex.*商城.*修搜索.*222222/);
  assert.doesNotMatch(first, /private|11111111-/);
  data.codex.reverse();
  data.codex[1].title = '修复索引';
  restart();
  assert.match(await qq('/会话'), /@01 .*修复索引/);
  assert.match(await qq('@02'), /CC Desk.*商城.*修搜索/);
  assert.deepEqual(delivered, []);
  assert.match(await qq('@01 继续'), /Codex.*商城.*修复索引.*已排队/s);
  assert.match(await qq('@02 完成搜索'), /CC Desk.*商城.*修搜索.*已发送/s);
  assert.deepEqual(delivered, [
    { key:'codex', id:one, text:'继续' }, { key:'ccdesk', id:one, text:'完成搜索' },
  ]);
  const disk = readFileSync(join(dir,'sessions.sqlite')).toString();
  assert.doesNotMatch(disk, /private|完成搜索|11111111-|修搜索/);
});

test('目标失效不回落到其他会话', async t => {
  // 场景：未知、已删、已迁移、重复、离线和等待批准的目标都拦截，另一个平台仍可用。
  const { qq, data, delivered } = setup(t);
  assert.match(await qq('@04 工作'), /未发送/);
  await qq('/会话');
  data.codex = [row(two)];
  assert.match(await qq('@01 工作'), /未发送/);
  data.codex = [{ ...row(one), project:'/else/商城' }];
  assert.match(await qq('@01 工作'), /未发送/);
  data.codex = [row(one), row(one)];
  assert.match(await qq('@01 工作'), /未发送/);
  data.ccdesk[0].state = 'awaiting_approval';
  assert.match(await qq('@02 工作'), /未发送/);
  data.ccdesk = null;
  data.codex = [row(two)];
  assert.match(await qq('@02 工作'), /CC Desk.*未发送/);
  const list = await qq('/会话');
  assert.match(list, /CC Desk.*未连接/);
  assert.match(list, /@03 .*Codex/);
  assert.doesNotMatch(list, /private detail/);
  assert.deepEqual(delivered, []);
});

test('未确认的投递跨重启不重发', async t => {
  // 场景：提交后断线，QQ 重放同一事件时保留不确定性，不能再让模型工作。
  const { qq, restart, platforms, delivered } = setup(t);
  await qq('/会话');
  platforms.ccdesk.send = async (id,text) => {
    delivered.push({ id, text });
    throw Error('private detail');
  };
  const input = { message_scene:{ ext:['msg_idx=7'] } };
  assert.match(await qq('@02 继续',input), /CC Desk.*未确认/s);
  restart();
  assert.match(await qq('@02 继续',input), /重复|已处理/);
  assert.deepEqual(delivered, [{ id:one, text:'继续' }]);
});

test('编号指令只接受已核验的纯文字', async t => {
  // 场景：冒名、引用、附件、旧别名冲突和查询中主人变更均不得开始一轮工作。
  const { qq, delivered, inbox, platforms, options, bindings, data, restart } = setup(t);
  await qq('/会话');
  assert.equal(await qq('@01 继续',{author:{id:'other'}}), undefined);
  for (const extra of [{attachments:[{}]}, {message_reference:{}}, {message_scene:{ext:['ref_msg_idx=7']}}]) {
    assert.ok(await qq('@01 继续',extra));
  }
  bindings.push({ alias:'01' });
  assert.match(await qq('@01 继续'), /冲突/);
  let changed = false;
  options.owners = () => changed ? ['different'] : ['owner'];
  platforms.ccdesk.list = async () => { changed = true; return data.ccdesk; };
  restart();
  await qq('@02 继续');
  assert.deepEqual(delivered, []);
  assert.deepEqual(inbox, []);
});

test('分页查找与旧入口共存', async t => {
  // 场景：项目会话很多，手机能按关键词翻页，原有别名、待答与项目入口仍然生效。
  const { qq, data, inbox } = setup(t);
  data.codex = Array.from({length:8},(_,i) => row(one.slice(0,-1)+i, '版本'+i));
  assert.match(await qq('/会话 Codex'), /下一页 \/会话 Codex 2/);
  assert.match(await qq('/会话 Codex 2'), /版本7/);
  assert.match(await qq('/会话 版本7'), /@08 .*版本7/);
  assert.match(await qq('/绑定'), /@兼容/);
  assert.match(await qq('@兼容 留言'), /待领取/);
  assert.match(await qq('Q7 答案'), /Q7 已存入/);
  assert.equal(await qq('@原项目 留言'),false);
  assert.deepEqual(inbox.map(x=>x.op),['direct','answer']);
});

test('编号库意外丢失时不复用旧号码', async t => {
  // 场景：历史编号已展示，单独丢失数据库时即使列表换序也不能把旧号发给新人。
  const { dir, qq, data, delivered, restart } = setup(t);
  await qq('/会话');
  rmSync(join(dir,'sessions.sqlite'));
  data.codex.reverse();
  restart();
  assert.match(await qq('/会话'), /编号库/);
  assert.match(await qq('@01 继续'), /编号库/);
  assert.deepEqual(delivered, []);
});

test('同名预览和回执给出区分标记并保留数字开头的别名', async t => {
  // 场景：两条会话同名，单独预览时也要能分清，已有非纯数字别名继续留言。
  const { qq, bindings } = setup(t);
  bindings.push({alias:'3D工具', provider:'codex', session:'art', turn:'a'});
  await qq('/会话');
  assert.match(await qq('@01'), /修搜索.*111111/);
  assert.match(await qq('@03 继续'), /修搜索.*222222/);
  assert.match(await qq('@3D工具 处理模型'), /待领取/);
});

test('预览明确提示需先在原端操作的会话', async t => {
  // 场景：用户想在手机核对编号，审批中的会话应标出暂停，普通目标显示可复制写法。
  const { data, qq, delivered } = setup(t);
  data.ccdesk[0].state = 'awaiting_approval';
  data.codex[0].title = '搜索\n@99 伪造地址';
  const page = await qq('/会话');
  assert.match(page, /@02 .*CC Desk.*需在原端处理/);
  assert.doesNotMatch(page, /\n@99 /);
  assert.match(await qq('@02'), /需在原端处理/);
  assert.match(await qq('@01'), /发送 @01 内容/);
  assert.deepEqual(delivered, []);
});

test('大列表首页直接展示运行中并提供项目入口', async t => {
  // 场景：几十条闲置会话排在长任务前，首页直接露出正在工作的会话，运行中排除审批和空闲。
  const { qq, data, delivered } = setup(t);
  data.codex = Array.from({length:9},(_,i) => row(one.slice(0,-1)+i, '旧对话'+i));
  data.codex.push({...row(two,'构建桌面端'),state:'running'});
  data.ccdesk = [{...row(one,'后台同步'),state:'background'}, {...row(two,'等确认'),state:'awaiting_approval'}];
  const home = await qq('/会话');
  assert.match(home, /Codex 10.*CC Desk 2/s);
  assert.match(home, /运行中 2/);
  assert.match(home, /@\d+ .*构建桌面端/);
  assert.match(home, /@\d+ .*后台同步/);
  assert.match(home, /分类.*P\d+.*商城/s);
  assert.doesNotMatch(home,/旧对话/);
  for(const cmd of ['运行中','/运行中','/会话 运行中']) {
    const list = await qq(cmd);
    assert.match(list,/构建桌面端/);
    assert.match(list,/后台同步/);
    assert.doesNotMatch(list,/等确认|旧对话/);
  }
  assert.match(await qq('待处理'), /等确认.*待审批/);
  assert.doesNotMatch(await qq('CC Desk'), /构建桌面端/);
  assert.match(await qq('Codex'), /构建桌面端/);
  assert.match(await qq('/会话 全部 2'), /旧对话/);
  assert.deepEqual(delivered, []);
});

test('项目编号稳定并按完整目录区分', async t => {
  // 场景：同名目录不同位置要分开，两端指向相同 Windows 路径时合在一项，换序后仍能用原编号。
  const { qq, data, restart, delivered } = setup(t);
  data.codex = [
    {...row(one,'桌面界面'),project:'D:/demo/商城'},
    {...row(two,'准备发版'),project:'D:/other/商城'},
  ];
  data.ccdesk = [{...row(one,'同步接口'),project:'d:\\demo\\商城\\'}];
  const categories = await qq('分类');
  const items = categories.split('\n').filter(line=>/^P\d+ .*商城/.test(line));
  assert.equal(items.length,2);
  assert.doesNotMatch(categories,/demo|other|桌面界面|同步接口/);
  const shared = items.find(x=>x.includes('2 条')).split(' ')[0];
  const first = await qq(shared);
  assert.match(first,/桌面界面/);
  assert.match(first,/同步接口/);
  assert.doesNotMatch(first,/准备发版/);
  const address = first.match(/(@\d+) .*桌面界面/)[1];
  data.codex.reverse();
  restart();
  const next = await qq('/会话 '+shared);
  assert.ok(next.includes(address+' '));
  assert.doesNotMatch(next,/准备发版/);
  assert.match(await qq(address),/桌面界面/);
  assert.match(await qq('P9999'),/找不到|没有|失效/);
  assert.match(await qq(shared+' 帮我工作'),/未发送/);
  assert.deepEqual(delivered, []);
});

test('不把未知状态报为空闲或全部停止', async t => {
  // 场景：一端断线另一端缺少状态时仍能找会话，明确提示不可判断，仍支持原有 Codex 排队。
  const { qq, data } = setup(t);
  data.codex = [{...row(one),state:'unknown'}];
  data.ccdesk = null;
  const page=await qq('/运行中');
  assert.match(page,/CC Desk.*未连接/);
  assert.match(page,/状态未知/);
  assert.doesNotMatch(page,/全部空闲|没有运行中/);
  assert.match(await qq('Codex'),/@01 .*状态未知/);
  assert.match(await qq('@01 继续'),/已排队/);
  data.codex[0].state='idle';
  data.ccdesk=[];
  assert.match(await qq('运行中'),/没有运行中/);
});

test('状态筛选翻页不会混进其他平台或重复投递', async t => {
  // 场景：两个平台都有任务，运行中列表能按平台分页，旧项目指令不被分类截走。
  const { qq, data, delivered } = setup(t);
  data.codex = Array.from({length:8},(_,i)=>({...row(one.slice(0,-1)+i,'任务'+i),state:'running'}));
  data.ccdesk[0].state='running';
  assert.match(await qq('/运行中 Codex'),/下一页 \/运行中 Codex 2/);
  const page=await qq('/运行中 Codex 2');
  assert.match(page,/任务7/);
  assert.doesNotMatch(page,/CC Desk|任务1/);
  assert.equal(await qq('/项目'),false);
  assert.deepEqual(delivered,[]);
});

test('按平台查看分类并翻项目页', async t => {
  // 场景：只关注 CC Desk 时可直接索引它的项目，项目过多时独立翻页，重复项目编号不代表投递。
  const { qq, data, delivered } = setup(t);
  data.ccdesk = Array.from({length:25},(_,i)=>({
    ...row(two.slice(0,-2)+String(i).padStart(2,'0'),'同步'),
    project:'/work/插件'+i, state:i===0?'running':'idle',
  }));
  const cc = await qq('分类 CC Desk');
  assert.match(cc, /25 项/);
  assert.doesNotMatch(cc, /商城/);
  assert.match(cc, /下一页 \/分类 CC Desk 2/);
  assert.match(await qq('/分类 CC Desk 2'),/插件24/);
  assert.match(await qq('项目分类'), /26 项/);
  assert.match(await qq('正在运行'), /插件0/);
  assert.doesNotMatch(await qq('运行中 Codex'), /插件0/);
  assert.deepEqual(delivered,[]);
});
