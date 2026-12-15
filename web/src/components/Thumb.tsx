import { memo } from "react";
import { Star } from "lucide-react";
import { thumbUrl, type LibAsset } from "../lib/api";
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
}: {
  a: LibAsset;
  selected: boolean;
  current: boolean;
  size: number;
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick?: () => void;
  compact?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      style={{ width: size, height: size }}
      className={cn(
        "group relative flex shrink-0 items-center justify-center overflow-hidden rounded-xl border transition",
        current ? "border-accent bg-surface-3 ring-2 ring-accent/50" : selected ? "border-accent/60 bg-surface-3" : "border-line bg-surface-2 hover:bg-surface-3",
      )}
    >
      <img
        src={thumbUrl(a.id, a.edited)}
        loading="lazy"
        decoding="async"
        draggable={false}
        alt=""
        className={cn("max-h-[86%] max-w-[86%] object-contain shadow-[0_6px_18px_-8px_rgba(0,0,0,0.8)]", compact && "max-h-[90%] max-w-[90%]")}
      />
      {!compact && (
        <div className="pointer-events-none absolute inset-x-1.5 top-1.5 flex items-center gap-1">
          <span className={cn("rounded px-1 text-[9px] font-bold tracking-wide", a.raw ? "bg-accent/85 text-white" : "bg-black/50 text-white/75")}>{extLabel(a.name)}</span>
          {a.edited && <span className="rounded bg-success/85 px-1 text-[9px] font-bold text-black/80">BEARB.</span>}
          <span className="flex-1" />
          {a.favorite && <Star className="size-3 fill-warning text-warning" />}
        </div>
      )}
      {compact && a.edited && <span className="absolute right-1 bottom-1 size-1.5 rounded-full bg-success" />}
      {!compact && (
        <div className="pointer-events-none absolute inset-x-1.5 bottom-1 truncate text-left text-[10px] text-subtle opacity-0 transition group-hover:opacity-100">{a.name}</div>
      )}
    </button>
  );
});
