import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { soak } from './soak.mjs';

const epoch = 1_780_000_000_000;

function setup(t, seconds = 120) {
  const root = mkdtempSync(join(tmpdir(), 'qq-observe-'));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  const home = join(root, 'data'), out = join(root, 'report');
  const pidFile = join(root, 'bridge.pid'), pulse = join(home, 'messages.pulse');
  mkdirSync(home);
  mkdirSync(out);
  writeFileSync(pidFile, '\ufeff101\n');
  writeFileSync(pulse, String(epoch / 1000));
  const clock = { value:epoch };
  const opts = { home, out, pidFile, seconds, every:30 };
  const hooks = {
    now: () => clock.value,
    wait: async ms => { clock.value += ms; },
    probe: async () => ({
      state:'alive', startMs:epoch - 1000, privateBytes:1048576,
      cpuMs:1000 + (clock.value - epoch) / 100,
    }),
  };
  const read = file => readFileSync(join(out, file), 'utf8');
  return { opts, hooks, clock, pulse, read };
}

test('按核心的三十秒心跳阈值记录间断和恢复，按期结束', async t => {
  // 场景：心跳年龄在 30 秒时失效，后续更新可恢复，满期不再采样。
  const {opts, hooks, clock, pulse, read} = setup(t);
  hooks.wait = async ms => {
    clock.value += ms;
    if (clock.value >= epoch + 60000) writeFileSync(pulse, String(clock.value / 1000));
  };
  const result = await soak(opts, hooks);
  assert.equal(clock.value, epoch + 120000);
  assert.equal(result.complete, true);
  assert.deepEqual(result.counts, {healthy:3, interrupted:1, unknown:0});
  assert.equal(result.expected, 4);
  assert.equal(result.missed, 0);
  assert.equal(result.peakPrivateBytes, 1048576);
  assert.equal(result.observedCpuMs, 900);
  assert.deepEqual(JSON.parse(read('state.json')), result);
  assert.match(read('report.md'), /已结束/);
  assert.equal(read('samples.ndjson').trim().split('\n').length, 4);
});

test('休眠和到期后唤醒按缺样记账，不能补造连续在线', async t => {
  // 场景：两次采样之间跨越两个周期，最后一次睡到满期以后。
  const {opts, hooks, clock, pulse} = setup(t, 180);
  hooks.wait = async () => {
    clock.value += 90000;
    writeFileSync(pulse, String(clock.value / 1000));
  };
  const result = await soak(opts, hooks);
  assert.equal(result.expected, 6);
  assert.equal(result.sampled, 2);
  assert.equal(result.missed, 4);
  assert.equal(result.longestGapMs, 90000);
  assert.equal(result.counts.healthy, 2);
  assert.equal(result.observedCpuMs, 0);
});

test('动态 PID 和同号进程启动时间可以分辨计划重启', async t => {
  // 场景：维护窗口内先停后启，后续相同 PID 非计划重启，不能把 CPU 跨进程相减。
  const {opts, hooks, clock, pulse} = setup(t);
  writeFileSync(join(opts.out, 'planned.json'), JSON.stringify([
    {from:1780000025, to:1780000065},
  ]));
  hooks.wait = async ms => {
    clock.value += ms;
    if (clock.value >= epoch + 60000) writeFileSync(opts.pidFile, '202');
    writeFileSync(pulse, String(clock.value / 1000));
  };
  hooks.probe = async pid => {
    const ms = clock.value - epoch;
    if (ms === 30000) return {state:'dead'};
    return {state:'alive', startMs:epoch + ms - 1000, privateBytes:pid, cpuMs:ms};
  };
  const result = await soak(opts, hooks);
  assert.equal(result.latest.pid, 202);
  assert.equal(result.restarts, 2);
  assert.equal(result.plannedRestarts, 1);
  assert.equal(result.plannedInterruptions, 1);
  assert.equal(result.observedCpuMs, 0);
});

test('超时、未来心跳和非法 PID 只记录未知，拒绝写入正文和异常信息', async t => {
  // 场景：异常文本、PID、命令超时不伪装成桥已离线或已在线，也不进入报告。
  const {opts, hooks, clock, pulse, read} = setup(t, 90);
  hooks.probe = async () => {
    if (clock.value === epoch) throw Object.assign(new Error('do-not-copy'), {code:'ETIMEDOUT'});
    return {state:'alive', startMs:epoch, cpuMs:10, privateBytes:20, raw:'do-not-copy'};
  };
  hooks.wait = async ms => {
    clock.value += ms;
    if (clock.value === epoch + 30000) writeFileSync(pulse, String(epoch / 1000 + 900));
    else {
      writeFileSync(pulse, 'do-not-copy');
      writeFileSync(opts.pidFile, '123;do-not-copy');
    }
  };
  const result = await soak(opts, hooks);
  assert.deepEqual(result.counts, {healthy:0, interrupted:0, unknown:3});
  assert.equal(result.latest.pid, null);
  const rows = read('samples.ndjson');
  assert.match(rows, /timeout/);
  assert.match(rows, /future/);
  assert.doesNotMatch(rows + read('report.md') + read('state.json'), /do-not-copy/);
});

test('中断续测保留原截止时间和缺样，满期重跑不追加', async t => {
  // 场景：观察器本身停止并重启，保持原始预计样本数，重复执行不覆盖既有结果。
  const {opts, hooks, clock} = setup(t);
  await assert.rejects(soak(opts, {...hooks, wait:async () => {throw Error('意外中断')}}));
  clock.value += 90000;
  const result = await soak(opts, hooks);
  assert.equal(result.sampled, 2);
  assert.equal(result.missed, 2);
  assert.equal(result.deadlineMs, epoch + 120000);
  assert.deepEqual(await soak(opts, hooks), result);
  await assert.rejects(soak({...opts, every:10}, hooks));
});

test('同一目录只能有一份观察器，拒绝复用被测目录', async t => {
  // 场景：前一轮还在等待时并发启动，第二份必须失败，且不能写入根目录。
  const {opts, hooks} = setup(t, 30);
  await assert.rejects(soak({...opts, out:opts.home}, hooks));
  const pending = Promise.withResolvers(), ready = Promise.withResolvers();
  const running = soak(opts, {...hooks, wait:async ms => {
    ready.resolve();
    await pending.promise;
    await hooks.wait(ms);
  }});
  await ready.promise;
  try {
    await assert.rejects(soak(opts, hooks), /占用/);
  } finally {
    pending.resolve();
    await running;
  }
});

test('进程查询跨越休眠时不能把旧读数当作唤醒后的存活证据', async t => {
  // 场景：开始查询后休眠一分钟，返回时心跳已经更新，但进程读数过时。
  const {opts, hooks, clock, pulse} = setup(t, 90);
  hooks.probe = async () => {
    clock.value += 60000;
    writeFileSync(pulse, String(clock.value / 1000));
    return {state:'alive', startMs:epoch, cpuMs:10, privateBytes:20};
  };
  const result = await soak(opts, hooks);
  assert.equal(result.missed, 2);
  assert.equal(result.counts.healthy, 0);
  assert.equal(result.counts.unknown, 1);
  assert.equal(result.latest.privateBytes, null);
});

test('允许把桥 PID 放在独立验收目录，已有非观察器报告不能被覆盖', async t => {
  // 场景：同目录下的 PID 文件保持只读，其他来源的同名报告受到保护。
  const {opts, hooks} = setup(t, 30);
  opts.pidFile = join(opts.out, 'bridge.pid');
  writeFileSync(opts.pidFile, '301');
  assert.equal((await soak(opts, hooks)).latest.pid, 301);
  assert.equal(readFileSync(opts.pidFile, 'utf8'), '301');
  const other = setup(t, 30);
  writeFileSync(join(other.opts.out, 'report.md'), '保留');
  await assert.rejects(soak(other.opts, other.hooks));
  assert.equal(other.read('report.md'), '保留');
});
