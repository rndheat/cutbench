import type { Rect } from "@/lib/cutbench/types";

export type PinScale = 2 | 4;

export function cropCutBlob(image: CanvasImageSource, rect: Rect): Promise<Blob> {
  const width = Math.max(1, Math.round(rect.w));
  const height = Math.max(1, Math.round(rect.h));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.reject(new Error("컷을 그리지 못했습니다."));
  ctx.drawImage(image, rect.x, rect.y, rect.w, rect.h, 0, 0, width, height);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("컷 PNG를 만들지 못했습니다."));
    }, "image/png");
  });
}

export function pinokioRoot(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "");
  if (!trimmed) throw new Error("Pinokio 주소를 입력하세요.");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Pinokio 주소가 올바르지 않습니다.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("http 주소만 사용할 수 있습니다.");
  }
  return parsed.origin;
}

type DesktopBridge = {
  ping: (url: string) => Promise<{ url: string }>;
  enhance: (payload: {
    url: string;
    bytes: Uint8Array;
    scale: PinScale;
    creativity: number;
    maxSide: number;
  }) => Promise<Uint8Array>;
};

function desktopBridge(): DesktopBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as Window & { cutbench?: DesktopBridge }).cutbench;
  if (!bridge || typeof bridge.enhance !== "function" || typeof bridge.ping !== "function") return null;
  return bridge;
}

function webBlockedReason(): string | null {
  if (typeof window === "undefined" || desktopBridge()) return null;
  const localPage = location.hostname === "localhost" || location.hostname === "127.0.0.1";
  if (location.protocol === "https:" && !localPage) {
    return "이 웹 화면은 내 PC의 Pinokio에 연결할 수 없습니다. 같은 컴퓨터에서 데스크톱 컷벤치를 켜세요. Pinokio 창에 나온 주소가 7860이 아니면 그 주소를 넣으세요.";
  }
  return null;
}

export async function pingPinokio(url: string): Promise<string> {
  const bridge = desktopBridge();
  if (bridge) {
    const found = await bridge.ping(url);
    return found.url;
  }
  const blocked = webBlockedReason();
  if (blocked) throw new Error(blocked);
  const root = pinokioRoot(url);
  const response = await fetch(`${root}/gradio_api/info`);
  if (!response.ok) throw new Error(`Pinokio 응답 ${response.status}`);
  const info = (await response.json()) as { named_endpoints?: Record<string, unknown> };
  if (!info.named_endpoints || !("/enhance" in info.named_endpoints)) {
    throw new Error("이 주소는 ImageSR Studio의 /enhance가 아닙니다.");
  }
  return root;
}

export async function enhanceCut(options: {
  url: string;
  blob: Blob;
  scale: PinScale;
  creativity: number;
  maxSide: number;
}): Promise<Blob> {
  const bridge = desktopBridge();
  if (bridge) {
    const bytes = new Uint8Array(await options.blob.arrayBuffer());
    const output = await bridge.enhance({
      url: options.url,
      bytes,
      scale: options.scale,
      creativity: options.creativity,
      maxSide: options.maxSide,
    });
    const data = output instanceof Uint8Array ? output : new Uint8Array(output);
    return new Blob([data], { type: "image/png" });
  }
  const blocked = webBlockedReason();
  if (blocked) throw new Error(blocked);
  const root = pinokioRoot(options.url);
  const form = new FormData();
  form.append("files", options.blob, "cut.png");
  const uploaded = await fetch(`${root}/gradio_api/upload`, { method: "POST", body: form });
  if (!uploaded.ok) throw new Error(`이미지 전송 실패 (${uploaded.status})`);
  const paths = (await uploaded.json()) as unknown;
  const filePath = firstUploadPath(paths);
  if (!filePath) throw new Error("Pinokio가 파일을 받지 않았습니다.");

  const creativity = Math.max(0, Math.min(8, Math.round(options.creativity)));
  const maxSide = Math.max(0, Math.round(options.maxSide));
  const called = await fetch(`${root}/gradio_api/call/enhance`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      data: [
        { path: filePath, meta: { _type: "gradio.FileData" } },
        options.scale,
        creativity,
        maxSide,
      ],
    }),
  });
  if (!called.ok) throw new Error(`업스케일 요청 실패 (${called.status})`);
  const ticket = (await called.json()) as { event_id?: string };
  if (!ticket.event_id) throw new Error("Pinokio 작업 번호가 없습니다.");

  const payload = await readEnhanceResult(`${root}/gradio_api/call/enhance/${ticket.event_id}`);
  const imageUrl = resolvePinokioUrl(root, pickUpscaledUrl(payload));
  const image = await fetch(imageUrl);
  if (!image.ok) throw new Error(`결과 이미지를 받지 못했습니다 (${image.status})`);
  return image.blob();
}

export function pickUpscaledUrl(payload: unknown): string {
  const urls: string[] = [];
  collectUrls(payload, urls);
  const image = urls.filter((url) => !url.endsWith(".json"));
  const picked = image.at(-1);
  if (!picked) throw new Error("업스케일 결과 주소가 없습니다.");
  return picked;
}

function firstUploadPath(body: unknown): string {
  if (!Array.isArray(body)) return "";
  const first = body[0];
  if (typeof first === "string") return first;
  if (first && typeof first === "object" && typeof (first as { path?: unknown }).path === "string") {
    return (first as { path: string }).path;
  }
  return "";
}

function collectUrls(node: unknown, out: string[]) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) collectUrls(item, out);
    return;
  }
  const record = node as Record<string, unknown>;
  if (typeof record.url === "string") out.push(record.url);
  else if (
    typeof record.path === "string" &&
    (record.path.startsWith("/") || record.path.startsWith("http"))
  ) {
    out.push(record.path);
  }
  for (const value of Object.values(record)) collectUrls(value, out);
}

function resolvePinokioUrl(root: string, url: string): string {
  if (url.startsWith("http://") || url.startsWith("https://")) return url;
  if (url.startsWith("/")) return `${root}${url}`;
  return `${root}/${url}`;
}

async function readEnhanceResult(url: string): Promise<unknown> {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`결과 대기 실패 (${response.status})`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    for (const block of blocks) {
      let event = "";
      const dataLines: string[] = [];
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      if (!event || dataLines.length === 0) continue;
      const raw = dataLines.join("");
      if (event === "error") throw new Error(cleanPinokioError(raw));
      if (event === "complete") return JSON.parse(raw) as unknown;
    }
  }
  throw new Error("Pinokio 응답이 중간에 끊겼습니다. Studio가 켜져 있는지 확인하세요.");
}

function cleanPinokioError(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { message?: string; error?: string };
    return parsed.message || parsed.error || "Pinokio 오류";
  } catch {
    return raw.replace(/^"+|"+$/g, "") || "Pinokio 오류";
  }
}
