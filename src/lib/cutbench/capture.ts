type CaptureBridge = {
  capture?: () => Promise<Uint8Array>;
  onCaptured?: (callback: (bytes: Uint8Array) => void) => () => void;
};

function bridge(): CaptureBridge | null {
  if (typeof window === "undefined") return null;
  return (window as Window & { cutbench?: CaptureBridge }).cutbench ?? null;
}

export function hasDesktopCapture(): boolean {
  return typeof bridge()?.onCaptured === "function";
}

export function captureName(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `캡처_${stamp}.png`;
}

function asFile(bytes: Uint8Array): File {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return new File([data], captureName(), { type: "image/png" });
}

export async function captureScreenFile(): Promise<File> {
  const desktop = bridge()?.capture;
  if (desktop) return asFile(await desktop());
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new Error("이 화면에서는 화면 캡처를 지원하지 않습니다.");
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  } catch (error) {
    if (error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "AbortError")) {
      throw new Error("화면 캡처를 취소했습니다.");
    }
    throw error;
  }
  const video = document.createElement("video");
  video.srcObject = stream;
  video.muted = true;
  await video.play();
  if (video.videoWidth === 0) {
    await new Promise<void>((resolve) => {
      video.onloadedmetadata = () => resolve();
    });
  }
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth || 1;
  canvas.height = video.videoHeight || 1;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    stream.getTracks().forEach((track) => track.stop());
    throw new Error("캡처 화면을 그리지 못했습니다.");
  }
  ctx.drawImage(video, 0, 0);
  stream.getTracks().forEach((track) => track.stop());
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("캡처 이미지를 만들지 못했습니다.");
  return new File([blob], captureName(), { type: "image/png" });
}

export function listenDesktopCapture(onFile: (file: File) => void): () => void {
  const listen = bridge()?.onCaptured;
  if (!listen) return () => {};
  return listen((bytes) => onFile(asFile(bytes)));
}
