type Page = Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;

/**
 * 定时读取，窗口看不见时停下，重新看见时立即读一次。
 * read 返回下次间隔的毫秒数，不返回则不再定时。返回停止函数。
 */
export function poll(read: () => Promise<number | undefined>, page: Page = document) {
  let active = true;
  let waiting = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function tick() {
    timer = undefined;
    if (page.hidden) {
      waiting = true;
      return;
    }
    waiting = false;
    const delay = await read();
    if (active && delay !== undefined) timer = setTimeout(tick, delay);
  }
  function changed() {
    if (page.hidden || (!waiting && timer === undefined)) return;
    clearTimeout(timer);
    void tick();
  }
  page.addEventListener("visibilitychange", changed);
  void tick();
  return () => {
    active = false;
    clearTimeout(timer);
    page.removeEventListener("visibilitychange", changed);
  };
}
