/**
 * Culling: loupe (one photo, full screen, keys or swipes), compare (2–4 photos side by side with a shared
 * zoom), the rating controls and the global rating keys (P/X/U, 0–5).
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ChevronLeft, ChevronRight, Columns2, Crosshair, Flag, FlagOff, Layers, Loader2, Star, Undo2, X, ZoomIn, ZoomOut } from "lucide-react";
import { type LibAsset } from "../lib/api";
import { cullTargets, openCompare, openLoupe, openSeries, setFavorite, setFlag, setRating, sortSeries, trashPhotos, undo, undoAction } from "../lib/cull";
import { isBlurry, seriesMap, type SeriesInfo } from "../lib/filters";
import { measure, onSharpProgress, sharpProgress } from "../lib/sharpness";
import { getState, setState, useApp, visibleAssets } from "../lib/store";
import { useLayout } from "../lib/layout";
import { cn, IconButton, toast, Toggle } from "./ui";
import { InfoButton } from "./PhotoInfo";
import { openPhotoMenu, PhotoButton } from "./ContextMenu";
import { onMenu } from "./Menu";

// ---- Controls -------------------------------------------------------------------------------

/** Five stars; clicking the current rating again clears it. */
export function Stars({ value, onChange, size = "md" }: { value: number; onChange: (n: number) => void; size?: "sm" | "md" | "lg" }) {
  const s = size === "lg" ? "size-7" : size === "md" ? "size-5" : "size-3.5";
  return (
    <div className="flex items-center">
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          title={`${n} ${n === 1 ? "Stern" : "Sterne"} (${n})`}
          onClick={(e) => {
            e.stopPropagation();
            onChange(n === value ? 0 : n);
          }}
          className={cn("flex items-center justify-center", size === "lg" ? "p-1.5" : "p-0.5 touch:p-1.5")}
        >
          <Star className={cn(s, n <= value ? "fill-fg text-fg" : "text-subtle")} />
        </button>
      ))}
    </div>
  );
}

export function FlagButtons({ value, onChange, big }: { value: number; onChange: (f: number) => void; big?: boolean }) {
  const cls = big ? "size-12 rounded-xl [&>svg]:size-6" : "size-8 rounded-lg touch:size-10";
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        title="Ablehnen (X)"
        onClick={(e) => {
          e.stopPropagation();
          onChange(value === -1 ? 0 : -1);
        }}
        className={cn("flex items-center justify-center transition", cls, value === -1 ? "bg-danger-soft text-danger" : "text-muted hover:bg-surface-2 hover:text-fg")}
      >
        <FlagOff className="size-4" />
      </button>
      <button
        type="button"
        title="Markieren (M)"
        onClick={(e) => {
          e.stopPropagation();
          onChange(value === 1 ? 0 : 1);
        }}
        className={cn("flex items-center justify-center transition", cls, value === 1 ? "bg-accent text-accent-fg" : "text-muted hover:bg-surface-2 hover:text-fg")}
      >
        <Flag className="size-4" />
      </button>
    </div>
  );
}

/** Small badges: series position, sharpest of the series, possibly out of focus. */
export function FocusBadges({ a, series, className, clickable }: { a: LibAsset; series?: SeriesInfo; className?: string; clickable?: boolean }) {
  const best = series?.best === a.id;
  const blurry = isBlurry(a, series);
  if (!series && !blurry) return null;
  return (
    <span className={cn("flex items-center gap-1", className)}>
      {series && (
        <span
          className={cn(
            "flex items-center gap-0.5 rounded bg-black/55 px-1 text-[9.5px] font-semibold text-white/85 touch:text-[11px]",
            clickable && "pointer-events-auto cursor-pointer py-0.5 hover:bg-black/80 touch:px-1.5 touch:py-1",
          )}
          title={clickable ? "Serie anzeigen" : "Serie (kurz nacheinander aufgenommen)"}
          onClick={
            clickable
              ? (e) => {
                  e.stopPropagation();
                  openSeries(series.ids, a.id);
                }
              : undefined
          }
        >
          <Layers className="size-2.5" />
          {series.ids.indexOf(a.id) + 1}/{series.ids.length}
        </span>
      )}
      {best && (
        <span className="flex items-center gap-0.5 rounded bg-white/85 px-1 text-[9.5px] font-bold text-black touch:text-[11px]" title="Schärfstes Foto der Serie">
          <Crosshair className="size-2.5" />
          Schärfstes
        </span>
      )}
      {blurry && (
        <span className="rounded bg-warning/85 px-1 text-[9.5px] font-bold text-black touch:text-[11px]" title="Wirkt unscharf">
          unscharf?
        </span>
      )}
    </span>
  );
}

// ---- Keys -----------------------------------------------------------------------------------

const DIGIT = /^(?:Digit|Numpad)([0-5])$/;

/** Global rating keys (library, loupe, compare and Develop) and the culling views' own keys. */
export function useCullKeys() {
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input, textarea, select, [contenteditable]")) return;
      // ⌘Z / Ctrl+Z in the library takes back ratings and flags (Develop has its own history)
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z" && getState().module === "library") {
        e.preventDefault();
        return void undo();
      }
      // ⌘⌫ (as in the file manager) moves to the trash as well
      if ((e.metaKey || e.ctrlKey) && e.key === "Backspace" && getState().module === "library") {
        e.preventDefault();
        return void trashPhotos(cullTargets());
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const s = getState();
      const mods = { shiftKey: e.shiftKey, capsLock: e.getModifierState?.("CapsLock") };
      const k = e.key.toLowerCase();
      const digit = DIGIT.exec(e.code);
      if (digit) {
        e.preventDefault();
        void setRating(cullTargets(), Number(digit[1]), mods);
        return;
      }
      if (k === "m") return void setFlag(cullTargets(), 1, mods);
      if (k === "x") return void setFlag(cullTargets(), -1, mods);
      if (k === "u") return void setFlag(cullTargets(), 0, mods);
      if (s.module !== "library") return;
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        return void trashPhotos(cullTargets());
      }
      if (k === "f" && s.scope.kind !== "trash") {
        const ids = cullTargets();
        const on = !s.assets.filter((a) => ids.includes(a.id)).every((a) => a.favorite);
        return void setFavorite(ids, on);
      }
      if (k === "e" && (s.view === "grid" || s.view === "series") && s.current) return openLoupe();
      if (k === "c" && s.view !== "compare") {
        const ids = s.selection.length >= 2 ? s.selection : [];
        if (ids.length >= 2 && ids.length <= 4) openCompare(ids);
        else toast("Zum Vergleichen 2 bis 4 Fotos auswählen");
        return;
      }
      if (s.view === "grid") return;
      if (k === "g") return setState({ view: "grid", back: "grid" });
      if (e.key === "Escape") return setState(s.view === "series" ? { view: "grid", back: "grid" } : { view: s.back });
      if (s.view === "series") return;
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        const d = e.key === "ArrowRight" ? 1 : -1;
        if (s.view === "compare") {
          const i = s.compareIds.indexOf(s.current ?? "");
          setState({ current: s.compareIds[(i + d + s.compareIds.length) % s.compareIds.length] });
        } else step(d);
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);
}

function step(d: number) {
  const s = getState();
  const vis = visibleAssets(s);
  const i = vis.findIndex((a) => a.id === s.current);
  const n = vis[i + d];
  if (n) setState({ current: n.id, selection: [n.id], anchor: n.id });
}

// ---- Photo with zoom ------------------------------------------------------------------------

const preview = (id: string) => `/api/assets/${id}/thumb?size=preview`;
const fullsize = (id: string) => `/api/assets/${id}/thumb?size=fullsize`;

/** Zoom state shared by the panes: relative point of the photo that stays in place. */
type Zoom = { on: boolean; fx: number; fy: number };

function PhotoPane({ a, zoom, setZoom, gestures }: { a: LibAsset; zoom: Zoom; setZoom: (z: Zoom) => void; gestures?: Gestures }) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => setNat(null), [a.id]);
  useEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const drag = useRef<{ x: number; y: number; t: number; id: number; moved: boolean; hold?: number } | null>(null);
  const lastTap = useRef(0);

  // zoomed size: original pixels at device resolution, at least twice the fitted size
  const dpr = window.devicePixelRatio || 1;
  const nw = nat?.w ?? a.width ?? 4000;
  const nh = nat?.h ?? a.height ?? 3000;
  const fit = Math.min(box.w / nw, box.h / nh) || 1;
  const k = Math.max(fit * 2, 1 / dpr);
  const W = nw * k;
  const H = nh * k;
  const left = W <= box.w ? (box.w - W) / 2 : zoom.fx * (box.w - W);
  const top = H <= box.h ? (box.h - H) / 2 : zoom.fy * (box.h - H);

  // pinch (iPad/Mac trackpad, touch) or Ctrl+wheel: spreading zooms in at that point, pinching returns to fit
  const pinchRef = useRef<(dir: number, x?: number, y?: number) => void>(() => {});
  pinchRef.current = (dir, x, y) => {
    if (dir > 0 && !zoom.on) {
      const r = ref.current!.getBoundingClientRect();
      const fx = x == null ? 0.5 : Math.min(1, Math.max(0, (x - r.left) / r.width));
      const fy = y == null ? 0.5 : Math.min(1, Math.max(0, (y - r.top) / r.height));
      setZoom({ on: true, fx, fy });
    } else if (dir < 0 && zoom.on) setZoom({ ...zoom, on: false });
  };
  useEffect(() => {
    const el = ref.current!;
    type GestureEv = Event & { scale: number; clientX?: number; clientY?: number };
    let done = false;
    let acc = 0;
    let accT = 0;
    let lock = 0;
    const g = (ev: Event) => {
      const e = ev as GestureEv;
      e.preventDefault();
      if (e.type === "gesturestart") done = false;
      else if (e.type === "gesturechange" && !done && e.scale && (e.scale > 1.2 || e.scale < 0.83)) {
        done = true;
        pinchRef.current(e.scale > 1 ? 1 : -1, e.clientX, e.clientY);
      }
    };
    const w = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      // one step per pinch: ignore the rest of a running pinch
      if (e.timeStamp < lock) return void (lock = e.timeStamp + 250);
      if (e.timeStamp - accT > 300) acc = 0;
      accT = e.timeStamp;
      acc -= e.deltaY;
      if (Math.abs(acc) > 40) {
        pinchRef.current(Math.sign(acc), e.clientX, e.clientY);
        acc = 0;
        lock = e.timeStamp + 250;
      }
    };
    for (const t of ["gesturestart", "gesturechange", "gestureend"]) el.addEventListener(t, g);
    el.addEventListener("wheel", w, { passive: false });
    return () => {
      for (const t of ["gesturestart", "gesturechange", "gestureend"]) el.removeEventListener(t, g);
      el.removeEventListener("wheel", w);
    };
  }, []);

  const rel = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { fx: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), fy: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  return (
    <div
      ref={ref}
      className={cn("relative h-full w-full touch-none overflow-hidden select-none", zoom.on ? "cursor-zoom-out" : "cursor-zoom-in")}
      onContextMenu={(e) => {
        e.preventDefault();
        openPhotoMenu(a.id, e.clientX, e.clientY);
      }}
      onPointerDown={(e) => {
        const d = { x: e.clientX, y: e.clientY, t: Date.now(), id: e.pointerId, moved: false, hold: undefined as number | undefined };
        // touch: press and hold opens the photo menu
        if (e.pointerType !== "mouse" && !zoom.on)
          d.hold = window.setTimeout(() => {
            if (drag.current !== d || d.moved) return;
            d.moved = true;
            drag.current = null;
            openPhotoMenu(a.id, d.x, d.y);
          }, 500);
        drag.current = d;
        try {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        } catch {
          /* pointer already gone */
        }
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (zoom.on && e.pointerType === "mouse" && !d) setZoom({ ...zoom, ...rel(e) });
        if (!d || d.id !== e.pointerId) return;
        const dx = e.clientX - d.x;
        const dy = e.clientY - d.y;
        if (Math.abs(dx) + Math.abs(dy) > 6) {
          d.moved = true;
          window.clearTimeout(d.hold);
        }
        if (zoom.on && e.pointerType !== "mouse") {
          // touch: drag the photo
          d.x = e.clientX;
          d.y = e.clientY;
          setZoom({
            on: true,
            fx: W > box.w ? Math.min(1, Math.max(0, zoom.fx + dx / (box.w - W))) : 0.5,
            fy: H > box.h ? Math.min(1, Math.max(0, zoom.fy + dy / (box.h - H))) : 0.5,
          });
        }
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        drag.current = null;
        if (!d) return;
        window.clearTimeout(d.hold);
        const dx = e.clientX - d.x;
        const dy = e.clientY - d.y;
        if (!zoom.on && gestures && d.moved && Date.now() - d.t < 800) {
          if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.3) return gestures.nav(dx < 0 ? 1 : -1);
          if (Math.abs(dy) > 50 && Math.abs(dy) > Math.abs(dx) * 1.3) return gestures.flag(dy < 0 ? 1 : -1);
        }
        if (d.moved) return;
        gestures?.tap?.();
        if (e.pointerType === "mouse") return setZoom({ on: !zoom.on, ...rel(e) });
        // touch: double tap zooms
        const now = Date.now();
        if (now - lastTap.current < 320) {
          lastTap.current = 0;
          setZoom({ on: !zoom.on, ...rel(e) });
        } else lastTap.current = now;
      }}
      onPointerCancel={() => (drag.current = null)}
    >
      {!zoom.on ? (
        <img src={preview(a.id)} alt="" draggable={false} className="absolute inset-0 h-full w-full object-contain" />
      ) : (
        <>
          <img src={preview(a.id)} alt="" draggable={false} className="absolute max-w-none" style={{ left, top, width: W, height: H }} />
          <img
            src={fullsize(a.id)}
            alt=""
            draggable={false}
            onLoad={(e) => setNat({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            className="absolute max-w-none"
            style={{ left, top, width: W, height: H }}
          />
        </>
      )}
    </div>
  );
}

type Gestures = { nav: (d: number) => void; flag: (f: number) => void; tap?: () => void };

// ---- Views ----------------------------------------------------------------------------------

export function CullView() {
  const view = useApp((s) => s.view);
  const module = useApp((s) => s.module);
  if (module !== "library" || view === "grid") return null;
  return view === "loupe" ? <Loupe /> : view === "compare" ? <Compare /> : <SeriesReview />;
}

function TopBar({ children }: { children: React.ReactNode }) {
  const view = useApp((s) => s.view);
  const back = useApp((s) => s.back);
  const toSeries = view !== "series" && back === "series";
  return (
    <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-bg/90 px-3 touch:h-14">
      <IconButton
        title={toSeries ? "Zurück zur Serien-Übersicht (Esc)" : "Zurück zum Raster (Esc)"}
        onClick={() => setState(toSeries ? { view: "series" } : { view: "grid", back: "grid" })}
      >
        <X className="size-4" />
      </IconButton>
      {children}
    </div>
  );
}

function Loupe() {
  const layout = useLayout();
  const phone = layout === "phone";
  const vis = useApp(visibleAssets);
  const all = useApp((s) => s.assets);
  const current = useApp((s) => s.current);
  const auto = useApp((s) => s.autoAdvance);
  const i = vis.findIndex((a) => a.id === current);
  const a = vis[i] ?? all.find((x) => x.id === current);
  const series = a ? seriesMap(all).get(a.id) : undefined;
  const [zoom, setZoom] = useState<Zoom>({ on: false, fx: 0.5, fy: 0.5 });
  const [flash, setFlash] = useState<{ n: number; icon: React.ReactNode } | null>(null);
  useEffect(() => setZoom((z) => ({ ...z, on: false })), [current]);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 650);
    return () => clearTimeout(t);
  }, [flash]);

  // keys of the loupe itself (rating keys are global)
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input, textarea, select")) return;
      if (e.key === "z" || e.key === " ") {
        e.preventDefault();
        setZoom((z) => ({ ...z, on: !z.on }));
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  // measure focus of this photo, its series and the next ones; preload neighbours
  useEffect(() => {
    if (!a) return;
    measure([a.id, ...(series?.ids ?? [])], true);
    measure(vis.slice(i + 1, i + 6).map((x) => x.id));
    for (const n of [vis[i + 1], vis[i - 1]]) if (n) new Image().src = preview(n.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a?.id]);

  // a filter can empty the list while the loupe is open
  if (!a)
    return (
      <div className="fixed inset-0 z-40 flex flex-col bg-canvas pt-[var(--top-strip,0px)]">
        <TopBar>
          <span className="text-muted">Keine Fotos</span>
        </TopBar>
      </div>
    );

  // buttons toggle, swipes always set
  const flag = (f: number, toggle = true) => {
    const fl = toggle && a.flag === f ? 0 : f;
    void setFlag([a.id], fl);
    setFlash({ n: Date.now(), icon: fl === 1 ? <Flag className="size-14" /> : fl === -1 ? <FlagOff className="size-14 text-danger" /> : <X className="size-14" /> });
  };
  const keepBest = async () => {
    if (!series?.best) return toast("Serie wird noch auf Schärfe geprüft …");
    const r = await sortSeries(series.ids);
    if (r.rejected) toast(`Schärfstes markiert, ${r.rejected} abgelehnt`, "success", undoAction);
    else toast("Nichts zu tun: Fotos der Serie sind schon markiert");
  };
  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-canvas pt-[var(--top-strip,0px)] pb-[env(safe-area-inset-bottom)]">
      <TopBar>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold touch:text-[15px]">{a.name}</div>
          <div className="flex items-center gap-2 text-[11px] text-subtle tabular-nums touch:text-[12.5px]">
            <span>
              {i + 1} / {vis.length}
            </span>
            {!phone && a.camera && <span className="truncate">{a.camera}</span>}
            <FocusBadges a={a} series={series} />
          </div>
        </div>
        {series && (
          <IconButton title="Ganze Serie nebeneinander" onClick={() => openSeries(series.ids, a.id)}>
            <Columns2 className="size-4" />
          </IconButton>
        )}
        <IconButton title="Zoom (Z, Klick oder Doppeltippen)" active={zoom.on} onClick={() => setZoom({ ...zoom, on: !zoom.on })}>
          {zoom.on ? <ZoomOut className="size-4" /> : <ZoomIn className="size-4" />}
        </IconButton>
        <InfoButton />
        <Toggle
          checked={auto}
          onChange={(v) => setState({ autoAdvance: v })}
          label={<span className="text-[12px] whitespace-nowrap text-muted touch:text-[14px]">{phone ? "Weiter" : "Auto-Weiter"}</span>}
        />
      </TopBar>
      <div className="relative min-h-0 flex-1">
        <PhotoPane
          a={a}
          zoom={zoom}
          setZoom={setZoom}
          gestures={{
            nav: (d) => step(d),
            flag: (f) => flag(f, false),
          }}
        />
        {!phone && i > 0 && (
          <button className="absolute top-1/2 left-2 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white/80 hover:bg-black/60" onClick={() => step(-1)} title="Vorheriges (←)">
            <ChevronLeft className="size-5" />
          </button>
        )}
        {!phone && i < vis.length - 1 && (
          <button className="absolute top-1/2 right-2 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white/80 hover:bg-black/60" onClick={() => step(1)} title="Nächstes (→)">
            <ChevronRight className="size-5" />
          </button>
        )}
        {flash && (
          <div key={flash.n} className="animate-fade-up pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="rounded-3xl bg-black/55 p-6 text-white">{flash.icon}</div>
          </div>
        )}
      </div>
      {series && <SeriesStrip series={series} current={a.id} />}
      <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-4 gap-y-1 border-t border-line bg-bg/90 px-3 py-2">
        <FlagButtons value={a.flag} onChange={(f) => flag(f === 0 ? a.flag : f)} big={layout !== "desktop"} />
        <Stars value={a.rating ?? 0} onChange={(n) => void setRating([a.id], n)} size={layout === "desktop" ? "md" : "lg"} />
        {series && (
          <button onClick={() => void keepBest()} className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-semibold text-muted hover:bg-surface-2 hover:text-fg touch:text-[14px]" title="Schärfstes Foto der Serie markieren, die anderen ablehnen">
            <Crosshair className="size-4" />
            Schärfstes behalten
          </button>
        )}
        {layout === "desktop" && <span className="text-[11px] text-subtle">M markieren · X ablehnen · U aufheben · 0–5 Sterne · Umschalt = weiter</span>}
        {layout !== "desktop" && <span className="w-full text-center text-[11.5px] text-subtle">↑ markieren · ↓ ablehnen · ← → blättern · 2× tippen = Zoom</span>}
      </div>
    </div>
  );
}

function Compare() {
  const layout = useLayout();
  const ids = useApp((s) => s.compareIds);
  const all = useApp((s) => s.assets);
  const current = useApp((s) => s.current);
  const list = useMemo(() => ids.map((id) => all.find((a) => a.id === id)).filter((a): a is LibAsset => !!a), [ids, all]);
  const [zoom, setZoom] = useState<Zoom>({ on: false, fx: 0.5, fy: 0.5 });
  const series = seriesMap(all);
  useEffect(() => measure(ids, true), [ids]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input, textarea, select")) return;
      if (e.key === "z" || e.key === " ") {
        e.preventDefault();
        setZoom((z) => ({ ...z, on: !z.on }));
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);
  // sharpest of the compared photos (once all are measured)
  const best = list.length >= 2 && list.every((a) => a.sharp !== null) ? list.reduce((b, a) => ((a.sharp ?? 0) > (b.sharp ?? 0) ? a : b)).id : null;
  const portrait = window.innerHeight > window.innerWidth;
  const n = list.length;
  const cols =
    layout === "phone" && portrait ? (n <= 2 ? 1 : 2) : n === 4 ? 2 : n <= 3 ? n : n <= 6 ? 3 : Math.ceil(Math.sqrt(n));
  const isSeries = n >= 2 && n === (series.get(list[0].id)?.ids.length ?? 0) && list.every((a) => series.get(a.id)?.key === series.get(list[0].id)?.key);
  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-canvas pt-[var(--top-strip,0px)] pb-[env(safe-area-inset-bottom)]">
      <TopBar>
        <span className="flex-1 text-[13px] font-semibold touch:text-[15px]">
          {isSeries ? "Serie" : "Vergleich"} · {list.length} Fotos
        </span>
        {isSeries && (
          <button
            onClick={async () => {
              if (!list.every((a) => a.sharp !== null)) return toast("Serie wird noch auf Schärfe geprüft …");
              const r = await sortSeries(ids);
              if (r.rejected) toast(`Schärfstes markiert, ${r.rejected} abgelehnt`, "success", undoAction);
              else toast("Nichts zu tun: Fotos sind schon markiert");
            }}
            className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-semibold text-muted hover:bg-surface-2 hover:text-fg touch:text-[14px]"
            title="Schärfstes Foto markieren, die anderen ablehnen"
          >
            <Crosshair className="size-4" />
            Schärfstes behalten
          </button>
        )}
        <IconButton title="Gemeinsamer Zoom (Z, Klick oder Doppeltippen)" active={zoom.on} onClick={() => setZoom({ ...zoom, on: !zoom.on })}>
          {zoom.on ? <ZoomOut className="size-4" /> : <ZoomIn className="size-4" />}
        </IconButton>
      </TopBar>
      <div className="grid min-h-0 flex-1 gap-1 p-1" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridAutoRows: "minmax(0, 1fr)" }}>
        {list.map((a) => (
          <div
            key={a.id}
            onPointerDownCapture={() => current !== a.id && setState({ current: a.id })}
            className={cn("relative flex min-h-0 flex-col overflow-hidden rounded-lg border-2", a.id === current ? "border-accent" : "border-transparent", a.flag === -1 && "opacity-60")}
          >
            <div className="min-h-0 flex-1">
              <PhotoPane a={a} zoom={zoom} setZoom={setZoom} />
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-x-2 bg-bg/85 px-2 py-1">
              <FlagButtons value={a.flag} onChange={(f) => void setFlag([a.id], f)} />
              <Stars value={a.rating ?? 0} onChange={(n) => void setRating([a.id], n)} size="sm" />
              <span className="min-w-0 flex-1 truncate text-right text-[11px] text-subtle touch:text-[12.5px]">{a.name}</span>
              {best === a.id && (
                <span className="flex items-center gap-0.5 rounded bg-white/85 px-1 text-[10px] font-bold text-black touch:text-[11.5px]">
                  <Crosshair className="size-3" /> Schärfstes
                </span>
              )}
              {best !== a.id && <FocusBadges a={a} series={isSeries ? undefined : series.get(a.id)} />}
              {list.length > 2 && (
                <button className="text-subtle hover:text-fg" title="Aus dem Vergleich nehmen" onClick={() => setState((s) => ({ compareIds: s.compareIds.filter((x) => x !== a.id) }))}>
                  <X className="size-3.5" />
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** All photos of the series in the loupe, to jump between them (sharpest marked). */
function SeriesStrip({ series, current }: { series: SeriesInfo; current: string }) {
  const all = useApp((s) => s.assets);
  const byId = useMemo(() => new Map(all.map((a) => [a.id, a])), [all]);
  return (
    <div className="scroll-thin flex shrink-0 items-center gap-1.5 overflow-x-auto border-t border-line bg-bg/90 px-3 py-1.5">
      <span className="flex shrink-0 items-center gap-1 pr-1 text-[11px] font-semibold text-subtle touch:text-[12.5px]">
        <Layers className="size-3.5" />
        Serie
      </span>
      {series.ids.map((id) => {
        const x = byId.get(id);
        if (!x) return null;
        return (
          <PhotoButton
            key={id}
            id={id}
            onClick={() => setState({ current: id, selection: [id], anchor: id })}
            className={cn(
              "relative h-12 w-16 shrink-0 overflow-hidden rounded-md border-2 touch:h-14 touch:w-20",
              id === current ? "border-accent" : "border-transparent opacity-80 hover:opacity-100",
            )}
          >
            <img src={`/api/assets/${id}/thumb`} alt="" draggable={false} className={cn("h-full w-full object-cover", x.flag === -1 && "opacity-35")} />
            {series.best === id && <Crosshair className="absolute top-0.5 right-0.5 size-3.5 rounded-full bg-white p-px text-black" />}
            {x.flag === 1 && <Flag className="absolute bottom-0.5 left-0.5 size-3.5 rounded bg-white p-px text-black" />}
            {x.flag === -1 && <FlagOff className="absolute bottom-0.5 left-0.5 size-3.5 rounded bg-danger p-px text-black" />}
          </PhotoButton>
        );
      })}
    </div>
  );
}

// ---- Series overview ------------------------------------------------------------------------

/** Every series of the loaded photos as a row, to check (and fix) what "Serien vorsortieren" did. */
function SeriesReview() {
  const layout = useLayout();
  const all = useApp((s) => s.assets);
  const current = useApp((s) => s.current);
  const map = useMemo(() => seriesMap(all), [all]);
  const byId = useMemo(() => new Map(all.map((a) => [a.id, a])), [all]);
  // newest first, like the grid
  const list = useMemo(() => {
    const seen = new Set<string>();
    const out: SeriesInfo[] = [];
    for (const a of all) {
      const s = map.get(a.id);
      if (s && !seen.has(s.key)) {
        seen.add(s.key);
        out.push(s);
      }
    }
    return out;
  }, [all, map]);
  const [onlyOpen, setOnlyOpen] = useState(false);
  // Series longer than a quick burst are only found by comparing the pictures, so every photo of the
  // scope is measured (series members first); the list grows while that runs.
  const progress = useSyncExternalStore(onSharpProgress, sharpProgress);
  useEffect(() => {
    measure(list.flatMap((s) => s.ids), true);
    measure(all.map((a) => a.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all.length]);
  const shown = onlyOpen ? list.filter((s) => s.ids.some((id) => byId.get(id)?.flag === 0)) : list;
  const sortAll = async () => {
    if (progress.left > 0 || list.some((s) => !s.best)) return toast("Bildvergleich läuft noch – danach sind alle Serien vollständig");
    const r = await sortSeries();
    if (r.rejected) toast(`${r.series} Serien: Schärfstes markiert, ${r.rejected} abgelehnt`, "success", undoAction);
    else toast("Keine Serie mit unmarkierten Fotos");
  };
  const keepBest = async (ser: SeriesInfo) => {
    if (!ser.best) return toast("Serie wird noch auf Schärfe geprüft …");
    const r = await sortSeries(ser.ids);
    if (r.rejected) toast(`Schärfstes markiert, ${r.rejected} abgelehnt`, "success", undoAction);
    else toast("Nichts zu tun: alle Fotos sind schon markiert");
  };
  const h = layout === "phone" ? 96 : layout === "tablet" ? 150 : 132;
  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-canvas pt-[var(--top-strip,0px)] pb-[env(safe-area-inset-bottom)]">
      <TopBar>
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold touch:text-[15px]">Serien · {list.length}</span>
        <Toggle
          checked={onlyOpen}
          onChange={setOnlyOpen}
          label={<span className="text-[12px] whitespace-nowrap text-muted touch:text-[14px]">{layout === "phone" ? "Offene" : "Nur offene"}</span>}
        />
        <IconButton title="Rückgängig (⌘Z)" onClick={() => void undo()}>
          <Undo2 className="size-4" />
        </IconButton>
        <button
          onClick={() => void sortAll()}
          className="flex items-center gap-1.5 rounded-lg bg-surface-2 px-2.5 py-1.5 text-[12px] font-semibold text-fg hover:bg-surface-3 touch:text-[14px]"
          title="In jeder Serie das schärfste Foto markieren und die übrigen ablehnen (nur unmarkierte Fotos)"
        >
          <Crosshair className="size-4" />
          {layout === "phone" ? "Vorsortieren" : "Alle vorsortieren"}
        </button>
      </TopBar>
      {progress.left > 0 && (
        <div className="flex shrink-0 items-center gap-2 border-b border-line bg-surface/60 px-3 py-1.5 text-[12px] text-muted touch:px-4 touch:text-[13.5px]">
          <Loader2 className="size-3.5 animate-spin" />
          <span className="tabular-nums">
            Bildvergleich {progress.done}/{progress.done + progress.left}
          </span>
          <span className="text-subtle">– Serien werden noch ergänzt</span>
          <span className="ml-auto h-1 w-32 overflow-hidden rounded-full bg-surface-3">
            <span className="block h-full bg-accent" style={{ width: `${(100 * progress.done) / Math.max(1, progress.done + progress.left)}%` }} />
          </span>
        </div>
      )}
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        {!shown.length && (
          <p className="p-6 text-center text-muted">
            {list.length ? "Alle Serien sind markiert." : progress.left > 0 ? "Suche Serien …" : "Keine Serien gefunden."}
          </p>
        )}
        {shown.map((ser, n) => {
          const first = byId.get(ser.ids[0]);
          return (
            <section
              key={ser.key}
              className="border-b border-line px-3 py-2.5 touch:px-4"
              onContextMenu={onMenu(() => [
                { heading: `Serie ${n + 1} · ${ser.ids.length} Fotos` },
                { label: "Serie ansehen", icon: <Columns2 />, onClick: () => openSeries(ser.ids) },
                { label: "Schärfstes behalten", icon: <Crosshair />, onClick: () => keepBest(ser) },
                { label: "Alle markieren", icon: <Flag />, onClick: () => setFlag(ser.ids, 1) },
                { label: "Alle ablehnen", icon: <FlagOff />, onClick: () => setFlag(ser.ids, -1) },
                { label: "Markierungen aufheben", icon: <Undo2 />, onClick: () => setFlag(ser.ids, 0) },
                "-",
                { label: "Rückgängig", icon: <Undo2 />, hint: "⌘Z", onClick: () => undo() },
              ])}
            >
              <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-[12.5px] font-semibold touch:text-[14.5px]">
                  Serie {n + 1} · {ser.ids.length} Fotos
                </span>
                {first && (
                  <span className="text-[11.5px] text-subtle tabular-nums touch:text-[13px]">
                    {new Date(first.date).toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "medium" })}
                  </span>
                )}
                <span className="flex-1" />
                <button
                  className="flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-semibold text-muted hover:bg-surface-2 hover:text-fg touch:text-[13.5px]"
                  onClick={() => void keepBest(ser)}
                >
                  <Crosshair className="size-3.5" /> Schärfstes behalten
                </button>
                <button
                  className="flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-semibold text-muted hover:bg-surface-2 hover:text-fg touch:text-[13.5px]"
                  onClick={() => void setFlag(ser.ids, 0)}
                >
                  <Undo2 className="size-3.5" /> Markierungen aufheben
                </button>
              </div>
              <div className="scroll-thin flex gap-2 overflow-x-auto pb-1">
                {ser.ids.map((id) => {
                  const a = byId.get(id);
                  if (!a) return null;
                  const ratio = a.width && a.height ? a.width / a.height : 1.5;
                  return (
                    <div key={id} className="flex shrink-0 flex-col items-center gap-1">
                      <PhotoButton
                        id={id}
                        onClick={() => openLoupe(id)}
                        title="Groß ansehen"
                        style={{ height: h, width: Math.round(h * ratio) }}
                        className={cn(
                          "relative overflow-hidden rounded-md border-2 bg-surface-2",
                          a.flag === 1 ? "border-white" : a.flag === -1 ? "border-danger/70" : id === current ? "border-line-strong" : "border-transparent",
                        )}
                      >
                        <img src={`/api/assets/${id}/thumb`} alt="" loading="lazy" draggable={false} className={cn("h-full w-full object-cover", a.flag === -1 && "opacity-35")} />
                        <span className="absolute inset-x-1 top-1 flex items-center gap-1">
                          {ser.best === id && (
                            <span className="flex items-center gap-0.5 rounded bg-white/90 px-1 text-[9.5px] font-bold text-black touch:text-[11px]">
                              <Crosshair className="size-2.5" /> Schärfstes
                            </span>
                          )}
                          {isBlurry(a, ser) && <span className="rounded bg-warning/85 px-1 text-[9.5px] font-bold text-black touch:text-[11px]">unscharf?</span>}
                        </span>
                        {a.flag !== 0 && (
                          <span className={cn("absolute right-1 bottom-1 rounded p-0.5 text-black", a.flag === 1 ? "bg-white/90" : "bg-danger/90")}>
                            {a.flag === 1 ? <Flag className="size-3.5" /> : <FlagOff className="size-3.5" />}
                          </span>
                        )}
                      </PhotoButton>
                      <FlagButtons value={a.flag} onChange={(f) => void setFlag([id], f)} />
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
