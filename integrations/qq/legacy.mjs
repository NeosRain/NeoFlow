// 老项目的异步回调各自携带原消息。老通知独立发送，不借用最近一条用户回复。
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { lstatSync, readFileSync, renameSync, unlinkSync } from 'node:fs';

export const replies = new AsyncLocalStorage();

export async function confirmed(api, method, path, body) {
  const result = await api(method, path, body);
  if (typeof result?.id !== 'string' || !result.id) throw Error('未确认发送');
  return result;
}

export function createLegacy(dir, owner, log) {
  const source = join(dir, 'outbox.txt');
  let busy = false;
  return async function drain(deliver) {
    if (busy) return;
    busy = true;
    let retained;
    try {
      const entry = lstatSync(source, {throwIfNoEntry:false});
      if (!entry) return;
      if (!entry.isFile() || entry.isSymbolicLink()) throw Error('文件类型不正确');
      const openid = owner();
      if (!openid) throw Error('未确认主人');
      const name = 'outbox-' + randomUUID() + '.pending';
      const path = join(dir,name);
      renameSync(source,path);
      retained = name;
      const text = readFileSync(path, 'utf8');
      if (text.trim()) {
        const target = {openid, msgId:null, seq:0};
        const success = await replies.run(target, () => deliver(text));
        if (success !== true) throw Error('平台未确认全部内容');
      }
      unlinkSync(path);
    } catch {
      log('兼容通知未确认，请核对', retained ?? 'outbox.txt');
    } finally { busy = false; }
  };
}
