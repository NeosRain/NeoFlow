export type Point = { x: number; y: number };
export type Source = {
  project: string;
  model: string;
  serial: string;
  width: number;
  height: number;
  time: string;
  version: string;
};
export type Mark = { kind: "框选" | "圈选" | "箭头" | "文字"; start: Point; end: Point; text: string };

export function changeProject<T extends { projectId: string; id: string }>(
  project: string | null,
  shot: T | undefined,
  history: T[],
) {
  if (!shot || shot.projectId === project) return { shot, history };
  return { shot: undefined, history: [shot, ...history.filter((item) => item.id !== shot.id)].slice(0, 6) };
}

export function regionBounds(start: Point, end: Point, width: number, height: number) {
  const unit = Math.min(width, height);
  const radius = Math.max(1, Math.round(unit * 0.04));
  const thinX = Math.abs(end.x - start.x) < Math.max(4, unit * 0.012);
  const thinY = Math.abs(end.y - start.y) < Math.max(4, unit * 0.012);
  return {
    start: {
      x: thinX ? Math.max(0, start.x - 2 * radius) : start.x,
      y: thinY ? Math.max(0, start.y - radius) : start.y,
    },
    end: {
      x: thinX ? Math.min(width - 1, start.x + 2 * radius) : end.x,
      y: thinY ? Math.min(height - 1, start.y + radius) : end.y,
    },
  };
}

export function annotatedText(note: string, marks: Mark[]) {
  const regions = marks
    .filter((m) => m.kind === "框选")
    .map(
      ({ start: a, end: b, text }, i) =>
        "区域 " +
        (i + 1) +
        " [" +
        Math.min(a.x, b.x) +
        "," +
        Math.min(a.y, b.y) +
        " – " +
        Math.max(a.x, b.x) +
        "," +
        Math.max(a.y, b.y) +
        "] " +
        text,
    );
  return [...regions, note.trim()].filter(Boolean).join("\n");
}
export function point(
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  width: number,
  height: number,
  x: number,
  y: number,
) {
  const scale = (v: number, size: number, max: number) =>
    Math.min(max - 1, Math.max(0, Math.floor((v * max) / size)));
  return { x: scale(x - rect.left, rect.width, width), y: scale(y - rect.top, rect.height, height) };
}
export function feedback(source: Source, note: string) {
  return [
    [source.project, source.version].filter(Boolean).join(" · "),
    source.model + " (" + source.serial + ") · " + source.width + "×" + source.height + " · " + source.time,
    note.trim(),
  ]
    .filter(Boolean)
    .join("\n");
}

export function paint(canvas: HTMLCanvasElement, base: CanvasImageSource, marks: Mark[]) {
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(base, 0, 0);
  const unit = Math.max(2, Math.min(canvas.width, canvas.height) / 150);
  ctx.strokeStyle = ctx.fillStyle = "#ff453a";
  ctx.lineWidth = unit;
  ctx.lineCap = "round";
  ctx.font = "bold " + unit * 6 + "px sans-serif";
  ctx.shadowColor = "#fff";
  ctx.shadowBlur = unit / 2;
  let region = 0;
  for (const { start, end, kind, text } of marks) {
    const dx = end.x - start.x,
      dy = end.y - start.y;
    ctx.beginPath();
    if (kind === "框选") {
      const x = Math.min(start.x, end.x),
        y = Math.min(start.y, end.y);
      ctx.rect(start.x, start.y, dx, dy);
      ctx.save();
      ctx.font = "bold " + unit * 5 + "px sans-serif";
      const caption = ++region + " · " + text;
      const top = y > unit * 8 ? y - unit * 8 : y;
      const left = Math.min(x, canvas.width - unit * 40);
      const width = Math.min(canvas.width - left, ctx.measureText(caption).width + unit * 3);
      ctx.fillRect(left, top, width, unit * 8);
      ctx.fillStyle = "white";
      ctx.fillText(caption, left + unit, top + unit * 6, width - unit * 2);
      ctx.restore();
    } else if (kind === "圈选") {
      ctx.ellipse(start.x + dx / 2, start.y + dy / 2, Math.abs(dx / 2), Math.abs(dy / 2), 0, 0, Math.PI * 2);
    } else if (kind === "箭头") {
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      for (const angle of [-0.5, 0.5]) {
        const a = Math.atan2(dy, dx) + angle;
        ctx.moveTo(end.x, end.y);
        ctx.lineTo(end.x - unit * 5 * Math.cos(a), end.y - unit * 5 * Math.sin(a));
      }
    } else {
      ctx.fillText(text, start.x, Math.max(start.y, unit * 6), canvas.width - start.x);
    }
    ctx.stroke();
  }
}
