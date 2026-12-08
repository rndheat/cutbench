import type { Rect, Rgb } from "@/lib/cutbench/types";

export type DetectOptions = {
  threshold: number;
  padding: number;
  dropLabels: boolean;
};

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

export function estimateBackground(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): Rgb {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const band = Math.max(2, Math.round(Math.min(width, height) * 0.012));
  const step = Math.max(1, Math.round(Math.max(width, height) / 420));
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      if (x < band || y < band || x >= width - band || y >= height - band) {
        const i = (y * width + x) * 4;
        rs.push(data[i] ?? 0);
        gs.push(data[i + 1] ?? 0);
        bs.push(data[i + 2] ?? 0);
      }
    }
  }
  return { r: median(rs), g: median(gs), b: median(bs) };
}

export function samplePixel(
  data: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
): Rgb {
  const ix = Math.max(0, Math.min(width - 1, Math.round(x)));
  const iyMax = Math.floor(data.length / 4 / width) - 1;
  const iy = Math.max(0, Math.min(iyMax, Math.round(y)));
  const i = (iy * width + ix) * 4;
  return { r: data[i] ?? 0, g: data[i + 1] ?? 0, b: data[i + 2] ?? 0 };
}

function colorDist(data: Uint8ClampedArray, index: number, bg: Rgb): number {
  const dr = (data[index] ?? 0) - bg.r;
  const dg = (data[index + 1] ?? 0) - bg.g;
  const db = (data[index + 2] ?? 0) - bg.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function bridge(flags: boolean[], hole: number): boolean[] {
  const out = flags.slice();
  let i = 0;
  while (i < out.length) {
    if (out[i]) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < out.length && !out[j]) j += 1;
    const left = i > 0 && out[i - 1] === true;
    const right = j < out.length && out[j] === true;
    if (left && right && j - i <= hole) {
      for (let k = i; k < j; k += 1) out[k] = true;
    }
    i = j;
  }
  return out;
}

function runs(flags: boolean[]): Array<{ start: number; end: number }> {
  const found: Array<{ start: number; end: number }> = [];
  let start = -1;
  for (let i = 0; i < flags.length; i += 1) {
    if (flags[i] && start < 0) start = i;
    if (!flags[i] && start >= 0) {
      found.push({ start, end: i });
      start = -1;
    }
  }
  if (start >= 0) found.push({ start, end: flags.length });
  return found;
}

export function clampRect(rect: Rect, width: number, height: number): Rect {
  const x = Math.max(0, Math.min(width - 1, Math.round(rect.x)));
  const y = Math.max(0, Math.min(height - 1, Math.round(rect.y)));
  const right = Math.max(x + 1, Math.min(width, Math.round(rect.x + rect.w)));
  const bottom = Math.max(y + 1, Math.min(height, Math.round(rect.y + rect.h)));
  return { x, y, w: right - x, h: bottom - y };
}

export function clampMove(rect: Rect, width: number, height: number): Rect {
  const w = Math.max(8, Math.min(rect.w, width));
  const h = Math.max(8, Math.min(rect.h, height));
  return {
    x: Math.max(0, Math.min(width - w, Math.round(rect.x))),
    y: Math.max(0, Math.min(height - h, Math.round(rect.y))),
    w: Math.round(w),
    h: Math.round(h),
  };
}

export function detectRegions(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  bg: Rgb,
  options: DetectOptions,
): Rect[] {
  const step = Math.max(1, Math.round(Math.max(width, height) / 700));
  const cols = Math.ceil(width / step);
  const rowCount = Math.ceil(height / step);
  const hot = new Uint8Array(cols * rowCount);

  for (let ry = 0; ry < rowCount; ry += 1) {
    const sy = Math.min(height - 1, ry * step);
    for (let rx = 0; rx < cols; rx += 1) {
      const sx = Math.min(width - 1, rx * step);
      if (colorDist(data, (sy * width + sx) * 4, bg) >= options.threshold) hot[ry * cols + rx] = 1;
    }
  }

  const rowFlags: boolean[] = [];
  const rowMin = Math.max(2, cols * 0.008);
  for (let ry = 0; ry < rowCount; ry += 1) {
    let count = 0;
    const offset = ry * cols;
    for (let rx = 0; rx < cols; rx += 1) count += hot[offset + rx] ?? 0;
    rowFlags.push(count >= rowMin);
  }

  const rowRuns = runs(bridge(rowFlags, 2));
  if (rowRuns.length === 0) return [];

  const bands = rowRuns.map((run) => ({
    y: run.start * step,
    h: (run.end - run.start) * step,
  }));
  const tallest = Math.max(...bands.map((band) => band.h));
  const kept = bands.filter((band) => {
    if (band.h < step * 2) return false;
    if (!options.dropLabels) return true;
    const short = band.h < tallest * 0.18 && band.h < height * 0.08;
    return !short;
  });

  const rects: Rect[] = [];
  const minColPx = Math.max(20, width * 0.012);

  for (const band of kept) {
    const y0 = Math.max(0, band.y);
    const y1 = Math.min(height, band.y + band.h);
    const flags: boolean[] = [];
    const sampleRows = Math.max(1, Math.round((y1 - y0) / step));
    const colMin = Math.max(2, sampleRows * 0.04);
    for (let rx = 0; rx < cols; rx += 1) {
      let count = 0;
      const x = Math.min(width - 1, rx * step);
      for (let sy = y0; sy < y1; sy += step) {
        if (colorDist(data, (sy * width + x) * 4, bg) >= options.threshold) count += 1;
      }
      flags.push(count >= colMin);
    }
    const colRuns = runs(bridge(flags, 2)).filter(
      (run) => (run.end - run.start) * step >= minColPx,
    );
    for (const run of colRuns) {
      const rect = clampRect(
        {
          x: run.start * step - step,
          y: y0 - step,
          w: (run.end - run.start) * step + step * 2,
          h: y1 - y0 + step * 2,
        },
        width,
        height,
      );
      const padded = clampRect(
        {
          x: rect.x - options.padding,
          y: rect.y - options.padding,
          w: rect.w + options.padding * 2,
          h: rect.h + options.padding * 2,
        },
        width,
        height,
      );
      if (padded.w >= 8 && padded.h >= 8) rects.push(padded);
    }
  }

  return rects;
}

export function gridRects(
  width: number,
  height: number,
  rows: number,
  cols: number,
  marginRatio: number,
  gutterRatio: number,
): Rect[] {
  const safeRows = Math.max(1, Math.min(12, Math.round(rows)));
  const safeCols = Math.max(1, Math.min(12, Math.round(cols)));
  const marginX = width * marginRatio;
  const marginY = height * marginRatio;
  const gutterX = width * gutterRatio;
  const gutterY = height * gutterRatio;
  const cellW = (width - marginX * 2 - gutterX * (safeCols - 1)) / safeCols;
  const cellH = (height - marginY * 2 - gutterY * (safeRows - 1)) / safeRows;
  if (cellW < 4 || cellH < 4) return [];
  const rects: Rect[] = [];
  for (let row = 0; row < safeRows; row += 1) {
    for (let col = 0; col < safeCols; col += 1) {
      rects.push(
        clampRect(
          {
            x: marginX + col * (cellW + gutterX),
            y: marginY + row * (cellH + gutterY),
            w: cellW,
            h: cellH,
          },
          width,
          height,
        ),
      );
    }
  }
  return rects;
}

export function clusterRows<T extends Rect>(items: T[]): T[][] {
  const sorted = items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => a.item.y - b.item.y || a.item.x - b.item.x);
  const groups: Array<{ items: typeof sorted; y: number; bottom: number }> = [];
  for (const entry of sorted) {
    const rect = entry.item;
    const mid = rect.y + rect.h / 2;
    const group = groups.find((candidate) => {
      const overlap =
        Math.min(candidate.bottom, rect.y + rect.h) - Math.max(candidate.y, rect.y);
      const band = candidate.bottom - candidate.y;
      return (
        overlap > 0.35 * Math.min(band, rect.h) ||
        Math.abs(mid - (candidate.y + band / 2)) < 0.4 * Math.min(band, rect.h)
      );
    });
    if (!group) {
      groups.push({ items: [entry], y: rect.y, bottom: rect.y + rect.h });
      continue;
    }
    group.items.push(entry);
    group.y = Math.min(group.y, rect.y);
    group.bottom = Math.max(group.bottom, rect.y + rect.h);
  }
  return groups.map((group) =>
    group.items.sort((a, b) => a.item.x - b.item.x).map((entry) => entry.item),
  );
}
