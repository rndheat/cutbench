import type { ExportSettings, Rect, Rgb } from "@/lib/cutbench/types";
import { RATIOS } from "@/lib/cutbench/types";

export type PixelSource = {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  image: CanvasImageSource;
  bg: Rgb;
};

function ratioOf(settings: ExportSettings): { w: number; h: number } {
  if (settings.ratioId === "custom") {
    return {
      w: Math.max(1, Math.round(settings.customW)),
      h: Math.max(1, Math.round(settings.customH)),
    };
  }
  const preset = RATIOS.find((item) => item.id === settings.ratioId);
  if (!preset || preset.w === 0 || preset.h === 0) return { w: 0, h: 0 };
  return { w: preset.w, h: preset.h };
}

export function frameSize(
  srcW: number,
  srcH: number,
  ratioW: number,
  ratioH: number,
  longEdge: number,
): { w: number; h: number } {
  const cap = 8192;
  if (ratioW <= 0 || ratioH <= 0) {
    const edge = longEdge > 0 ? longEdge : Math.max(srcW, srcH);
    const scale = edge / Math.max(srcW, srcH);
    return limit(
      Math.max(1, Math.round(srcW * scale)),
      Math.max(1, Math.round(srcH * scale)),
      cap,
    );
  }
  const edge = longEdge > 0 ? longEdge : Math.max(srcW, srcH);
  if (ratioW >= ratioH) {
    return limit(edge, Math.max(1, Math.round((edge * ratioH) / ratioW)), cap);
  }
  return limit(Math.max(1, Math.round((edge * ratioW) / ratioH)), edge, cap);
}

function limit(w: number, h: number, cap: number): { w: number; h: number } {
  const scale = Math.min(1, cap / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
}

function distAt(
  data: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
  bg: Rgb,
): number {
  const i = (y * width + x) * 4;
  const dr = (data[i] ?? 0) - bg.r;
  const dg = (data[i + 1] ?? 0) - bg.g;
  const db = (data[i + 2] ?? 0) - bg.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

export function trimRect(
  source: PixelSource,
  rect: Rect,
  threshold: number,
): Rect {
  const x0 = Math.max(0, Math.round(rect.x));
  const y0 = Math.max(0, Math.round(rect.y));
  const x1 = Math.min(source.width, Math.round(rect.x + rect.w));
  const y1 = Math.min(source.height, Math.round(rect.y + rect.h));
  const stride = Math.max(1, Math.round(Math.max(rect.w, rect.h) / 400));
  let minX = x1;
  let minY = y1;
  let maxX = x0;
  let maxY = y0;
  for (let y = y0; y < y1; y += stride) {
    for (let x = x0; x < x1; x += stride) {
      if (distAt(source.data, source.width, x, y, source.bg) < threshold) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX <= minX || maxY <= minY) return rect;
  return {
    x: minX,
    y: minY,
    w: Math.min(source.width, maxX + stride) - minX,
    h: Math.min(source.height, maxY + stride) - minY,
  };
}

function rgbCss(bg: Rgb): string {
  return `rgb(${Math.round(bg.r)} ${Math.round(bg.g)} ${Math.round(bg.b)})`;
}

export function renderCut(
  source: PixelSource,
  rect: Rect,
  settings: ExportSettings,
  threshold: number,
): HTMLCanvasElement {
  const crop = settings.trim ? trimRect(source, rect, threshold) : rect;
  const ratio = ratioOf(settings);
  const size = frameSize(crop.w, crop.h, ratio.w, ratio.h, settings.longEdge);
  const canvas = document.createElement("canvas");
  canvas.width = size.w;
  canvas.height = size.h;
  const ctx = canvas.getContext("2d", { willReadFrequently: settings.knockout });
  if (!ctx) return canvas;

  const transparent = settings.padMode === "transparent" && settings.format === "png";
  if (!transparent) {
    ctx.fillStyle = settings.padMode === "color" ? settings.padColor : rgbCss(source.bg);
    ctx.fillRect(0, 0, size.w, size.h);
  }

  const margin = Math.max(0, Math.min(0.3, settings.frameMargin));
  const availW = size.w * (1 - margin * 2);
  const availH = size.h * (1 - margin * 2);
  let dw = availW;
  let dh = availH;
  if (settings.fit === "contain") {
    const scale = Math.min(availW / crop.w, availH / crop.h);
    dw = crop.w * scale;
    dh = crop.h * scale;
  } else if (settings.fit === "cover") {
    const scale = Math.max(availW / crop.w, availH / crop.h);
    dw = crop.w * scale;
    dh = crop.h * scale;
  }
  const dx = (size.w - dw) / 2;
  const dy = (size.h - dh) / 2;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source.image, crop.x, crop.y, crop.w, crop.h, dx, dy, dw, dh);

  if (settings.knockout && settings.format === "png") {
    const image = ctx.getImageData(0, 0, size.w, size.h);
    const pixels = image.data;
    const soft = Math.max(6, threshold * 0.45);
    for (let i = 0; i < pixels.length; i += 4) {
      const dr = (pixels[i] ?? 0) - source.bg.r;
      const dg = (pixels[i + 1] ?? 0) - source.bg.g;
      const db = (pixels[i + 2] ?? 0) - source.bg.b;
      const dist = Math.sqrt(dr * dr + dg * dg + db * db);
      if (dist <= threshold) pixels[i + 3] = 0;
      else if (dist < threshold + soft) {
        const alpha = (dist - threshold) / soft;
        pixels[i + 3] = Math.round((pixels[i + 3] ?? 255) * alpha);
      }
    }
    ctx.putImageData(image, 0, 0);
  }

  return canvas;
}

export function canvasToBlob(canvas: HTMLCanvasElement, settings: ExportSettings): Promise<Blob> {
  const type = settings.format === "jpeg" ? "image/jpeg" : "image/png";
  const quality = settings.format === "jpeg" ? settings.jpegQuality : undefined;
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error("이미지를 만들지 못했습니다."));
          return;
        }
        resolve(blob);
      },
      type,
      quality,
    );
  });
}

export function thumbUrl(image: CanvasImageSource, rect: Rect): string {
  const canvas = document.createElement("canvas");
  const edge = 96;
  const scale = edge / Math.max(rect.w, rect.h);
  canvas.width = Math.max(1, Math.round(rect.w * scale));
  canvas.height = Math.max(1, Math.round(rect.h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  ctx.drawImage(image, rect.x, rect.y, rect.w, rect.h, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.72);
}
