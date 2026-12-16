import { memo, useEffect, useState } from "react";
import { Check, Flag, FlagOff, Star } from "lucide-react";
import { thumbUrl, type LibAsset } from "../lib/api";
import { isBlurry, type SeriesInfo } from "../lib/filters";
import { FocusBadges } from "./Cull";
import { usePhotoPress } from "./ContextMenu";
import { cn } from "./ui";

export function extLabel(name: string) {
  const m = /\.([^.]+)$/.exec(name);
  return m ? m[1].toUpperCase() : "";
}

/** Grid / filmstrip cell. */
export const Thumb = memo(function Thumb({
  a,
  selected,
  current,
  size,
  onClick,
  onDoubleClick,
  compact,
  fill,
  series,
}: {
  a: LibAsset;
  selected: boolean;
  current: boolean;
  size: number;
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick?: () => void;
  compact?: boolean;
  /** Phone grid: square, edge to edge, image cropped like the Photos app. */
  fill?: boolean;
  /** Burst the photo belongs to (badges). */
  series?: SeriesInfo;
}) {
  // re-render when a new edited thumbnail for this photo was uploaded
  const [, bump] = useState(0);
  useEffect(() => {
    const h = (e: Event) => (e as CustomEvent<string>).detail === a.id && bump((n) => n + 1);
    window.addEventListener("immerse:thumb", h);
    return () => window.removeEventListener("immerse:thumb", h);
  }, [a.id]);
  const press = usePhotoPress(a.id);
  const marks = a.flag !== 0 || !!a.rating || !!series || isBlurry(a, series);
  return (
    <button
      type="button"
      onClick={(e) => !press.consumed() && onClick(e)}
      onDoubleClick={onDoubleClick}
      onPointerDown={press.onPointerDown}
      onPointerMove={press.onPointerMove}
      onPointerUp={press.onPointerUp}
      onPointerCancel={press.onPointerCancel}
      onContextMenu={press.onContextMenu}
      style={{ width: size, height: size }}
      className={cn(
        "group relative flex shrink-0 items-center justify-center overflow-hidden border transition",
        fill ? "rounded-[3px]" : "rounded-xl",
        current
          ? "border-accent bg-surface-3 ring-2 ring-accent/50"
          : selected
            ? "border-accent/60 bg-surface-3"
            : "border-line bg-surface-2 hover:bg-surface-3",
      )}
    >
      <img
        src={thumbUrl(a.id, a.edited)}
        loading="lazy"
        decoding="async"
        draggable={false}
        alt=""
        className={cn(
          fill ? "h-full w-full object-cover" : "max-h-[86%] max-w-[86%] object-contain shadow-[0_6px_18px_-8px_rgba(0,0,0,0.8)]",
          compact && "max-h-[90%] max-w-[90%]",
          a.flag === -1 && "opacity-35",
        )}
      />
      {!compact && (
        <div className="pointer-events-none absolute inset-x-1.5 top-1.5 flex items-center gap-1">
          <span
            className={cn(
              "rounded px-1 text-[9px] font-bold tracking-wide touch:text-[10.5px]",
              a.raw ? "bg-white/85 text-black" : "bg-black/50 text-white/75",
            )}
          >
            {extLabel(a.name)}
          </span>
          {a.edited && <span className="rounded bg-success/85 px-1 text-[9px] font-bold text-black/80 touch:text-[10.5px]">BEARB.</span>}
          <span className="flex-1" />
          {a.favorite && <Star className="size-3 fill-warning text-warning" />}
        </div>
      )}
      {!compact && marks && (
        <div className="pointer-events-none absolute inset-x-1.5 bottom-1.5 flex items-center gap-1">
          {!!a.rating && (
            <span className="flex items-center gap-px rounded bg-black/55 px-1 py-px">
              {Array.from({ length: a.rating }, (_, i) => (
                <Star key={i} className="size-2.5 fill-white text-white touch:size-3" />
              ))}
            </span>
          )}
          <FocusBadges a={a} series={series} className="min-w-0 overflow-hidden" clickable />
          <span className="flex-1" />
          {a.flag === 1 && (
            <span className="rounded bg-white/90 p-0.5 text-black" title="Markiert">
              <Flag className="size-3 touch:size-3.5" />
            </span>
          )}
          {a.flag === -1 && (
            <span className="rounded bg-danger/90 p-0.5 text-black" title="Abgelehnt">
              <FlagOff className="size-3 touch:size-3.5" />
            </span>
          )}
        </div>
      )}
      {compact && a.flag !== 0 && (
        <span className={cn("absolute top-1 left-1 rounded p-px", a.flag === 1 ? "bg-white/90 text-black" : "bg-danger/90 text-black")}>
          {a.flag === 1 ? <Flag className="size-2.5" /> : <FlagOff className="size-2.5" />}
        </span>
      )}
      {compact && !!a.rating && (
        <span className="absolute bottom-1 left-1 rounded bg-black/55 px-0.5 text-[9px] leading-tight font-bold text-white">{a.rating}★</span>
      )}
      {fill && selected && (
        <span className="absolute top-1.5 right-1.5 flex size-6 items-center justify-center rounded-full bg-white text-black shadow">
          <Check className="size-4" />
        </span>
      )}
      {compact && a.edited && <span className="absolute right-1 bottom-1 size-1.5 rounded-full bg-success" />}
      {!compact && !marks && (
        <div className="pointer-events-none absolute inset-x-1.5 bottom-1 truncate text-left text-[10px] text-subtle opacity-0 transition group-hover:opacity-100">
          {a.name}
        </div>
      )}
    </button>
  );
});
