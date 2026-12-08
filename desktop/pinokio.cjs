const http = require("http");
const https = require("https");

function request(url, { method = "GET", headers = {}, body = null, timeout = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith("https:") ? https : http;
    const req = lib.request(url, { method, headers, timeout }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks) });
      });
    });
    req.on("error", (error) => reject(error));
    req.on("timeout", () => {
      req.destroy(new Error("Pinokio 응답 시간이 너무 깁니다."));
    });
    if (body) req.end(body);
    else req.end();
  });
}

function originOf(url) {
  const parsed = new URL(url.trim());
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("http 주소만 사용할 수 있습니다.");
  }
  return parsed.origin;
}

async function hasEnhance(origin) {
  for (const path of ["/gradio_api/info", "/info"]) {
    try {
      const res = await request(`${origin}${path}`, { timeout: 2500 });
      if (res.status !== 200) continue;
      if (res.body.toString("utf8").includes("enhance")) return true;
    } catch {
      // try the next path or port
    }
  }
  return false;
}

async function findStudio(url) {
  const origin = originOf(url);
  if (await hasEnhance(origin)) return origin;
  const parsed = new URL(origin);
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error("ImageSR Studio가 이 주소에서 응답하지 않습니다.");
  }
  for (let port = 7860; port <= 7870; port += 1) {
    const candidate = `${parsed.protocol}//${parsed.hostname}:${port}`;
    if (candidate === origin) continue;
    if (await hasEnhance(candidate)) return candidate;
  }
  throw new Error("Pinokio Studio가 꺼져 있습니다. Start 후 창에 나온 주소를 넣으세요.");
}

function firstPath(body) {
  let parsed;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    return "";
  }
  if (!Array.isArray(parsed)) return "";
  const first = parsed[0];
  if (typeof first === "string") return first;
  if (first && typeof first === "object" && typeof first.path === "string") return first.path;
  return "";
}

function collectUrls(node, out) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) collectUrls(item, out);
    return;
  }
  if (typeof node.url === "string") out.push(node.url);
  else if (typeof node.path === "string" && (node.path.startsWith("/") || node.path.startsWith("http"))) {
    out.push(node.path);
  }
  for (const value of Object.values(node)) collectUrls(value, out);
}

function upscaledUrl(payload, root) {
  const urls = [];
  collectUrls(payload, urls);
  const picked = urls.filter((item) => !item.endsWith(".json")).at(-1);
  if (!picked) throw new Error("업스케일 결과 주소가 없습니다.");
  if (picked.startsWith("http://") || picked.startsWith("https://")) return picked;
  if (picked.startsWith("/")) return `${root}${picked}`;
  return `${root}/${picked}`;
}

function parseSse(buffer) {
  let event = "";
  for (const block of buffer.toString("utf8").split("\n\n")) {
    const dataLines = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (event !== "complete" && event !== "error") continue;
    const raw = dataLines.join("");
    if (!raw) continue;
    if (event === "error") {
      try {
        const parsed = JSON.parse(raw);
        throw new Error(parsed.message || parsed.error || "Pinokio 오류");
      } catch (error) {
        if (error instanceof SyntaxError) throw new Error(raw || "Pinokio 오류");
        throw error;
      }
    }
    return JSON.parse(raw);
  }
  throw new Error("Pinokio가 결과를 끝내지 못했습니다.");
}

async function enhance({ url, bytes, scale, creativity, maxSide }) {
  const root = await findStudio(url);
  const file = Buffer.from(bytes);
  const boundary = `----cutbench${Date.now()}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="cut.png"\r\nContent-Type: image/png\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const body = Buffer.concat([head, file, tail]);
  const uploaded = await request(`${root}/gradio_api/upload`, {
    method: "POST",
    headers: {
      "Content-Type": `multipart/form-data; boundary=${boundary}`,
      "Content-Length": body.length,
    },
    body,
    timeout: 120000,
  });
  if (uploaded.status < 200 || uploaded.status >= 300) {
    throw new Error(`이미지 전송 실패 (${uploaded.status})`);
  }
  const filePath = firstPath(uploaded.body);
  if (!filePath) throw new Error("Pinokio가 파일을 받지 않았습니다.");
  const payload = Buffer.from(
    JSON.stringify({
      data: [
        { path: filePath, meta: { _type: "gradio.FileData" } },
        scale,
        Math.max(0, Math.min(8, Math.round(creativity))),
        Math.max(0, Math.round(maxSide || 0)),
      ],
    }),
  );
  const called = await request(`${root}/gradio_api/call/enhance`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Content-Length": payload.length,
    },
    body: payload,
    timeout: 20000,
  });
  if (called.status < 200 || called.status >= 300) {
    throw new Error(`업스케일 요청 실패 (${called.status})`);
  }
  const ticket = JSON.parse(called.body.toString("utf8"));
  if (!ticket.event_id) throw new Error("Pinokio 작업 번호가 없습니다.");
  const result = await request(`${root}/gradio_api/call/enhance/${ticket.event_id}`, {
    timeout: 900000,
  });
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`결과 대기 실패 (${result.status})`);
  }
  const imageUrl = upscaledUrl(parseSse(result.body), root);
  const image = await request(imageUrl, { timeout: 120000 });
  if (image.status < 200 || image.status >= 300) {
    throw new Error(`결과 이미지를 받지 못했습니다 (${image.status})`);
  }
  return image.body;
}

module.exports = { findStudio, enhance };
