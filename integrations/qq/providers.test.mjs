import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codex, ccdesk } from './providers.mjs';

const id = 'aaaaaaab-1111-4111-8111-111111111111';
function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(),'test-qq-platforms-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('侧栏只展示未归档的主会话和显示名', async t => {
  // 场景：库里同时有后台脚本、子会话和正文，只按最近顺序展示用户会话，不暴露首条消息。
  const dir = sandbox(t), db = new DatabaseSync(join(dir,'state_5.sqlite'));
  db.exec("CREATE TABLE threads(id,name,title,cwd,source,thread_source,archived,attached_thread_parent_id,recency_at_ms,updated_at);");
  const insert = db.prepare("INSERT INTO threads VALUES(?,?,'首条私密消息','/work/shop',?,'user',?,?,?,1)");
  insert.run(id,'修界面','vscode',0,null,3);
  insert.run('hidden','已归档','vscode',1,null,2);
  insert.run('job','后台任务','exec',0,null,3);
  insert.run('child','子会话','vscode',0,id,5);
  insert.run('other',null,'vscode',0,null,6);
  db.close();
  const platform = codex({ home:dir, command:[process.execPath] });
  assert.deepEqual(await platform.list(), [
    {id:'other',project:'/work/shop',title:null,state:'unknown'},
    {id,project:'/work/shop',title:'修界面',state:'unknown'},
  ]);
});

test('传给本机程序的是原文和唯一完整会话号', async t => {
  // 场景：消息中有命令行选项、引号和换行，外部 CLI 只会收到一段文字，不会切换目标。
  const dir = sandbox(t), fixture = join(dir,'平台.mjs');
  writeFileSync(fixture, [
    "import { readFileSync } from 'node:fs';",
    "import assert from 'node:assert/strict';",
    "const text = '--thread=other && \"继续\"\\n第二行';",
    "const args = process.argv.slice(2);",
    "const id = 'aaaaaaab-1111-4111-8111-111111111111';",
    "switch(args[0]) {",
    "case 'queue': assert.deepEqual(args,['queue','--thread',id,'--message='+text]); break;",
    "case 'sessions': assert.deepEqual(args,['sessions','--all','--json']);",
    "console.log(JSON.stringify([{session_id:id,project:'/work/shop',title:'修界面',state:'running',device:'本机'}])); break;",
    "case 'tell': assert.deepEqual(args,['tell',id,'--queue','--json']);",
    "assert.equal(readFileSync(0,'utf8'),text);",
    "console.log(JSON.stringify({session_id:id,sent:false,queued:{count:1}})); break;",
    "default: process.exitCode=1;",
    "}",
  ].join('\n'));
  const command = [process.execPath,fixture];
  const text = '--thread=other && "继续"\n第二行';
  assert.equal(await codex({ home:dir, command }).send(id,text),'queued');
  const cc = ccdesk({ command });
  assert.deepEqual(await cc.list(),[{id,project:'/work/shop',title:'修界面',state:'running',device:'本机'}]);
  assert.equal(await cc.send(id,text),'queued');
});

test('回执错号或子进程失败绝不报成功', async t => {
  // 场景：CLI 返回另一会话的收据、未知状态或以失败退出，保留未确认结果。
  const dir = sandbox(t), fixture = join(dir,'receipt.mjs');
  const command = [process.execPath,fixture];
  for (const r of [{session_id:'other',sent:true},{session_id:id},{session_id:id,is_error:true,sent:true}]) {
    writeFileSync(fixture,'console.log('+JSON.stringify(JSON.stringify(r))+')');
    await assert.rejects(ccdesk({command}).send(id,'继续'));
  }
  writeFileSync(fixture,'process.exitCode=1');
  await assert.rejects(codex({home:dir,command}).send(id,'继续'));
});

test('只依据最新轮次展示运行状态', async t => {
  // 场景：旧轮次仍留有进行中标志，最近更新过的会话早已完成，查询应只看最新轮次并能刷新。
  const dir = sandbox(t);
  const db = new DatabaseSync(join(dir,'state_5.sqlite'));
  db.exec("CREATE TABLE threads(id,name,cwd,source,thread_source,archived,attached_thread_parent_id,recency_at_ms,updated_at);");
  const insert = db.prepare("INSERT INTO threads VALUES(?,?,'/shop','vscode','user',0,null,?,1)");
  insert.run('finished','刚结束',400);
  insert.run('live','长任务',100);
  insert.run('missing','没有轮次',50);
  db.close();
  const history = new DatabaseSync(join(dir,'thread_history_1.sqlite'));
  const platform = codex({home:dir,command:[process.execPath]});
  const states = async () => (await platform.list()).map(r=>[r.id,r.state]);
  try {
    history.exec("CREATE TABLE thread_turns(thread_id,rollout_ordinal,status,completed_at);");
    const turn = history.prepare("INSERT INTO thread_turns VALUES(?,?,?,?)");
    turn.run('finished',12,'completed',2);
    turn.run('finished',10,'inProgress',null);
    turn.run('live',4,'inProgress',null);
    assert.deepEqual(await states(),[['finished','idle'],['live','running'],['missing','unknown']]);
    history.exec("UPDATE thread_turns SET status='interrupted',completed_at=5 WHERE thread_id='live'");
  } finally { history.close(); }
  assert.deepEqual(await states(),[['finished','idle'],['live','idle'],['missing','unknown']]);
});
