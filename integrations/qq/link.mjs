// 安装在原 QQ 桥的 neoflow/ 内。调用本机 CLI 并只读查询会话目录，不监听本机端口。
import { readFileSync } from 'node:fs';
import { dirname, join, isAbsolute } from 'node:path';
import { execFile } from 'node:child_process';
import { createLegacy } from './legacy.mjs';
import { adapter, client } from './claude.mjs';
import { directory } from './sessions.mjs';
import { codex, ccdesk } from './providers.mjs';
import { createBridge } from './bridge.mjs';

function read(file) {
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}
export function rpcFor(exe) {
  if (!isAbsolute(exe)) throw Error('需要 NeoFlow 程序的完整路径');
  return request => new Promise((resolve, reject) => {
    const child = execFile(exe, ['message', 'rpc'], {
      env: { ...process.env, NEOFLOW_HOME: dirname(exe) },
      windowsHide: true, timeout: 15000, maxBuffer: 24 * 1024 * 1024, encoding: 'utf8',
    }, (err, stdout) => {
      if (err) return reject(Error('消息中心进程失败'));
      try { resolve(JSON.parse(stdout)); }
      catch { reject(Error('未收到有效消息回执')); }
    });
    child.stdin.on('error', () => reject(Error('消息中心输入中断')));
    child.stdin.end(JSON.stringify(request));
  });
}

export function link({ dir, api, log, legacyProject }) {
  const config = read(join(dir, 'neoflow', 'link.json'));
  if (config.enabled === false) return null;
  if (config.enabled !== true || !/^[a-f0-9]{64}$/.test(config.ownerDigest)) {
    throw Error('NeoFlow 连接配置无效');
  }
  const rpc = rpcFor(config.exe);
  const ccdt = read(join(dir,'bridge.config.json')).ccdt;
  const native = ccdt && isAbsolute(ccdt) ? adapter({ ...client(ccdt), rpc }, join(dir,'neoflow'), log) : null;
  const bridge = createBridge({
    rpc, api, log, legacyProject, native,
    sessions: directory({
      dir:join(dir,'neoflow'), ownerDigest:config.ownerDigest,
      platforms:{codex:codex(),ccdesk:ccdesk({ccdt})},
    }),
    owners: () => read(join(dir, 'bridge.config.json')).ownerIds,
    ownerDigest: config.ownerDigest,
  });
  let timer;
  return {
    ...bridge,
    drainLegacy: createLegacy(dir,bridge.owner,log,rpc),
    online() {
      if (timer) return;
      void bridge.pump();
      timer = setInterval(bridge.pump, 5000);
    },
    offline() { clearInterval(timer); timer = undefined; },
  };
}
