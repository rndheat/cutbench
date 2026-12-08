import { clusterRows } from "@/lib/cutbench/detect";
import type { Cut, FilePattern } from "@/lib/cutbench/types";

export type NameMode = "auto" | "repeat" | "list";

export function safeToken(value: string, fallback: string): string {
  const cleaned = value.replace(/[\\/:*?"<>|]/g, " ").replace(/\s+/g, " ").trim();
  return cleaned || fallback;
}

function usableNames(names: string[]): string[] {
  return names.map((name) => name.trim()).filter(Boolean);
}

export function applyNames(
  cuts: Cut[],
  names: string[],
  mode: NameMode,
  detailPrefix = "디테일",
): Cut[] {
  const views = usableNames(names);
  const at = (index: number) => views[index] || `뷰 ${index + 1}`;
  const prefix = safeToken(detailPrefix, "디테일");
  const rows = clusterRows(cuts);

  if (mode === "list" || (mode === "auto" && rows.length <= 1)) {
    return cuts.map((cut, index) => ({ ...cut, name: at(index) }));
  }

  if (mode === "repeat") {
    const named = new Map<string, string>();
    for (const row of rows) {
      row.forEach((cut, index) => named.set(cut.id, at(index)));
    }
    return cuts.map((cut) => ({ ...cut, name: named.get(cut.id) ?? cut.name }));
  }

  const named = new Map<string, string>();
  const first = rows[0] ?? [];
  first.forEach((cut, index) => named.set(cut.id, at(index)));
  let detail = 1;
  for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
    for (const cut of rows[rowIndex] ?? []) {
      named.set(cut.id, `${prefix} ${detail}`);
      detail += 1;
    }
  }
  return cuts.map((cut) => ({ ...cut, name: named.get(cut.id) ?? cut.name }));
}

export function fallbackName(index: number, names: string[]): string {
  return usableNames(names)[index] || `뷰 ${index + 1}`;
}

export function buildBasename(options: {
  pattern: FilePattern;
  index: number;
  pad: number;
  name: string;
  sheet: string;
}): string {
  const serial = String(options.index).padStart(Math.max(1, options.pad), "0");
  const tokens: Record<string, string> = {
    index: serial,
    name: safeToken(options.name, `뷰 ${serial}`),
    sheet: safeToken(options.sheet, "시트"),
  };
  const base = options.pattern.replace(
    /\{(index|name|sheet)\}/g,
    (_, key: string) => tokens[key] ?? "",
  );
  return safeToken(base, serial);
}

export function dedupeFilenames(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const dot = name.lastIndexOf(".");
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    const count = seen.get(base.toLowerCase()) ?? 0;
    seen.set(base.toLowerCase(), count + 1);
    if (count === 0) return name;
    return `${base}_${count + 1}${ext}`;
  });
}
