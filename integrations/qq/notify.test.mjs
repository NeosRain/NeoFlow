import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { rpcFor } from './link.mjs';

const exe = process.env.NEOFLOW_TEST_BIN;
const available = process.platform === 'win32' && !!exe;
const powershell = join(process.env.SystemRoot ?? '', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), '脚本 通知-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, '程序 [测试]'), trap = join(dir, '禁止继承');
  mkdirSync(home);
  const bin = join(home, 'neoflow.exe'), script = join(dir, 'notify.ps1');
  copyFileSync(resolve(exe), bin);
  copyFileSync(new URL('./notify.ps1', import.meta.url), script);
  function run(shell, args, input = '') {
    const r = spawnSync(shell, ['-NoProfile', '-NonInteractive', ...args], {
      input, cwd: home, encoding: 'utf8', timeout: 30000, windowsHide: true,
      env: { ...process.env, NEOFLOW_HOME: trap, AINEO_HOME: trap, TEST_SCRIPT: script, TEST_EXE: bin },
    });
    assert.ifError(r.error);
    assert.equal(existsSync(join(trap, 'messages.json')), false);
    return r;
  }
  function config(enabled) {
    writeFileSync(join(dir, 'link.json'), '\uFEFF' + JSON.stringify({ enabled, exe: bin }));
  }
  return { run, config, script, bin, rpc: rpcFor(bin) };
}

function success(result, id) {
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { id });
}

for (const shell of [powershell, 'pwsh.exe']) {
  const optional = shell === 'pwsh.exe';
  const missing = optional && available &&
    spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], { windowsHide: true }).error?.code === 'ENOENT';
  test((optional ? 'PowerShell 7' : 'Windows PowerShell 5.1') + ' 中文参数、管道及标准输入可无损写入同一队列',
    { skip: !available || missing }, async t => {
      // 场景：脚本显式指定隔离程序或使用同目录配置，均不继承外部根目录。
      const { run, config, script, bin, rpc } = setup(t);
      const base = ['-File', script, '-Source', '视频生成', '-Key', '批次-1'];
      const text = '字幕与音频已完成 🎬，版本 A&B';
      success(run(shell, [...base, '-Text', text, '-Exe', bin]), 'N1');
      config(true);
      success(run(shell, [...base, '-Message', text]), 'N1');
      success(run(shell, ['-Command',
        "@('第一行','','第二行 🎬') | & $env:TEST_SCRIPT -Source 视频生成 -Key 批次-2 -Exe $env:TEST_EXE"]), 'N2');
      success(run(shell, ['-File', script, '-Source', '视频生成', '-Key', '批次-3'], '来自外部管道\n完成'), 'N3');
      const snapshot = await rpc({ op: 'overview' });
      assert.deepEqual(snapshot.bindings, []);
      assert.deepEqual(snapshot.messages.map(m => m.text), ['来自外部管道\n完成', '第一行\r\n\r\n第二行 🎬', text]);
      assert.equal(snapshot.messages[0].alias, '脚本/视频生成');
    });
}

test('禁用、缺少稳定编号、内容冲突或来源无效时拒绝误报成功', { skip: !available }, async t => {
  // 场景：旧脚本调用失败后可由外层根据非零退出码处理，不留下错误记录。
  const { run, config, script, rpc } = setup(t);
  const base = ['-File', script, '-Source', '审片', '-Text', '第一版'];
  const first = [...base, '-Key', '编号'];
  config(false);
  assert.notEqual(run(powershell, first).status, 0);
  config(true);
  assert.notEqual(run(powershell, base).status, 0);
  success(run(powershell, first), 'N1');
  const bad = run(powershell, ['-File', script, '-Source', '审片', '-Key', '编号', '-Text', 'conflict-private-body']);
  assert.notEqual(bad.status, 0);
  assert.doesNotMatch(bad.stderr + bad.stdout, /conflict-private-body/);
  assert.notEqual(run(powershell, ['-File', script, '-Source', '误 / 用', '-Key', '2', '-Text', '未入队']).status, 0);
  assert.equal((await rpc({ op: 'overview' })).messages.length, 1);
});
