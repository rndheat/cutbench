import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { clampMove, clampRect } from "@/lib/cutbench/detect";
import type { Cut, Rect } from "@/lib/cutbench/types";
import { cn } from "@/lib/utils";

type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

type Drag =
  | { kind: "move"; id: string; ox: number; oy: number; origin: Rect }
  | { kind: "resize"; id: string; handle: Handle; origin: Rect }
  | { kind: "draw"; ox: number; oy: number; x: number; y: number };

type StageProps = {
  url: string | null;
  width: number;
  height: number;
  cuts: Cut[];
  selectedId: string | null;
  tool: "edit" | "pick";
  onSelect: (id: string | null) => void;
  onGestureStart: () => void;
  onChange: (id: string, rect: Rect) => void;
  onGestureEnd: () => void;
  onCreate: (rect: Rect) => void;
  onPick: (x: number, y: number) => void;
};

const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

function resize(origin: Rect, handle: Handle, px: number, py: number): Rect {
  let left = origin.x;
  let top = origin.y;
  let right = origin.x + origin.w;
  let bottom = origin.y + origin.h;
  if (handle.includes("w")) left = Math.min(px, right - 8);
  if (handle.includes("e")) right = Math.max(px, left + 8);
  if (handle.includes("n")) top = Math.min(py, bottom - 8);
  if (handle.includes("s")) bottom = Math.max(py, top + 8);
  return { x: left, y: top, w: right - left, h: bottom - top };
}

export function Stage({
  url,
  width,
  height,
  cuts,
  selectedId,
  tool,
  onSelect,
  onGestureStart,
  onChange,
  onGestureEnd,
  onCreate,
  onPick,
}: StageProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const [draft, setDraft] = useState<Rect | null>(null);
  const [frame, setFrame] = useState({ left: 0, top: 0, width: 0, height: 0 });

  useEffect(() => {
    const frameEl = frameRef.current;
    const image = imgRef.current;
    if (!frameEl || !image) return;
    const measure = () => {
      const outer = frameEl.getBoundingClientRect();
      const inner = image.getBoundingClientRect();
      setFrame({
        left: inner.left - outer.left,
        top: inner.top - outer.top,
        width: inner.width,
        height: inner.height,
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frameEl);
    observer.observe(image);
    image.addEventListener("load", measure);
    return () => {
      observer.disconnect();
      image.removeEventListener("load", measure);
    };
  }, [url]);

  function toImage(clientX: number, clientY: number): { x: number; y: number } | null {
    if (frame.width <= 0 || width <= 0) return null;
    const outer = frameRef.current?.getBoundingClientRect();
    if (!outer) return null;
    const x = ((clientX - outer.left - frame.left) / frame.width) * width;
    const y = ((clientY - outer.top - frame.top) / frame.height) * height;
    return { x, y };
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!url || event.button !== 0) return;
    const point = toImage(event.clientX, event.clientY);
    if (!point) return;
    const target = event.target as HTMLElement;
    const handle = target.closest("[data-handle]")?.getAttribute("data-handle") as Handle | null;
    const cutId = target.closest("[data-cut]")?.getAttribute("data-cut");

    if (tool === "pick" && !handle) {
      onPick(point.x, point.y);
      return;
    }

    event.currentTarget.setPointerCapture(event.pointerId);

    if (handle && cutId) {
      const cut = cuts.find((item) => item.id === cutId);
      if (!cut) return;
      onSelect(cutId);
      onGestureStart();
      dragRef.current = { kind: "resize", id: cutId, handle, origin: cut };
      return;
    }

    if (cutId) {
      const cut = cuts.find((item) => item.id === cutId);
      if (!cut) return;
      onSelect(cutId);
      onGestureStart();
      dragRef.current = { kind: "move", id: cutId, ox: point.x, oy: point.y, origin: cut };
      return;
    }

    onSelect(null);
    onGestureStart();
    dragRef.current = { kind: "draw", ox: point.x, oy: point.y, x: point.x, y: point.y };
    setDraft({ x: point.x, y: point.y, w: 1, h: 1 });
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    const point = toImage(event.clientX, event.clientY);
    if (!drag || !point) return;
    if (drag.kind === "move") {
      onChange(
        drag.id,
        clampMove(
          {
            x: drag.origin.x + (point.x - drag.ox),
            y: drag.origin.y + (point.y - drag.oy),
            w: drag.origin.w,
            h: drag.origin.h,
          },
          width,
          height,
        ),
      );
      return;
    }
    if (drag.kind === "resize") {
      onChange(drag.id, clampRect(resize(drag.origin, drag.handle, point.x, point.y), width, height));
      return;
    }
    const rect = {
      x: Math.min(drag.ox, point.x),
      y: Math.min(drag.oy, point.y),
      w: Math.abs(point.x - drag.ox),
      h: Math.abs(point.y - drag.oy),
    };
    dragRef.current = { ...drag, x: point.x, y: point.y };
    setDraft(rect);
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!drag) return;
    if (drag.kind === "draw") {
      const point = toImage(event.clientX, event.clientY);
      setDraft(null);
      if (!point) {
        onGestureEnd();
        return;
      }
      const rect = clampRect(
        {
          x: Math.min(drag.ox, point.x),
          y: Math.min(drag.oy, point.y),
          w: Math.abs(point.x - drag.ox),
          h: Math.abs(point.y - drag.oy),
        },
        width,
        height,
      );
      if (rect.w >= 12 && rect.h >= 12) onCreate(rect);
      else onGestureEnd();
      return;
    }
    onGestureEnd();
  }

  return (
    <div ref={frameRef} className="relative h-full w-full overflow-hidden bg-surface">
      <div
        className="absolute inset-3"
        style={{
          backgroundImage:
            "linear-gradient(45deg, var(--color-surface-3) 25%, transparent 25%), linear-gradient(-45deg, var(--color-surface-3) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--color-surface-3) 75%), linear-gradient(-45deg, transparent 75%, var(--color-surface-3) 75%)",
          backgroundSize: "24px 24px",
          backgroundPosition: "0 0, 0 12px, 12px -12px, -12px 0",
        }}
      />
      {url ? (
        <div
          className="absolute inset-0 flex items-center justify-center p-3 touch-none"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
        >
          <img
            ref={imgRef}
            src={url}
            alt="캐릭터 시트"
            draggable={false}
            className="pointer-events-none max-h-full min-h-0 max-w-full select-none object-contain"
          />
          {frame.width > 0 ? (
            <div
              className="absolute"
              style={{ left: frame.left, top: frame.top, width: frame.width, height: frame.height }}
            >
              {cuts.map((cut, index) => {
                const selected = cut.id === selectedId;
                return (
                  <div
                    key={cut.id}
                    data-cut={cut.id}
                    className={cn(
                      "absolute border",
                      selected ? "z-10 cursor-move border-primary" : "cursor-move border-fg/70",
                      !cut.included && "opacity-40",
                    )}
                    style={{
                      left: `${(cut.x / width) * 100}%`,
                      top: `${(cut.y / height) * 100}%`,
                      width: `${(cut.w / width) * 100}%`,
                      height: `${(cut.h / height) * 100}%`,
                    }}
                  >
                    <span className="pointer-events-none absolute top-0 left-0 max-w-full truncate bg-primary px-1 text-xs font-medium text-primary-fg">
                      {index + 1} {cut.name}
                    </span>
                    {selected
                      ? HANDLES.map((handle) => (
                          <span
                            key={handle}
                            data-handle={handle}
                            className={cn(
                              "absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-sm border border-primary-fg bg-primary",
                              handle === "nw" && "top-0 left-0 cursor-nwse-resize",
                              handle === "se" && "top-full left-full cursor-nwse-resize",
                              handle === "ne" && "top-0 left-full cursor-nesw-resize",
                              handle === "sw" && "top-full left-0 cursor-nesw-resize",
                              handle === "n" && "top-0 left-1/2 cursor-ns-resize",
                              handle === "s" && "top-full left-1/2 cursor-ns-resize",
                              handle === "e" && "top-1/2 left-full cursor-ew-resize",
                              handle === "w" && "top-1/2 left-0 cursor-ew-resize",
                            )}
                          />
                        ))
                      : null}
                  </div>
                );
              })}
              {draft ? (
                <div
                  className="pointer-events-none absolute border border-dashed border-primary bg-primary/20"
                  style={{
                    left: `${(draft.x / width) * 100}%`,
                    top: `${(draft.y / height) * 100}%`,
                    width: `${(draft.w / width) * 100}%`,
                    height: `${(draft.h / height) * 100}%`,
                  }}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="absolute inset-0 grid place-items-center px-6 text-center">
          <p className="text-sm text-muted">시트를 열거나 샘플로 컷 나누기를 시작하세요.</p>
        </div>
      )}
    </div>
  );
}
