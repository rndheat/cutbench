import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Camera,
  Crop,
  Download,
  Eye,
  EyeOff,
  FolderPlus,
  ImagePlus,
  Pipette,
  Trash2,
  Undo2,
} from "lucide-react";
import { toast, Toaster } from "sonner";
import { Stage } from "@/components/cutbench/stage";
import { clampMove, clampRect, clusterRows, detectRegions, estimateBackground, gridRects, samplePixel } from "@/lib/cutbench/detect";
import { applyNames, buildBasename, fallbackName, type NameMode } from "@/lib/cutbench/names";
import { captureScreenFile, hasDesktopCapture, listenDesktopCapture } from "@/lib/cutbench/capture";
import { cropCutBlob, enhanceCut, pingPinokio, type PinScale } from "@/lib/cutbench/pinokio";
import { canvasToBlob, renderCut, thumbUrl, type PixelSource } from "@/lib/cutbench/render";
import { buildFolder, canPickDirectory, downloadBlob, writeFolders, zipFolders } from "@/lib/cutbench/save";
import {
  BUILTIN_SCHEMES,
  DEFAULT_DETECT,
  DEFAULT_EXPORT,
  LONG_EDGES,
  NAME_LIBRARY,
  RATIOS,
  uid,
  type Cut,
  type DetectSettings,
  type ExportSettings,
  type FilePattern,
  type NameScheme,
  type Rect,
  type Rgb,
  type SheetDoc,
} from "@/lib/cutbench/types";
import { cn } from "@/lib/utils";

const STORE_KEY = "cutbench.settings.v1";
const DEFAULT_NAMES = ["정면", "좌", "우", "뒤", "밑면", "윗면"];
const SAMPLE_URL = `${import.meta.env.BASE_URL}samples/hair-sheet.png`;

type Pixels = { data: Uint8ClampedArray; image: HTMLImageElement };
type GridSettings = { rows: number; cols: number; margin: number; gutter: number };
type Tab = "sheet" | "names" | "cuts";

type Stored = {
  detect: DetectSettings;
  exportSettings: ExportSettings;
  nameList: string[];
  nameMode: NameMode;
  detailPrefix: string;
  customSchemes: NameScheme[];
  grid: GridSettings;
  pinokioUrl?: string;
  pinScale?: PinScale;
  pinCreativity?: number;
  pinMaxSide?: number;
};

const fieldClass =
  "h-11 w-full rounded-md border border-line bg-bg px-3 text-sm text-fg outline-none";

function cloneCuts(cuts: Cut[]): Cut[] {
  return cuts.map((cut) => ({ ...cut }));
}

function readStore(): Stored | null {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Stored;
  } catch {
    return null;
  }
}

function sheetBaseName(filename: string): string {
  return filename.replace(/\.[^.]+$/, "").trim() || "시트";
}

async function decodeSheet(url: string): Promise<{
  width: number;
  height: number;
  data: Uint8ClampedArray;
  image: HTMLImageElement;
  bg: Rgb;
}> {
  const image = new Image();
  image.decoding = "async";
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("이미지를 열 수 없습니다."));
    image.src = url;
  });
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("이미지를 읽지 못했습니다.");
  ctx.drawImage(image, 0, 0);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return {
    width: canvas.width,
    height: canvas.height,
    data: imageData.data,
    image,
    bg: estimateBackground(imageData.data, canvas.width, canvas.height),
  };
}

export function CutBench() {
  const [sheets, setSheets] = useState<SheetDoc[]>([]);
  const [activeId, setActiveId] = useState("");
  const [detect, setDetect] = useState<DetectSettings>(DEFAULT_DETECT);
  const [exportSettings, setExportSettings] = useState<ExportSettings>(DEFAULT_EXPORT);
  const [nameList, setNameList] = useState<string[]>(DEFAULT_NAMES);
  const [nameMode, setNameMode] = useState<NameMode>("auto");
  const [detailPrefix, setDetailPrefix] = useState("디테일");
  const [customSchemes, setCustomSchemes] = useState<NameScheme[]>([]);
  const [grid, setGrid] = useState<GridSettings>({ rows: 2, cols: 4, margin: 2, gutter: 2 });
  const [draftName, setDraftName] = useState("");
  const [schemeLabel, setSchemeLabel] = useState("");
  const [folderOverride, setFolderOverride] = useState("");
  const [pinokioUrl, setPinokioUrl] = useState("http://127.0.0.1:7860");
  const [pinScale, setPinScale] = useState<PinScale>(2);
  const [pinCreativity, setPinCreativity] = useState(4);
  const [pinMaxSide, setPinMaxSide] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tool, setTool] = useState<"edit" | "pick">("edit");
  const [tab, setTab] = useState<Tab>("sheet");
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [dirOk, setDirOk] = useState(false);
  const [undoCount, setUndoCount] = useState(0);
  const [ready, setReady] = useState(false);

  const pixels = useRef(new Map<string, Pixels>());
  const sheetsRef = useRef(sheets);
  const activeIdRef = useRef(activeId);
  const past = useRef(new Map<string, Cut[][]>());
  const before = useRef<Cut[] | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const ingestRef = useRef<(files: File[]) => Promise<void>>(async () => {});
  const captureRef = useRef<() => void>(() => {});
  const live = useRef({ detect, nameList, nameMode, detailPrefix });
  sheetsRef.current = sheets;
  activeIdRef.current = activeId;
  live.current = { detect, nameList, nameMode, detailPrefix };

  const active = sheets.find((sheet) => sheet.id === activeId) ?? null;
  const selected = active?.cuts.find((cut) => cut.id === selectedId) ?? null;

  function remember(next: SheetDoc[]) {
    sheetsRef.current = next;
    setSheets(next);
  }

  function patchActive(update: (sheet: SheetDoc) => SheetDoc) {
    const id = activeIdRef.current;
    remember(sheetsRef.current.map((sheet) => (sheet.id === id ? update(sheet) : sheet)));
  }

  function pushPast(id: string, cuts: Cut[]) {
    const stack = past.current.get(id) ?? [];
    stack.push(cloneCuts(cuts));
    if (stack.length > 40) stack.shift();
    past.current.set(id, stack);
    setUndoCount(stack.length);
  }

  function cutsFrom(rects: Rect[], sheetCuts: Cut[]): Cut[] {
    const blank = rects.map((rect) => ({
      ...rect,
      id: uid("cut"),
      name: "",
      included: true,
    }));
    const mode = live.current;
    return applyNames(blank.length ? blank : sheetCuts, mode.nameList, mode.nameMode, mode.detailPrefix);
  }

  function nameCuts(cuts: Cut[]): Cut[] {
    const ordered = clusterRows(cuts).flat();
    return applyNames(ordered, live.current.nameList, live.current.nameMode, live.current.detailPrefix);
  }

  async function addSheet(url: string, name: string, revoke: boolean, isAlive: () => boolean = () => true) {
    const decoded = await decodeSheet(url);
    if (!isAlive()) {
      if (revoke) URL.revokeObjectURL(url);
      return;
    }
    const id = uid("sheet");
    pixels.current.set(id, { data: decoded.data, image: decoded.image });
    const rects = detectRegions(
      decoded.data,
      decoded.width,
      decoded.height,
      decoded.bg,
      live.current.detect,
    );
    const cuts = cutsFrom(rects, []);
    const sheet: SheetDoc = {
      id,
      name,
      url,
      width: decoded.width,
      height: decoded.height,
      cuts,
      bg: decoded.bg,
      revoke,
    };
    const next = [...sheetsRef.current, sheet];
    remember(next);
    activeIdRef.current = id;
    setActiveId(id);
    setSelectedId(null);
    if (rects.length === 0) toast.error("영역을 찾지 못했습니다. 감도를 바꾸거나 격자로 나눠 보세요.");
    else toast.success(`${rects.length}개 컷 · 이름은 자동으로 붙였습니다`);
  }

  useEffect(() => {
    const stored = readStore();
    if (stored?.detect) setDetect({ ...DEFAULT_DETECT, ...stored.detect });
    if (stored?.exportSettings) setExportSettings({ ...DEFAULT_EXPORT, ...stored.exportSettings });
    if (stored?.nameList?.length) setNameList(stored.nameList);
    if (stored?.nameMode) setNameMode(stored.nameMode);
    if (stored?.detailPrefix) setDetailPrefix(stored.detailPrefix);
    if (stored?.customSchemes) setCustomSchemes(stored.customSchemes);
    if (stored?.grid) setGrid(stored.grid);
    if (stored?.pinokioUrl) setPinokioUrl(stored.pinokioUrl);
    if (stored?.pinScale === 2 || stored?.pinScale === 4) setPinScale(stored.pinScale);
    if (typeof stored?.pinCreativity === "number") setPinCreativity(stored.pinCreativity);
    if (typeof stored?.pinMaxSide === "number") setPinMaxSide(stored.pinMaxSide);
    if (stored) {
      live.current = {
        detect: { ...DEFAULT_DETECT, ...stored.detect },
        nameList: stored.nameList?.length ? stored.nameList : DEFAULT_NAMES,
        nameMode: stored.nameMode || "auto",
        detailPrefix: stored.detailPrefix || "디테일",
      };
    }
    setDirOk(canPickDirectory());
    setReady(true);
    const token = { alive: true };
    void addSheet(SAMPLE_URL, "헤어_턴어라운드", false, () => token.alive).catch(
      (error: unknown) => {
        if (!token.alive) return;
        toast.error(error instanceof Error ? error.message : "샘플을 열지 못했습니다.");
      },
    );
    return () => {
      token.alive = false;
    };
    // Sample load runs once. addSheet reads the latest refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => {
      const payload: Stored = {
        detect,
        exportSettings,
        nameList,
        nameMode,
        detailPrefix,
        customSchemes,
        grid,
        pinokioUrl,
        pinScale,
        pinCreativity,
        pinMaxSide,
      };
      localStorage.setItem(STORE_KEY, JSON.stringify(payload));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [ready, detect, exportSettings, nameList, nameMode, detailPrefix, customSchemes, grid, pinokioUrl, pinScale, pinCreativity, pinMaxSide]);

  useEffect(() => {
    return listenDesktopCapture((file) => {
      void ingestRef.current([file]);
    });
  }, []);

  useEffect(() => {
    const onDragOver = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      setDragOver(true);
    };
    const onDrop = (event: DragEvent) => {
      if (!event.dataTransfer?.files?.length) return;
      event.preventDefault();
      setDragOver(false);
      void ingest(event.dataTransfer.files);
    };
    const onDragEnd = () => setDragOver(false);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    window.addEventListener("dragend", onDragEnd);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("dragend", onDragEnd);
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    const pix = pixels.current.get(active.id);
    if (!pix) return;
    const cuts = active.cuts;
    const timer = window.setTimeout(() => {
      const next: Record<string, string> = {};
      for (const cut of cuts) next[cut.id] = thumbUrl(pix.image, cut);
      setThumbs((prev) => ({ ...prev, ...next }));
    }, 160);
    return () => window.clearTimeout(timer);
  }, [active]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && event.key === "F12") {
        event.preventDefault();
        if (!hasDesktopCapture()) captureRef.current();
        return;
      }
      const target = event.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !event.shiftKey) {
        event.preventDefault();
        undo();
        return;
      }
      if (typing) return;
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        removeSelected();
        return;
      }
      const step = event.shiftKey ? 10 : 1;
      if (event.key === "ArrowLeft") nudge(-step, 0, event);
      if (event.key === "ArrowRight") nudge(step, 0, event);
      if (event.key === "ArrowUp") nudge(0, -step, event);
      if (event.key === "ArrowDown") nudge(0, step, event);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  async function ingest(list: FileList | File[]) {
    const files = [...list].filter((file) => file.type.startsWith("image/"));
    if (files.length === 0) {
      toast.error("PNG, JPG, WEBP 이미지만 열 수 있습니다.");
      return;
    }
    for (const file of files) {
      try {
        await addSheet(URL.createObjectURL(file), sheetBaseName(file.name), true);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "이미지를 열지 못했습니다.");
      }
    }
  }

  async function captureToSheet() {
    try {
      const file = await captureScreenFile();
      await ingest([file]);
    } catch (error) {
      const message = error instanceof Error ? error.message : "화면을 캡처하지 못했습니다.";
      if (message === "화면 캡처를 취소했습니다.") {
        toast.message(message);
        return;
      }
      toast.error(message);
    }
  }

  ingestRef.current = ingest;
  captureRef.current = () => {
    void captureToSheet();
  };

  function undo() {
    const id = activeIdRef.current;
    const stack = past.current.get(id);
    const prev = stack?.pop();
    if (!prev) return;
    setUndoCount(stack?.length ?? 0);
    patchActive((sheet) => ({ ...sheet, cuts: prev }));
  }

  function nudge(dx: number, dy: number, event: KeyboardEvent) {
    const sheet = sheetsRef.current.find((item) => item.id === activeIdRef.current);
    if (!sheet || !selectedId) return;
    const cut = sheet.cuts.find((item) => item.id === selectedId);
    if (!cut) return;
    event.preventDefault();
    pushPast(sheet.id, sheet.cuts);
    patchActive((current) => ({
      ...current,
      cuts: current.cuts.map((item) =>
        item.id === cut.id
          ? { ...item, ...clampMove({ ...item, x: item.x + dx, y: item.y + dy }, current.width, current.height) }
          : item,
      ),
    }));
  }

  function removeSelected() {
    if (!selectedId) return;
    const sheet = sheetsRef.current.find((item) => item.id === activeIdRef.current);
    if (!sheet) return;
    pushPast(sheet.id, sheet.cuts);
    patchActive((current) => ({ ...current, cuts: current.cuts.filter((cut) => cut.id !== selectedId) }));
    setSelectedId(null);
  }

  function rerunDetect() {
    if (!active) return;
    const pix = pixels.current.get(active.id);
    if (!pix) return;
    pushPast(active.id, active.cuts);
    const rects = detectRegions(pix.data, active.width, active.height, active.bg, detect);
    const cuts = cutsFrom(rects, []);
    patchActive((sheet) => ({ ...sheet, cuts }));
    setSelectedId(null);
    if (rects.length === 0) toast.error("영역을 찾지 못했습니다.");
    else toast.success(`${rects.length}개로 다시 나눴습니다`);
  }

  function applyGrid() {
    if (!active) return;
    pushPast(active.id, active.cuts);
    const rects = gridRects(
      active.width,
      active.height,
      grid.rows,
      grid.cols,
      grid.margin / 100,
      grid.gutter / 100,
    );
    patchActive((sheet) => ({ ...sheet, cuts: cutsFrom(rects, []) }));
    setSelectedId(null);
    toast.success(`${grid.rows}×${grid.cols} 격자로 나눴습니다`);
  }

  function applyCurrentNames() {
    if (!active) return;
    pushPast(active.id, active.cuts);
    patchActive((sheet) => ({ ...sheet, cuts: nameCuts(sheet.cuts) }));
    toast.success("이름표를 붙였습니다");
  }

  function gestureStart() {
    const sheet = sheetsRef.current.find((item) => item.id === activeIdRef.current);
    before.current = sheet ? cloneCuts(sheet.cuts) : null;
  }

  function gestureEnd() {
    const id = activeIdRef.current;
    const sheet = sheetsRef.current.find((item) => item.id === id);
    const origin = before.current;
    before.current = null;
    if (!sheet || !origin) return;
    if (JSON.stringify(origin) === JSON.stringify(sheet.cuts)) return;
    pushPast(id, origin);
  }

  function onCreate(rect: Rect) {
    const sheet = sheetsRef.current.find((item) => item.id === activeIdRef.current);
    if (!sheet) return;
    const origin = before.current ?? cloneCuts(sheet.cuts);
    before.current = null;
    const cut: Cut = {
      ...rect,
      id: uid("cut"),
      name: live.current.nameList[sheet.cuts.length]?.trim() || `뷰 ${sheet.cuts.length + 1}`,
      included: true,
    };
    pushPast(sheet.id, origin);
    patchActive((current) => ({ ...current, cuts: [...current.cuts, cut] }));
    setSelectedId(cut.id);
  }

  function onChange(id: string, rect: Rect) {
    patchActive((sheet) => ({
      ...sheet,
      cuts: sheet.cuts.map((cut) => (cut.id === id ? { ...cut, ...rect } : cut)),
    }));
  }

  function onPick(x: number, y: number) {
    const sheet = sheetsRef.current.find((item) => item.id === activeIdRef.current);
    const pix = sheet ? pixels.current.get(sheet.id) : undefined;
    if (!sheet || !pix) return;
    const bg = samplePixel(pix.data, sheet.width, x, y);
    pushPast(sheet.id, sheet.cuts);
    const rects = detectRegions(pix.data, sheet.width, sheet.height, bg, live.current.detect);
    const cuts = cutsFrom(rects, []);
    patchActive((current) => ({ ...current, bg, cuts }));
    setTool("edit");
    toast.success("배경색을 기준으로 다시 나눴습니다");
  }

  function updateCut(id: string, patch: Partial<Cut>, history = false) {
    const sheet = sheetsRef.current.find((item) => item.id === activeIdRef.current);
    if (!sheet) return;
    if (history) pushPast(sheet.id, sheet.cuts);
    patchActive((current) => ({
      ...current,
      cuts: current.cuts.map((cut) => {
        if (cut.id !== id) return cut;
        const next = { ...cut, ...patch };
        if ("x" in patch || "y" in patch || "w" in patch || "h" in patch) {
          return { ...next, ...clampRect(next, current.width, current.height) };
        }
        return next;
      }),
    }));
  }

  function moveCut(id: string, direction: -1 | 1) {
    const sheet = sheetsRef.current.find((item) => item.id === activeIdRef.current);
    if (!sheet) return;
    const index = sheet.cuts.findIndex((cut) => cut.id === id);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= sheet.cuts.length) return;
    const cuts = sheet.cuts.slice();
    const [item] = cuts.splice(index, 1);
    if (!item) return;
    cuts.splice(nextIndex, 0, item);
    pushPast(sheet.id, sheet.cuts);
    patchActive((current) => ({ ...current, cuts }));
  }

  function sortVisual() {
    if (!active) return;
    pushPast(active.id, active.cuts);
    patchActive((sheet) => ({ ...sheet, cuts: clusterRows(sheet.cuts).flat() }));
  }

  function removeSheet(id: string) {
    const sheet = sheetsRef.current.find((item) => item.id === id);
    if (sheet?.revoke) URL.revokeObjectURL(sheet.url);
    pixels.current.delete(id);
    past.current.delete(id);
    const next = sheetsRef.current.filter((item) => item.id !== id);
    remember(next);
    if (activeIdRef.current === id) {
      const fallback = next[0]?.id ?? "";
      activeIdRef.current = fallback;
      setActiveId(fallback);
      setSelectedId(null);
    }
  }

  function sourceOf(sheet: SheetDoc): PixelSource | null {
    const pix = pixels.current.get(sheet.id);
    if (!pix) return null;
    return {
      data: pix.data,
      width: sheet.width,
      height: sheet.height,
      image: pix.image,
      bg: sheet.bg,
    };
  }

  async function exportSheets(mode: "zip" | "folder") {
    const targets =
      sheetsRef.current.length > 1 && mode === "zip"
        ? sheetsRef.current
        : sheetsRef.current.filter((sheet) => sheet.id === activeIdRef.current);
    const usable = targets.filter((sheet) => sheet.cuts.some((cut) => cut.included));
    if (usable.length === 0) {
      toast.error("저장할 컷이 없습니다.");
      return;
    }
    setBusy(mode === "zip" ? "ZIP 만드는 중" : "폴더에 쓰는 중");
    try {
      const folders = [];
      for (const sheet of usable) {
        const source = sourceOf(sheet);
        if (!source) continue;
        const folderName =
          usable.length === 1 ? folderOverride.trim() || sheet.name : sheet.name;
        folders.push(
          await buildFolder({
            sheetName: sheet.name,
            folderName,
            cuts: sheet.cuts,
            source,
            settings: exportSettings,
            names: nameList,
            threshold: detect.threshold,
            onProgress: (done, total) => setBusy(`${sheet.name} ${done}/${total}`),
          }),
        );
      }
      if (folders.length === 0) {
        toast.error("내보낼 시트가 없습니다.");
        return;
      }
      if (mode === "zip") {
        const zipName = folders.length === 1 ? folders[0]?.folder || "컷벤치" : "컷벤치";
        await zipFolders(folders, zipName);
        toast.success("ZIP 안에 폴더를 만들어 두었습니다");
        return;
      }
      const result = await writeFolders(folders);
      if (result === "aborted") return;
      if (result === "unsupported") {
        toast.message("이 브라우저에서는 폴더를 지정할 수 없어 ZIP으로 받습니다.");
        await zipFolders(folders, folders[0]?.folder || "컷벤치");
        return;
      }
      toast.success(`${folders.map((folder) => folder.folder).join(", ")} 폴더에 저장했습니다`);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      try {
        toast.error("폴더 저장이 막혀 ZIP으로 전환합니다.");
        const source = active ? sourceOf(active) : null;
        if (active && source) {
          const folder = await buildFolder({
            sheetName: active.name,
            folderName: folderOverride.trim() || active.name,
            cuts: active.cuts,
            source,
            settings: exportSettings,
            names: nameList,
            threshold: detect.threshold,
          });
          await zipFolders([folder], folder.folder);
        }
      } catch (fallback) {
        toast.error(fallback instanceof Error ? fallback.message : "저장에 실패했습니다.");
      }
    } finally {
      setBusy("");
    }
  }

  async function downloadOne(cut: Cut) {
    if (!active) return;
    const source = sourceOf(active);
    if (!source) return;
    const canvas = renderCut(source, cut, exportSettings, detect.threshold);
    const blob = await canvasToBlob(canvas, exportSettings);
    const ext = exportSettings.format === "jpeg" ? "jpg" : "png";
    const base = buildBasename({
      pattern: exportSettings.pattern,
      index: exportSettings.indexStart,
      pad: exportSettings.indexPad,
      name: cut.name || fallbackName(0, nameList),
      sheet: active.name,
    });
    downloadBlob(blob, `${base}.${ext}`);
  }

  async function upscaleIncluded() {
    if (!active) return;
    const source = sourceOf(active);
    const cuts = active.cuts.filter((cut) => cut.included);
    if (!source || cuts.length === 0) {
      toast.error("업스케일할 컷이 없습니다. 포함할 컷을 켜 두세요.");
      return;
    }
    setBusy("Pinokio 연결 중");
    try {
      const files: { name: string; blob: Blob }[] = [];
      for (let index = 0; index < cuts.length; index += 1) {
        const cut = cuts[index];
        if (!cut) continue;
        const serial = exportSettings.indexStart + index;
        const base = buildBasename({
          pattern: exportSettings.pattern,
          index: serial,
          pad: exportSettings.indexPad,
          name: cut.name.trim() || fallbackName(index, nameList),
          sheet: active.name,
        });
        setBusy(`${base} 업스케일 ${index + 1}/${cuts.length}`);
        const input = await cropCutBlob(source.image, cut);
        const output = await enhanceCut({
          url: pinokioUrl,
          blob: input,
          scale: pinScale,
          creativity: pinCreativity,
          maxSide: pinMaxSide,
        });
        files.push({ name: `${base}_x${pinScale}.png`, blob: output });
      }
      if (files.length === 1 && files[0]) {
        downloadBlob(files[0].blob, files[0].name);
      } else {
        await zipFolders(
          [{ folder: `${folderOverride.trim() || active.name}_x${pinScale}`, files }],
          `${active.name}_x${pinScale}`,
        );
      }
      toast.success(`${files.length}개 컷을 ×${pinScale}로 받았습니다`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "업스케일에 실패했습니다.";
      if (message === "Failed to fetch" || message.includes("NetworkError")) {
        toast.error("Pinokio에 연결하지 못했습니다. Studio를 켜고, 같은 PC의 데스크톱 컷벤치에서 다시 누르세요.");
        return;
      }
      toast.error(message);
    } finally {
      setBusy("");
    }
  }

  async function copyOne(cut: Cut) {
    if (!active) return;
    const source = sourceOf(active);
    if (!source) return;
    try {
      const canvas = renderCut(source, cut, { ...exportSettings, format: "png" }, detect.threshold);
      const blob = await canvasToBlob(canvas, { ...exportSettings, format: "png" });
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      toast.success("클립보드에 복사했습니다");
    } catch {
      toast.error("이 브라우저에서는 이미지를 복사할 수 없습니다.");
    }
  }

  const schemes = [...BUILTIN_SCHEMES, ...customSchemes];

  let includedCursor = 0;
  const cutRows =
    active?.cuts.map((cut) => {
      const serial = cut.included ? exportSettings.indexStart + includedCursor : null;
      if (cut.included) includedCursor += 1;
      const filename =
        serial === null
          ? "제외"
          : `${buildBasename({
              pattern: exportSettings.pattern,
              index: serial,
              pad: exportSettings.indexPad,
              name: cut.name.trim() || fallbackName(serial - exportSettings.indexStart, nameList),
              sheet: active.name,
            })}.${exportSettings.format === "jpeg" ? "jpg" : "png"}`;
      return { cut, filename };
    }) ?? [];

  const sheetPanel = (
    <div>
      <Section title="시트">
        <div className="flex gap-2">
          <Btn tone="solid" onClick={() => fileRef.current?.click()}>
            <ImagePlus className="size-4" />
            열기
          </Btn>
          <Btn
            tone="ghost"
            onClick={() => {
              void addSheet(SAMPLE_URL, "헤어_턴어라운드", false).catch((error: unknown) => {
                toast.error(error instanceof Error ? error.message : "샘플을 열지 못했습니다.");
              });
            }}
          >
            샘플
          </Btn>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          multiple
          className="hidden"
          onChange={(event) => {
            if (event.target.files) void ingest(event.target.files);
            event.target.value = "";
          }}
        />
        {sheets.length > 0 ? (
          <div className="flex gap-2 overflow-x-auto">
            {sheets.map((sheet) => (
              <button
                key={sheet.id}
                type="button"
                onClick={() => {
                  activeIdRef.current = sheet.id;
                  setActiveId(sheet.id);
                  setSelectedId(null);
                  setUndoCount(past.current.get(sheet.id)?.length ?? 0);
                }}
                className={cn(
                  "h-11 shrink-0 rounded-md px-3 text-sm",
                  sheet.id === activeId ? "bg-primary text-primary-fg" : "bg-surface-2 text-fg",
                )}
              >
                {sheet.name}
              </button>
            ))}
          </div>
        ) : null}
        {active ? (
          <div className="flex items-center justify-between gap-2 text-xs text-muted">
            <span className="font-mono">
              {active.width}×{active.height}
            </span>
            <span className="inline-flex items-center gap-2">
              <span
                className="inline-block size-4 rounded-sm border border-line"
                style={{ background: `rgb(${active.bg.r} ${active.bg.g} ${active.bg.b})` }}
              />
              배경
            </span>
            <button type="button" className="text-fg" onClick={() => removeSheet(active.id)}>
              시트 빼기
            </button>
          </div>
        ) : null}
      </Section>
      <Section title="자동 컷">
        <Btn tone="primary" onClick={rerunDetect} disabled={!active}>
          <Crop className="size-4" />
          여백으로 나누기
        </Btn>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>감도 {detect.threshold}</span>
          <input
            type="range"
            min={10}
            max={80}
            value={detect.threshold}
            onChange={(event) =>
              setDetect((prev) => ({ ...prev, threshold: Number(event.target.value) }))
            }
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>컷 여백 {detect.padding}px</span>
          <input
            type="range"
            min={0}
            max={64}
            value={detect.padding}
            onChange={(event) =>
              setDetect((prev) => ({ ...prev, padding: Number(event.target.value) }))
            }
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <Btn
            tone={detect.dropLabels ? "solid" : "ghost"}
            onClick={() => setDetect((prev) => ({ ...prev, dropLabels: !prev.dropLabels }))}
          >
            라벨 제외
          </Btn>
          <Btn tone={tool === "pick" ? "primary" : "ghost"} onClick={() => setTool(tool === "pick" ? "edit" : "pick")}>
            <Pipette className="size-4" />
            배경 찍기
          </Btn>
        </div>
        <p className="text-xs text-muted">빈 곳을 드래그하면 컷을 직접 그립니다. 모서리로 크기를 고칩니다.</p>
      </Section>
      <Section title="격자">
        <div className="grid grid-cols-2 gap-2">
          <Num label="행" value={grid.rows} min={1} max={12} onChange={(rows) => setGrid((prev) => ({ ...prev, rows }))} />
          <Num label="열" value={grid.cols} min={1} max={12} onChange={(cols) => setGrid((prev) => ({ ...prev, cols }))} />
          <Num
            label="바깥 여백 %"
            value={grid.margin}
            min={0}
            max={30}
            onChange={(margin) => setGrid((prev) => ({ ...prev, margin }))}
          />
          <Num
            label="간격 %"
            value={grid.gutter}
            min={0}
            max={20}
            onChange={(gutter) => setGrid((prev) => ({ ...prev, gutter }))}
          />
        </div>
        <Btn tone="solid" onClick={applyGrid} disabled={!active}>
          격자로 나누기
        </Btn>
      </Section>
    </div>
  );

  const namesPanel = (
    <Section title="이름표">
      <p className="text-xs text-muted">
        저장 파일은 컷 이름을 따릅니다. 첫 줄은 뷰 이름, 아래 줄은 디테일로 자동 배치됩니다.
      </p>
      <div className="flex flex-wrap gap-2">
        {schemes.map((scheme) => {
          const on = scheme.names.join("|") === nameList.map((name) => name.trim()).filter(Boolean).join("|");
          return (
            <Btn
              key={scheme.id}
              tone={on ? "primary" : "ghost"}
              onClick={() => setNameList(scheme.names)}
            >
              {scheme.label}
            </Btn>
          );
        })}
      </div>
      <div className="flex max-h-52 flex-col gap-2 overflow-auto">
        {nameList.map((name, index) => (
          <div key={`${index}-${nameList.length}`} className="flex items-center gap-2">
            <span className="w-6 font-mono text-xs text-muted">{index + 1}</span>
            <input
              className={cn(fieldClass, "w-auto min-w-0 flex-1")}
              value={name}
              aria-label={`${index + 1}번 뷰 이름`}
              onChange={(event) =>
                setNameList((prev) => prev.map((item, itemIndex) => (itemIndex === index ? event.target.value : item)))
              }
            />
            <IconBtn label="위로" compact onClick={() => moveName(index, -1)} disabled={index === 0}>
              ↑
            </IconBtn>
            <IconBtn label="아래로" compact onClick={() => moveName(index, 1)} disabled={index === nameList.length - 1}>
              ↓
            </IconBtn>
            <IconBtn label="이름 삭제" compact onClick={() => setNameList((prev) => prev.filter((_, itemIndex) => itemIndex !== index))}>
              <Trash2 className="size-4" />
            </IconBtn>
          </div>
        ))}
      </div>
      <div className="flex gap-2">
        <input
          className={cn(fieldClass, "w-auto min-w-0 flex-1")}
          value={draftName}
          placeholder="새 뷰 이름"
          onChange={(event) => setDraftName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              addDraftName();
            }
          }}
        />
        <Btn tone="solid" onClick={addDraftName}>
          추가
        </Btn>
      </div>
      <div className="flex flex-wrap gap-2">
        {NAME_LIBRARY.map((name) => (
          <button
            key={name}
            type="button"
            className="h-8 rounded-md bg-surface-2 px-2 text-xs text-fg"
            onClick={() => setNameList((prev) => (prev.includes(name) ? prev : [...prev, name]))}
          >
            {name}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-3 gap-2">
        <ModeButton current={nameMode} mode="auto" label="자동" onPick={setNameMode} />
        <ModeButton current={nameMode} mode="repeat" label="행 반복" onPick={setNameMode} />
        <ModeButton current={nameMode} mode="list" label="목록순" onPick={setNameMode} />
      </div>
      <label className="flex flex-col gap-1">
        <span className={labelClass}>다음 행 접두</span>
        <input className={fieldClass} value={detailPrefix} onChange={(event) => setDetailPrefix(event.target.value)} />
      </label>
      <Btn tone="primary" onClick={applyCurrentNames} disabled={!active}>
        컷에 이름 붙이기
      </Btn>
      <div className="flex gap-2">
        <input
          className={cn(fieldClass, "w-auto min-w-0 flex-1")}
          value={schemeLabel}
          placeholder="이름표 저장 이름"
          onChange={(event) => setSchemeLabel(event.target.value)}
        />
        <Btn
          tone="solid"
          onClick={() => {
            const names = nameList.map((name) => name.trim()).filter(Boolean);
            if (names.length === 0) return;
            const label = schemeLabel.trim() || `내 뷰 ${customSchemes.length + 1}`;
            setCustomSchemes((prev) => [...prev, { id: uid("scheme"), label, names }]);
            setSchemeLabel("");
            toast.success("이름표를 저장했습니다");
          }}
        >
          저장
        </Btn>
      </div>
      {customSchemes.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {customSchemes.map((scheme) => (
            <button
              key={scheme.id}
              type="button"
              className="text-xs text-muted"
              onClick={() => setCustomSchemes((prev) => prev.filter((item) => item.id !== scheme.id))}
            >
              {scheme.label} 삭제
            </button>
          ))}
        </div>
      ) : null}
    </Section>
  );

  const cutsPanel = (
    <div className="flex flex-col">
      <div className="order-2">
      <Section title="출력">
        <div className="grid grid-cols-2 gap-2">
          <Btn
            tone={exportSettings.format === "png" ? "primary" : "ghost"}
            onClick={() => setExportSettings((prev) => ({ ...prev, format: "png" }))}
          >
            PNG
          </Btn>
          <Btn
            tone={exportSettings.format === "jpeg" ? "primary" : "ghost"}
            onClick={() => setExportSettings((prev) => ({ ...prev, format: "jpeg" }))}
          >
            JPG
          </Btn>
        </div>
        {exportSettings.format === "jpeg" ? (
          <label className="flex flex-col gap-1">
            <span className={labelClass}>JPG 품질 {Math.round(exportSettings.jpegQuality * 100)}</span>
            <input
              type="range"
              min={60}
              max={100}
              value={Math.round(exportSettings.jpegQuality * 100)}
              onChange={(event) =>
                setExportSettings((prev) => ({ ...prev, jpegQuality: Number(event.target.value) / 100 }))
              }
            />
          </label>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {RATIOS.map((ratio) => (
            <button
              key={ratio.id}
              type="button"
              onClick={() => setExportSettings((prev) => ({ ...prev, ratioId: ratio.id }))}
              className={cn(
                "h-8 rounded-md px-2 text-xs",
                exportSettings.ratioId === ratio.id ? "bg-primary text-primary-fg" : "bg-surface-2 text-fg",
              )}
            >
              {ratio.label}
            </button>
          ))}
        </div>
        {exportSettings.ratioId === "custom" ? (
          <div className="grid grid-cols-2 gap-2">
            <Num
              label="가로 비"
              value={exportSettings.customW}
              min={1}
              max={64}
              onChange={(customW) => setExportSettings((prev) => ({ ...prev, customW }))}
            />
            <Num
              label="세로 비"
              value={exportSettings.customH}
              min={1}
              max={64}
              onChange={(customH) => setExportSettings((prev) => ({ ...prev, customH }))}
            />
          </div>
        ) : null}
        <div className="grid grid-cols-3 gap-2">
          <FitButton fit="contain" label="맞추기" current={exportSettings.fit} onPick={(fit) => setExportSettings((prev) => ({ ...prev, fit }))} />
          <FitButton fit="cover" label="채우기" current={exportSettings.fit} onPick={(fit) => setExportSettings((prev) => ({ ...prev, fit }))} />
          <FitButton fit="stretch" label="늘리기" current={exportSettings.fit} onPick={(fit) => setExportSettings((prev) => ({ ...prev, fit }))} />
        </div>
        <div className="flex flex-wrap gap-2">
          {LONG_EDGES.map((edge) => (
            <button
              key={edge.value}
              type="button"
              onClick={() => setExportSettings((prev) => ({ ...prev, longEdge: edge.value }))}
              className={cn(
                "h-8 rounded-md px-2 font-mono text-xs",
                exportSettings.longEdge === edge.value ? "bg-primary text-primary-fg" : "bg-surface-2 text-fg",
              )}
            >
              {edge.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-3 gap-2">
          <PadButton mode="transparent" label="투명" current={exportSettings.padMode} onPick={(padMode) => setExportSettings((prev) => ({ ...prev, padMode }))} />
          <PadButton mode="background" label="배경색" current={exportSettings.padMode} onPick={(padMode) => setExportSettings((prev) => ({ ...prev, padMode }))} />
          <PadButton mode="color" label="지정색" current={exportSettings.padMode} onPick={(padMode) => setExportSettings((prev) => ({ ...prev, padMode }))} />
        </div>
        {exportSettings.padMode === "color" ? (
          <input
            type="color"
            aria-label="여백 색"
            value={exportSettings.padColor}
            onChange={(event) => setExportSettings((prev) => ({ ...prev, padColor: event.target.value }))}
            className="h-11 w-full rounded-md border border-line bg-bg"
          />
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Btn
            tone={exportSettings.knockout ? "solid" : "ghost"}
            onClick={() => setExportSettings((prev) => ({ ...prev, knockout: !prev.knockout }))}
          >
            배경 투명
          </Btn>
          <Btn
            tone={exportSettings.trim ? "solid" : "ghost"}
            onClick={() => setExportSettings((prev) => ({ ...prev, trim: !prev.trim }))}
          >
            가장자리 다듬기
          </Btn>
          <Btn
            tone={exportSettings.writeJson ? "solid" : "ghost"}
            onClick={() => setExportSettings((prev) => ({ ...prev, writeJson: !prev.writeJson }))}
          >
            좌표 JSON
          </Btn>
        </div>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>프레임 여백 {Math.round(exportSettings.frameMargin * 100)}%</span>
          <input
            type="range"
            min={0}
            max={20}
            value={Math.round(exportSettings.frameMargin * 100)}
            onChange={(event) =>
              setExportSettings((prev) => ({ ...prev, frameMargin: Number(event.target.value) / 100 }))
            }
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>파일 이름</span>
          <select
            className={fieldClass}
            value={exportSettings.pattern}
            onChange={(event) =>
              setExportSettings((prev) => ({ ...prev, pattern: event.target.value as FilePattern }))
            }
          >
            <option value="{index}_{name}">번호_이름</option>
            <option value="{name}">이름만</option>
            <option value="{sheet}_{name}">시트_이름</option>
            <option value="{sheet}_{index}_{name}">시트_번호_이름</option>
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2">
          <Num
            label="시작 번호"
            value={exportSettings.indexStart}
            min={0}
            max={999}
            onChange={(indexStart) => setExportSettings((prev) => ({ ...prev, indexStart }))}
          />
          <Num
            label="자릿수"
            value={exportSettings.indexPad}
            min={1}
            max={4}
            onChange={(indexPad) => setExportSettings((prev) => ({ ...prev, indexPad }))}
          />
        </div>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>폴더 이름</span>
          <input
            className={fieldClass}
            value={folderOverride}
            placeholder={active?.name ?? "시트 이름"}
            onChange={(event) => setFolderOverride(event.target.value)}
          />
        </label>
        <p className="text-xs text-muted">
          비우면 시트 이름으로 폴더를 만듭니다. 여러 장이면 시트마다 폴더가 생깁니다. JPG는 투명 대신 배경색을 깔아요.
        </p>
      </Section>
      </div>
      <div className="order-1">
      <Section title="업스케일">
        <p className="text-xs text-muted">
          Pinokio에서 Studio를 Start한 뒤 포함된 컷을 보냅니다. 이 웹 화면은 내 PC의 Pinokio에 닿지 않습니다. 같은 컴퓨터의 데스크톱 컷벤치를 쓰세요. 주소는 Pinokio 창에 나온 것을 그대로 넣으세요.
        </p>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>Studio 주소</span>
          <input
            className={fieldClass}
            value={pinokioUrl}
            spellCheck={false}
            onChange={(event) => setPinokioUrl(event.target.value)}
          />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <Btn tone={pinScale === 2 ? "primary" : "ghost"} onClick={() => setPinScale(2)}>
            ×2
          </Btn>
          <Btn tone={pinScale === 4 ? "primary" : "ghost"} onClick={() => setPinScale(4)}>
            ×4
          </Btn>
        </div>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>창의성 {pinCreativity}</span>
          <input
            type="range"
            min={0}
            max={8}
            step={1}
            value={pinCreativity}
            onChange={(event) => setPinCreativity(Number(event.target.value))}
          />
        </label>
        <Num
          label="긴 변 제한 (0은 없음)"
          value={pinMaxSide}
          min={0}
          max={8192}
          onChange={setPinMaxSide}
        />
        <div className="grid grid-cols-2 gap-2">
          <Btn
            tone="ghost"
            disabled={Boolean(busy)}
            onClick={() => {
              void pingPinokio(pinokioUrl)
                .then((found) => toast.success(`${found} 에 연결됐습니다`))
                .catch((error: unknown) => {
                  const message = error instanceof Error ? error.message : "연결에 실패했습니다.";
                  if (message === "Failed to fetch" || message.includes("NetworkError")) {
                    toast.error("연결되지 않았습니다. Studio를 켜 두었는지 확인하세요.");
                    return;
                  }
                  toast.error(message);
                });
            }}
          >
            연결 확인
          </Btn>
          <Btn tone="primary" disabled={Boolean(busy) || !active} onClick={() => void upscaleIncluded()}>
            포함 컷 업스케일
          </Btn>
        </div>
      </Section>
      <Section title={active ? `컷 ${active.cuts.length}` : "컷"}>
        <div className="flex flex-wrap gap-2">
          <Btn tone="ghost" onClick={sortVisual} disabled={!active}>
            위치순
          </Btn>
          <Btn
            tone="ghost"
            disabled={!active}
            onClick={() => {
              if (!active) return;
              pushPast(active.id, active.cuts);
              patchActive((sheet) => ({
                ...sheet,
                cuts: sheet.cuts.map((cut) => ({ ...cut, included: true })),
              }));
            }}
          >
            모두 포함
          </Btn>
          <Btn tone="ghost" onClick={removeSelected} disabled={!selectedId}>
            <Trash2 className="size-4" />
            삭제
          </Btn>
        </div>
        {selected ? (
          <div className="flex flex-col gap-2 rounded-md border border-line bg-bg p-3">
            <input
              className={fieldClass}
              aria-label="선택한 컷 이름"
              value={selected.name}
              onFocus={gestureStart}
              onBlur={gestureEnd}
              onChange={(event) => updateCut(selected.id, { name: event.target.value })}
            />
            <div className="flex flex-wrap gap-2">
              {nameList
                .map((name) => name.trim())
                .filter(Boolean)
                .slice(0, 8)
                .map((name) => (
                  <button
                    key={name}
                    type="button"
                    className="h-8 rounded-md bg-surface-2 px-2 text-xs"
                    onClick={() => updateCut(selected.id, { name }, true)}
                  >
                    {name}
                  </button>
                ))}
            </div>
            <div className="grid grid-cols-4 gap-2">
              <Num label="X" value={Math.round(selected.x)} min={0} max={active?.width ?? 0} onChange={(x) => updateCut(selected.id, { x })} />
              <Num label="Y" value={Math.round(selected.y)} min={0} max={active?.height ?? 0} onChange={(y) => updateCut(selected.id, { y })} />
              <Num label="W" value={Math.round(selected.w)} min={8} max={active?.width ?? 8} onChange={(w) => updateCut(selected.id, { w })} />
              <Num label="H" value={Math.round(selected.h)} min={8} max={active?.height ?? 8} onChange={(h) => updateCut(selected.id, { h })} />
            </div>
            <div className="flex gap-2">
              <Btn tone="solid" onClick={() => void downloadOne(selected)}>
                <Download className="size-4" />이 컷
              </Btn>
              <Btn tone="ghost" onClick={() => void copyOne(selected)}>
                복사
              </Btn>
              <Btn
                tone="ghost"
                onClick={() => {
                  const name = selected.name.trim();
                  if (!name) return;
                  setNameList((prev) => (prev.includes(name) ? prev : [...prev, name]));
                  toast.success("이름표에 넣었습니다");
                }}
              >
                이름표에 추가
              </Btn>
            </div>
          </div>
        ) : null}
        <ul className="flex flex-col gap-2">
          {cutRows.map(({ cut, filename }, index) => (
            <li key={cut.id}>
              <div
                className={cn(
                  "flex items-center gap-2 rounded-md border px-2 py-2",
                  cut.id === selectedId ? "border-primary bg-surface-2" : "border-line",
                )}
              >
                <button type="button" className="contents" onClick={() => setSelectedId(cut.id)}>
                  {thumbs[cut.id] ? (
                    <img src={thumbs[cut.id]} alt="" className="size-12 rounded-sm bg-surface object-contain" />
                  ) : (
                    <span className="size-12 rounded-sm bg-surface" />
                  )}
                </button>
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setSelectedId(cut.id)}>
                  <span className="block truncate text-sm">{cut.name || `뷰 ${index + 1}`}</span>
                  <span className="block truncate font-mono text-xs text-muted">{filename}</span>
                </button>
                <IconBtn
                  label={cut.included ? "내보내기 제외" : "내보내기 포함"}
                  onClick={() => updateCut(cut.id, { included: !cut.included }, true)}
                >
                  {cut.included ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
                </IconBtn>
                <IconBtn label="앞으로" onClick={() => moveCut(cut.id, -1)}>
                  ↑
                </IconBtn>
                <IconBtn label="뒤로" onClick={() => moveCut(cut.id, 1)}>
                  ↓
                </IconBtn>
              </div>
            </li>
          ))}
        </ul>
      </Section>
      </div>
    </div>
  );

  function addDraftName() {
    const value = draftName.trim();
    if (!value) return;
    setNameList((prev) => [...prev, value]);
    setDraftName("");
  }

  function moveName(index: number, direction: -1 | 1) {
    setNameList((prev) => {
      const nextIndex = index + direction;
      if (nextIndex < 0 || nextIndex >= prev.length) return prev;
      const next = prev.slice();
      const [item] = next.splice(index, 1);
      if (!item) return prev;
      next.splice(nextIndex, 0, item);
      return next;
    });
  }

  return (
    <div className="relative flex h-dvh flex-col overflow-hidden bg-bg text-fg">
      <Toaster
        theme="dark"
        position="top-center"
        toastOptions={{
          style: {
            background: "var(--color-surface)",
            color: "var(--color-fg)",
            border: "1px solid var(--color-line)",
          },
        }}
      />
      <header className="flex shrink-0 items-center gap-3 border-b border-line px-3 py-3">
        <span className="grid size-11 place-items-center rounded-md bg-primary text-primary-fg">
          <Crop className="size-5" />
        </span>
        <div className="min-w-0">
          <h1 className="text-base font-semibold leading-tight">컷벤치</h1>
          <p className="truncate text-xs text-muted">캐릭터 시트를 잘라 뷰 이름으로 저장</p>
        </div>
        <div className="ml-auto flex gap-2">
          <Btn tone="solid" onClick={() => captureRef.current()} title="Shift+F12">
            <Camera className="size-4" />
            화면 캡처
          </Btn>
          <Btn tone="ghost" onClick={undo} disabled={undoCount === 0}>
            <Undo2 className="size-4" />
            취소
          </Btn>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <aside className="hidden w-72 shrink-0 overflow-y-auto border-r border-line lg:block">
          {sheetPanel}
          {namesPanel}
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="relative h-72 shrink-0 sm:h-96 lg:h-auto lg:min-h-0 lg:flex-1">
            <Stage
              url={active?.url ?? null}
              width={active?.width ?? 1}
              height={active?.height ?? 1}
              cuts={active?.cuts ?? []}
              selectedId={selectedId}
              tool={tool}
              onSelect={setSelectedId}
              onGestureStart={gestureStart}
              onChange={onChange}
              onGestureEnd={gestureEnd}
              onCreate={onCreate}
              onPick={onPick}
            />
            {tool === "pick" ? (
              <p className="pointer-events-none absolute bottom-3 left-3 rounded-md bg-primary px-2 py-1 text-xs text-primary-fg">
                배경색을 클릭하세요
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 border-t border-line lg:hidden">
            {(
              [
                ["sheet", "시트"],
                ["names", "이름"],
                ["cuts", "출력"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={cn(
                  "h-11 flex-1 text-sm",
                  tab === id ? "text-primary" : "text-muted",
                )}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto lg:hidden">
            {tab === "sheet" ? sheetPanel : null}
            {tab === "names" ? namesPanel : null}
            {tab === "cuts" ? cutsPanel : null}
          </div>
        </div>
        <aside className="hidden w-80 shrink-0 overflow-y-auto border-l border-line lg:block">{cutsPanel}</aside>
      </div>
      <footer className="flex shrink-0 items-center gap-2 border-t border-line px-3 py-3">
        <p className="hidden min-w-0 flex-1 truncate text-xs text-muted sm:block">
          {busy || "Del 삭제 · 화살표 이동 · Ctrl+Z 취소"}
        </p>
        <Btn tone="solid" disabled={!!busy || !active} onClick={() => void exportSheets("folder")}>
          <FolderPlus className="size-4" />
          {dirOk ? "폴더 저장" : "폴더 저장"}
        </Btn>
        <Btn tone="primary" disabled={!!busy || !active} onClick={() => void exportSheets("zip")}>
          <Download className="size-4" />
          ZIP
        </Btn>
      </footer>
      {dragOver ? (
        <div className="pointer-events-none absolute inset-3 grid place-items-center rounded-lg border border-primary bg-bg/90 text-sm">
          놓으면 시트를 나눕니다
        </div>
      ) : null}
    </div>
  );
}

const labelClass = "text-xs font-medium text-muted";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-b border-line px-3 py-3">
      <h2 className="text-xs font-medium text-muted">{title}</h2>
      {children}
    </section>
  );
}

function Btn({
  children,
  onClick,
  tone = "ghost",
  disabled,
  className,
}: {
  children: ReactNode;
  onClick?: () => void;
  tone?: "primary" | "ghost" | "solid";
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "inline-flex h-11 items-center justify-center gap-2 rounded-md px-3 text-sm font-medium transition disabled:opacity-40",
        tone === "primary" && "bg-primary text-primary-fg",
        tone === "solid" && "bg-surface-2 text-fg",
        tone === "ghost" && "bg-transparent text-fg",
        className,
      )}
    >
      {children}
    </button>
  );
}

function IconBtn({
  children,
  label,
  onClick,
  disabled,
  compact = false,
}: {
  children: ReactNode;
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "grid shrink-0 place-items-center rounded-md text-fg disabled:opacity-40",
        compact ? "size-8" : "size-11",
      )}
    >
      {children}
    </button>
  );
}

function Num({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className={labelClass}>{label}</span>
      <input
        className={fieldClass}
        type="number"
        min={min}
        max={max}
        value={Number.isFinite(value) ? value : 0}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (!Number.isFinite(next)) return;
          onChange(Math.max(min, Math.min(max, next)));
        }}
      />
    </label>
  );
}

function ModeButton({
  current,
  mode,
  label,
  onPick,
}: {
  current: NameMode;
  mode: NameMode;
  label: string;
  onPick: (mode: NameMode) => void;
}) {
  return (
    <Btn tone={current === mode ? "primary" : "ghost"} onClick={() => onPick(mode)}>
      {label}
    </Btn>
  );
}

function FitButton({
  fit,
  label,
  current,
  onPick,
}: {
  fit: ExportSettings["fit"];
  label: string;
  current: ExportSettings["fit"];
  onPick: (fit: ExportSettings["fit"]) => void;
}) {
  return (
    <Btn tone={current === fit ? "primary" : "ghost"} onClick={() => onPick(fit)}>
      {label}
    </Btn>
  );
}

function PadButton({
  mode,
  label,
  current,
  onPick,
}: {
  mode: ExportSettings["padMode"];
  label: string;
  current: ExportSettings["padMode"];
  onPick: (mode: ExportSettings["padMode"]) => void;
}) {
  return (
    <Btn tone={current === mode ? "primary" : "ghost"} onClick={() => onPick(mode)}>
      {label}
    </Btn>
  );
}
