import { invoke } from "@tauri-apps/api/core";
import { ScrcpyOptions2_7, ScrcpyControlMessageSerializer, ScrcpyVideoCodecId } from "@yume-chan/scrcpy";
import { ReadableStream } from "@yume-chan/stream-extra";
import type { Point } from "./model/android";

type Size = { width: number; height: number };
function coords(p: Point, size: Size) {
  return { pointerX: p.x, pointerY: p.y, videoWidth: size.width, videoHeight: size.height };
}

export function controls() {
  const serializer = new ScrcpyControlMessageSerializer(new ScrcpyOptions2_7({ audio: false }));
  return {
    touch(phase: "down" | "move" | "up", button: number, p: Point, size: Size) {
      if (button !== 0) return;
      return serializer.injectTouch({
        ...coords(p, size),
        action: ({ down: 0, move: 2, up: 1 } as const)[phase],
        pointerId: 0n,
        pressure: phase === "up" ? 0 : 1,
        buttons: 0,
        actionButton: 0,
      });
    },
    scroll(delta: number, p: Point, size: Size) {
      return serializer.injectScroll({
        ...coords(p, size),
        scrollX: 0,
        scrollY: -Math.sign(delta),
        buttons: 0,
      });
    },
    paste(content: string) {
      const packet = serializer.setClipboard({ sequence: 0n, content, paste: true });
      return Array.isArray(packet) ? packet[0] : packet;
    },
    key(keyCode: 3 | 4 | 66 | 67) {
      return ([0, 1] as const).map((action) =>
        serializer.injectKeyCode({ action, keyCode, repeat: 0, metaState: 0 }),
      );
    },
    text(value: string) {
      return serializer.injectText(value);
    },
  };
}

// 串行切换，避免上一次连接晚于下一次启动。
let lifecycle = Promise.resolve();
export function mirror(
  target: { serial: string; transport: number },
  draw: (frame: VideoFrame) => void,
  failed: (reason: string) => void,
) {
  const id = crypto.randomUUID();
  const abort = new AbortController();
  const { signal } = abort;
  let opened = false;
  let timer: number | undefined;
  let decoder: import("@yume-chan/scrcpy-decoder-webcodecs").WebCodecsVideoDecoder | undefined;
  function stop() {
    if (signal.aborted) return;
    abort.abort();
    window.clearTimeout(timer);
    decoder?.dispose();
    lifecycle = lifecycle
      .then(async () => {
        if (opened) await invoke("android_stream_stop", { id });
      })
      .catch((e) => console.error("关闭投屏失败", e));
  }
  function fail(error: unknown) {
    if (signal.aborted) return;
    stop();
    failed(String(error));
  }
  async function play() {
    const { WebCodecsVideoDecoder } = await import("@yume-chan/scrcpy-decoder-webcodecs");
    if (signal.aborted) return;
    if (!WebCodecsVideoDecoder.isSupported) throw Error("当前环境不支持视频解码");
    await invoke("android_stream_start", { id, target });
    opened = true;
    if (signal.aborted) return;
    timer = window.setTimeout(() => fail("未收到首帧"), 8000);
    decoder = new WebCodecsVideoDecoder({
      codec: ScrcpyVideoCodecId.H264,
      renderer: {
        setSize() {
          /* 在对应帧到达时同步尺寸 */
        },
        draw(frame) {
          if (signal.aborted) return;
          window.clearTimeout(timer);
          draw(frame);
        },
      },
    });
    const media = new ScrcpyOptions2_7({ audio: false }).createMediaStreamTransformer();
    const source = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const chunk = await invoke<ArrayBuffer>("android_stream_read", { id });
        if (!signal.aborted) controller.enqueue(new Uint8Array(chunk));
      },
    });
    void source.pipeThrough(media).pipeTo(decoder.writable, { signal }).catch(fail);
  }
  lifecycle = lifecycle.then(play).catch(fail);
  let pending = Promise.resolve();
  const input = controls();
  function send(packet?: Uint8Array) {
    if (!packet || signal.aborted) return;
    pending = pending
      .then(async () => {
        if (!signal.aborted) await invoke("android_stream_write", { id, data: Array.from(packet) });
      })
      .catch(fail);
  }
  return {
    stop,
    touch(phase: "down" | "move" | "up", p: Point, size: Size) {
      send(input.touch(phase, 0, p, size));
    },
    scroll(delta: number, p: Point, size: Size) {
      send(input.scroll(delta, p, size));
    },
    paste(value: string) {
      send(input.paste(value));
    },
    key(code: 3 | 4 | 66 | 67) {
      input.key(code).forEach(send);
    },
    text(value: string) {
      send(input.text(value));
    },
  };
}
