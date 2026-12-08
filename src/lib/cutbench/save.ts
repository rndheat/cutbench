import JSZip from "jszip";
import { buildBasename, dedupeFilenames, fallbackName, safeToken } from "@/lib/cutbench/names";
import { canvasToBlob, renderCut, type PixelSource } from "@/lib/cutbench/render";
import type { Cut, ExportSettings, Rgb } from "@/lib/cutbench/types";

export type ExportFile = { name: string; blob: Blob };

export type ExportFolder = {
  folder: string;
  files: ExportFile[];
};

type DirHandle = {
  getDirectoryHandle: (name: string, opts: { create: boolean }) => Promise<DirHandle>;
  getFileHandle: (
    name: string,
    opts: { create: boolean },
  ) => Promise<{ createWritable: () => Promise<FileWritable> }>;
};

type FileWritable = {
  write: (data: Blob) => Promise<void>;
  close: () => Promise<void>;
};

type SaveProgress = (done: number, total: number) => void;

function extOf(settings: ExportSettings): string {
  return settings.format === "jpeg" ? "jpg" : "png";
}

export async function buildFolder(options: {
  sheetName: string;
  folderName: string;
  cuts: Cut[];
  source: PixelSource;
  settings: ExportSettings;
  names: string[];
  threshold: number;
  onProgress?: SaveProgress;
}): Promise<ExportFolder> {
  const included = options.cuts.filter((cut) => cut.included);
  const ext = extOf(options.settings);
  const rawNames = included.map((cut, index) => {
    const name = cut.name.trim() || fallbackName(index, options.names);
    const base = buildBasename({
      pattern: options.settings.pattern,
      index: options.settings.indexStart + index,
      pad: options.settings.indexPad,
      name,
      sheet: options.sheetName,
    });
    return `${base}.${ext}`;
  });
  const filenames = dedupeFilenames(rawNames);
  const files: ExportFile[] = [];
  const manifest: Array<{ file: string; name: string; x: number; y: number; w: number; h: number }> = [];

  for (let index = 0; index < included.length; index += 1) {
    const cut = included[index];
    if (!cut) continue;
    const canvas = renderCut(options.source, cut, options.settings, options.threshold);
    const blob = await canvasToBlob(canvas, options.settings);
    const filename = filenames[index] ?? `cut_${index}.${ext}`;
    files.push({ name: filename, blob });
    manifest.push({
      file: filename,
      name: cut.name.trim() || fallbackName(index, options.names),
      x: Math.round(cut.x),
      y: Math.round(cut.y),
      w: Math.round(cut.w),
      h: Math.round(cut.h),
    });
    options.onProgress?.(index + 1, included.length);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  if (options.settings.writeJson) {
    const payload = {
      app: "컷벤치",
      sheet: options.sheetName,
      source: { width: options.source.width, height: options.source.height },
      background: options.source.bg satisfies Rgb,
      cuts: manifest,
    };
    files.push({
      name: "cuts.json",
      blob: new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }),
    });
  }

  return {
    folder: safeToken(options.folderName, options.sheetName || "시트"),
    files,
  };
}

export async function zipFolders(folders: ExportFolder[], zipName: string): Promise<void> {
  const zip = new JSZip();
  for (const folder of folders) {
    const dir = zip.folder(folder.folder);
    if (!dir) continue;
    for (const file of folder.files) dir.file(file.name, file.blob);
  }
  const blob = await zip.generateAsync({ type: "blob" });
  downloadBlob(blob, zipName.endsWith(".zip") ? zipName : `${zipName}.zip`);
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function canPickDirectory(): boolean {
  return typeof window !== "undefined" && "showDirectoryPicker" in window;
}

export async function writeFolders(folders: ExportFolder[]): Promise<"ok" | "unsupported" | "aborted"> {
  const picker = (
    window as Window & {
      showDirectoryPicker?: (opts: { mode: "readwrite" }) => Promise<DirHandle>;
    }
  ).showDirectoryPicker;
  if (!picker) return "unsupported";
  try {
    const root = await picker({ mode: "readwrite" });
    for (const folder of folders) {
      const dir = await root.getDirectoryHandle(folder.folder, { create: true });
      for (const file of folder.files) {
        const handle = await dir.getFileHandle(file.name, { create: true });
        const writable = await handle.createWritable();
        await writable.write(file.blob);
        await writable.close();
      }
    }
    return "ok";
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return "aborted";
    throw error;
  }
}
