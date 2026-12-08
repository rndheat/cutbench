export type Rgb = { r: number; g: number; b: number };

export type Rect = { x: number; y: number; w: number; h: number };

export type Cut = Rect & {
  id: string;
  name: string;
  included: boolean;
};

export type NameScheme = {
  id: string;
  label: string;
  names: string[];
  builtin?: boolean;
};

export type FitMode = "contain" | "cover" | "stretch";
export type PadMode = "transparent" | "background" | "color";
export type ImageFormat = "png" | "jpeg";
export type FilePattern =
  | "{index}_{name}"
  | "{name}"
  | "{sheet}_{name}"
  | "{sheet}_{index}_{name}";

export type ExportSettings = {
  format: ImageFormat;
  jpegQuality: number;
  ratioId: string;
  customW: number;
  customH: number;
  fit: FitMode;
  padMode: PadMode;
  padColor: string;
  longEdge: number;
  trim: boolean;
  frameMargin: number;
  knockout: boolean;
  pattern: FilePattern;
  indexStart: number;
  indexPad: number;
  writeJson: boolean;
};

export type DetectSettings = {
  threshold: number;
  padding: number;
  dropLabels: boolean;
};

export type SheetDoc = {
  id: string;
  name: string;
  url: string;
  width: number;
  height: number;
  cuts: Cut[];
  bg: Rgb;
  revoke: boolean;
};

export type RatioPreset = {
  id: string;
  label: string;
  w: number;
  h: number;
};

export const RATIOS: RatioPreset[] = [
  { id: "original", label: "원본", w: 0, h: 0 },
  { id: "1:1", label: "1:1", w: 1, h: 1 },
  { id: "4:5", label: "4:5", w: 4, h: 5 },
  { id: "3:4", label: "3:4", w: 3, h: 4 },
  { id: "2:3", label: "2:3", w: 2, h: 3 },
  { id: "9:16", label: "9:16", w: 9, h: 16 },
  { id: "3:2", label: "3:2", w: 3, h: 2 },
  { id: "4:3", label: "4:3", w: 4, h: 3 },
  { id: "16:9", label: "16:9", w: 16, h: 9 },
  { id: "21:9", label: "21:9", w: 21, h: 9 },
  { id: "custom", label: "직접", w: 0, h: 0 },
];

export const LONG_EDGES = [
  { value: 0, label: "원본" },
  { value: 512, label: "512" },
  { value: 1024, label: "1024" },
  { value: 2048, label: "2048" },
  { value: 4096, label: "4096" },
] as const;

export const BUILTIN_SCHEMES: NameScheme[] = [
  {
    id: "basic",
    label: "기본 뷰",
    names: ["정면", "좌", "우", "뒤", "밑면", "윗면"],
    builtin: true,
  },
  {
    id: "ortho4",
    label: "4뷰",
    names: ["정면", "좌", "우", "뒤"],
    builtin: true,
  },
  {
    id: "ortho5",
    label: "5뷰",
    names: ["정면", "좌", "우", "뒤", "밑면"],
    builtin: true,
  },
  {
    id: "ortho6",
    label: "6뷰",
    names: ["정면", "좌", "우", "뒤", "윗면", "밑면"],
    builtin: true,
  },
  {
    id: "turn",
    label: "턴어라운드",
    names: ["정면", "3/4 좌", "좌", "뒤", "우", "3/4 우"],
    builtin: true,
  },
  {
    id: "hair",
    label: "헤어 시트",
    names: [
      "정면",
      "좌",
      "우",
      "뒤",
      "디테일 1",
      "디테일 2",
      "디테일 3",
      "디테일 4",
      "디테일 5",
    ],
    builtin: true,
  },
];

export const NAME_LIBRARY = [
  "정면",
  "좌",
  "우",
  "뒤",
  "밑면",
  "윗면",
  "측면",
  "후면",
  "좌측",
  "우측",
  "3/4 좌",
  "3/4 우",
  "반측면",
  "클로즈업",
  "디테일",
  "확대",
  "텍스처",
  "실루엣",
  "표정",
  "손",
  "발",
  "헤어",
  "의상",
  "소품",
];

export const DEFAULT_DETECT: DetectSettings = {
  threshold: 26,
  padding: 8,
  dropLabels: true,
};

export const DEFAULT_EXPORT: ExportSettings = {
  format: "png",
  jpegQuality: 0.92,
  ratioId: "original",
  customW: 1,
  customH: 1,
  fit: "contain",
  padMode: "transparent",
  padColor: "#12110e",
  longEdge: 0,
  trim: false,
  frameMargin: 0,
  knockout: false,
  pattern: "{index}_{name}",
  indexStart: 1,
  indexPad: 2,
  writeJson: true,
};

export function uid(prefix = "id"): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}
