// 老项目的异步回调各自携带原消息。兼容通知只进本地队列，不借用用户消息。
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { lstatSync, readdirSync, readFileSync, renameSync, unlinkSync } from 'node:fs';

export const replies = new AsyncLocalStorage();

export async function confirmed(api, method, path, body) {
  const result = await api(method, path, body);
  if (typeof result?.id !== 'string' || !result.id) throw Error('未确认发送');
  return result;
}

// 严格匹配本版本的认领文件。历史 .pending 可能已经发送，永远只供人工核对。
const ready = /^outbox-([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})-([a-f0-9]{64})\.ready$/;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const image = /\.(?:png|jpe?g|gif|webp|bmp|svg|avif|heic|tiff?|ico)\b|!\[[^\]]*\]\(|data:image\/|<img\b/i;

function regular(file) {
  const row = lstatSync(file, {throwIfNoEntry:false});
  if (row && (!row.isFile() || row.nlink !== 1)) throw Error('只接收独立的普通文件');
  return row;
}

function decode(bytes) {
  let text;
  try {
    text = new TextDecoder('utf-8', {fatal:true}).decode(bytes);
  } catch {
    return null;
  }
  if (!text.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text) ||
      Array.from(text).length > 2000 || image.test(text)) return null;
  return text;
}

export function createLegacy(dir, owner, log, rpc) {
  const source = join(dir, 'outbox.txt');
  let busy = false;

  function review(file, key, reason) {
    const path = join(dir, 'outbox-' + key + '.review');
    if (!regular(path)) renameSync(file, path);
    log(reason, key);
  }

  async function enqueue(file, key, expectedDigest) {
    const row = regular(file);
    if (!row) return;
    const bytes = row.size <= 8003 ? readFileSync(file) : null;
    if (bytes && digest(bytes) !== expectedDigest) {
      return review(file, key, '兼容通知在重试前已变更，请人工核对');
    }
    const text = bytes && decode(bytes);
    if (!text) {
      return review(file, key, '兼容通知格式需人工核对');
    }
    const result = await replies.run({msgId:null, seq:0}, () =>
      rpc({op:'script_notify', source:'旧桥', key, text}));
    if (typeof result?.id !== 'string' || !/^N[1-9]\d*$/.test(result.id)) {
      throw Error('本地队列未确认');
    }
    const after = regular(file);
    if (!after) return;
    // 写入方可能尚未关闭旧文件。不能用初稿的回执删除修改后的数据。
    if (after.ino !== row.ino || after.size !== bytes.length || !bytes.equals(readFileSync(file))) {
      return review(file, key, '兼容通知已变更，请人工核对');
    }
    unlinkSync(file);
  }

  return async function drain() {
    if (busy) return;
    busy = true;
    try {
      const expected = owner();
      if (!expected) return;
      try {
        const row = regular(source);
        if (row) {
          const key = randomUUID();
          if (row.size > 8003) review(source,key,'兼容通知过长，请人工核对');
          else {
            // 认领与原文摘要同时落盘。首次提交后即使进程终止也能发现写方仍在改稿。
            const hash = digest(readFileSync(source));
            renameSync(source, join(dir, 'outbox-' + key + '-' + hash + '.ready'));
          }
        }
      } catch {
        log('兼容通知认领失败，保留原文件');
      }
      for (const name of readdirSync(dir)) {
        const match = ready.exec(name);
        if (!match) continue;
        if (owner() !== expected) return;
        try {
          await enqueue(join(dir, name), match[1],match[2]);
        } catch {
          log('兼容通知入队未确认，等待核对或重试', match[1]);
        }
      }
    } catch {
      log('兼容通知目录或主人校验失败');
    } finally {
      busy = false;
    }
  };
}
