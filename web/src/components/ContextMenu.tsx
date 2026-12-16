/**
 * Own context menu for photos (right click, or press and hold on the iPad/iPhone) instead of the browser's
 * "save image / share / copy" menu.
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ClipboardCopy, ClipboardPaste, Columns2, ExternalLink, Flag, FlagOff, Layers, Maximize, RotateCcw, SlidersHorizontal, Undo2 } from "lucide-react";
import { api, type AssetInfo } from "../lib/api";
import { copySettings, DEFAULT_COPY_GROUPS, fetchRecipes, pasteSettings, resetMany } from "../lib/actions";
import { openCompare, openSeries, setFlag, setRating } from "../lib/cull";
import { seriesMap } from "../lib/filters";
import { getState, setState } from "../lib/store";
import { Stars } from "./Cull";
import { cn, toast } from "./ui";

type Menu = { x: number; y: number; id: string } | null;
let menu: Menu = null;
const subs = new Set<() => void>();
const set = (m: Menu) => {
  menu = m;
  subs.forEach((f) => f());
};

/** Opens the menu for a photo. A photo outside the selection becomes the selection (like Lightroom). */
export function openPhotoMenu(id: string, x: number, y: number) {
  const s = getState();
  if (!s.selection.includes(id)) setState({ selection: [id], current: id, anchor: id });
  set({ x, y, id });
}

/** Long press for touch: call from pointer handlers; returns true when the press became a menu. */
export function useLongPress(id: string) {
  const t = useRef<{ timer: number; x: number; y: number; fired: boolean } | null>(null);
  const fired = useRef(false);
  const clear = () => {
    if (t.current) window.clearTimeout(t.current.timer);
    t.current = null;
  };
  return {
    onPointerDown: (e: React.PointerEvent) => {
      fired.current = false;
      if (e.pointerType === "mouse") return;
      const x = e.clientX;
      const y = e.clientY;
      clear();
      t.current = {
        x,
        y,
        fired: false,
        timer: window.setTimeout(() => {
          fired.current = true;
          navigator.vibrate?.(10);
          openPhotoMenu(id, x, y);
        }, 480),
      };
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (t.current && Math.hypot(e.clientX - t.current.x, e.clientY - t.current.y) > 10) clear();
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      clear();
      if (!fired.current) openPhotoMenu(id, e.clientX, e.clientY);
      fired.current = true;
    },
    /** The click that ends a long press must not open the photo. */
    consumed: () => {
      const f = fired.current;
      fired.current = false;
      return f;
    },
  };
}

export function PhotoMenu() {
  const m = useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => menu,
  );
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  useLayoutEffect(() => {
    if (!m || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(m.x, window.innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(m.y, window.innerHeight - r.height - 8)),
    });
  }, [m]);
  useEffect(() => {
    if (!m) return;
    const close = (e: KeyboardEvent) => e.key === "Escape" && set(null);
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [m]);
  if (!m) return null;
  const s = getState();
  const ids = s.selection.includes(m.id) ? s.selection : [m.id];
  const many = ids.length > 1;
  const a = s.assets.find((x) => x.id === m.id);
  if (!a) return null;
  const sel = s.assets.filter((x) => ids.includes(x.id));
  const series = seriesMap(s.assets).get(m.id);
  const rating = sel.every((x) => (x.rating ?? 0) === (a.rating ?? 0)) ? (a.rating ?? 0) : 0;
  const flag = sel.every((x) => x.flag === a.flag) ? a.flag : 0;
  const run = (f: () => unknown) => () => {
    set(null);
    void f();
  };
  const Item = ({ icon, label, onClick, danger }: { icon: React.ReactNode; label: string; onClick: () => void; danger?: boolean }) => (
    <button
      onClick={run(onClick)}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-surface-3 touch:py-2.5 touch:text-[15px]",
        danger ? "text-danger" : "text-fg",
      )}
    >
      <span className="text-muted [&>svg]:size-4">{icon}</span>
      {label}
    </button>
  );
  return createPortal(
    <div className="fixed inset-0 z-[55]" onPointerDown={(e) => e.target === e.currentTarget && set(null)} onContextMenu={(e) => (e.preventDefault(), set(null))}>
      <div
        ref={ref}
        style={pos}
        className="animate-fade-up absolute w-64 rounded-xl border border-line bg-surface p-1.5 shadow-float select-none touch:w-72"
        onContextMenu={(e) => e.preventDefault()}
      >
        <div className="truncate px-2.5 pt-1 pb-1.5 text-[11.5px] font-semibold text-subtle touch:text-[13px]">{many ? `${ids.length} Fotos` : a.name}</div>
        <div className="flex items-center justify-between px-1.5 pb-1">
          <Stars value={rating} onChange={(n) => (set(null), void setRating(ids, n))} />
        </div>
        <div className="my-1 h-px bg-line" />
        {flag !== 1 && <Item icon={<Flag />} label="Markieren (M)" onClick={() => setFlag(ids, 1)} />}
        {flag !== -1 && <Item icon={<FlagOff />} label="Ablehnen (X)" onClick={() => setFlag(ids, -1)} />}
        {(flag !== 0 || many) && <Item icon={<Undo2 />} label="Markierung aufheben (U)" onClick={() => setFlag(ids, 0)} />}
        <div className="my-1 h-px bg-line" />
        {!many && <Item icon={<SlidersHorizontal />} label="Entwickeln" onClick={() => setState({ current: a.id, selection: [a.id], module: "develop", view: "grid" })} />}
        <Item icon={<Maximize />} label="Sichten (Vollbild)" onClick={() => setState({ current: a.id, module: "library", view: "loupe" })} />
        {series && <Item icon={<Layers />} label={`Serie anzeigen (${series.ids.length} Fotos)`} onClick={() => openSeries(series.ids, a.id)} />}
        {many && ids.length <= 4 && <Item icon={<Columns2 />} label="Vergleichen" onClick={() => openCompare(ids)} />}
        <div className="my-1 h-px bg-line" />
        {!many && a.edited && (
          <Item
            icon={<ClipboardCopy />}
            label="Einstellungen kopieren"
            onClick={async () => {
              const r = (await fetchRecipes([a.id]))[a.id];
              if (r) copySettings(r, DEFAULT_COPY_GROUPS);
            }}
          />
        )}
        {s.clipboard && <Item icon={<ClipboardPaste />} label={many ? `Einstellungen einfügen (${ids.length})` : "Einstellungen einfügen"} onClick={() => pasteSettings(ids)} />}
        {sel.some((x) => x.edited) && (
          <Item
            icon={<RotateCcw />}
            label={many ? `Bearbeitung zurücksetzen (${ids.length})` : "Bearbeitung zurücksetzen"}
            danger
            onClick={() => confirm(many ? `Bearbeitung von ${ids.length} Fotos zurücksetzen?` : "Bearbeitung zurücksetzen?") && resetMany(ids)}
          />
        )}
        {!many && (
          <Item
            icon={<ExternalLink />}
            label="In Immich öffnen"
            onClick={async () => {
              // open the window right away (pop-up blockers), then point it at Immich
              const w = window.open("", "_blank");
              try {
                const info = await api<AssetInfo>(`/api/assets/${a.id}/info`);
                if (info.immichLink && w) w.location.href = info.immichLink;
                else w?.close();
              } catch (e) {
                w?.close();
                toast((e as Error).message, "error");
              }
            }}
          />
        )}
      </div>
    </div>,
    document.body,
  );
}
