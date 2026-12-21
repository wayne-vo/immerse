import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Aperture,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Send,
  GalleryHorizontal,
  History,
  Layers,
  SlidersHorizontal,
  Sun,
  Thermometer,
  Triangle,
  Wand2,
  Crop,
  FlipHorizontal2,
  Loader2,
  Redo2,
  RefreshCcw,
  RotateCcw,
  RotateCw,
  SplitSquareHorizontal,
  Undo2,
  Bandage,
  ChevronDown,
  ZoomIn,
  Trash2,
  Sparkles,
  Brush,
  Pointer,
  Focus,
  Check,
  ClipboardCopy,
  ClipboardPaste,
  Flag,
  FlagOff,
  CircleDot,
  Users,
  Share2,
} from "lucide-react";
import { MaskOverlay, type BrushOpts } from "../components/develop/MaskOverlay";
import { MaskPanel, KIND_LABEL, KIND_SHORT, type MaskKind, type MaskOp, type MaskView, type PeoplePick } from "../components/develop/MaskPanel";
import { activeMasks, maskLayer, maskSize, type MaskRasters } from "../lib/engine/mask";
import { findMasks, loadMaskRasters, storeMask, union, type FoundMask } from "../lib/masks";
import { onMenu, openMenu, type MenuEntry } from "../components/Menu";
import { Stars } from "../components/Cull";
import { aiStatus, extLeft, extStatus, lastExternal, loadPatch, loadPatches, maskUrl, removeArea, segment, strokeMask, type Patch } from "../lib/ai";
import { AiOverlay, type AiStroke } from "../components/develop/AiOverlay";
import { api, lensFor, saveRecipe, thumbUploaded, thumbUrl, type AssetInfo } from "../lib/api";
import { applyToMany, copySettings, DEFAULT_COPY_GROUPS, fetchRecipes, pasteSettings } from "../lib/actions";
import { autoSource, applySpots } from "../lib/engine/heal";
import { compact, DEF, full, GROUPS, isEdited, MASK_ADJ, MAX_MASKS, type Full, type Geo, type Mask, type MaskComp, type Spot } from "../lib/engine/recipe";
import { Renderer } from "../lib/engine/renderer";
import { loadSource, type Source } from "../lib/engine/source";
import { PREFETCH_BUDGET, cachedRecipe, cachedSource, clearPrefetch, openSource, prefetchAround, rememberRecipe } from "../lib/engine/prefetch";
import { getState, selectClick, setState, targets, useApp, visibleAssets } from "../lib/store";
import { FinalizeSection, PresetList, TransferButtons, presetGroups, useTransfer } from "../components/QuickPanel";
import { Thumb } from "../components/Thumb";
import { setFlag, setRating, undoAction } from "../lib/cull";
import { Button, cn, IconButton, Section, Slider, toast } from "../components/ui";
import { InfoButton } from "../components/PhotoInfo";
import { openShare } from "../components/ShareDialog";
import { Histogram, type Hist } from "../components/develop/Histogram";
import { BasicPanel, ColorBody, CurvePanel, DetailPanel, EffectsBody, EffectsPanel, HslPanel, LensPanel, LightBody } from "../components/develop/Panels";
import { useLayout } from "../lib/layout";
import { CropOverlay, cropForAspect, fitCrop } from "../components/develop/CropOverlay";
import { HealOverlay } from "../components/develop/HealOverlay";

const PREVIEW_EDGE = 3200;
/** Full resolution for 1:1 and retouching, capped by what the device can hold (linear floats + GPU copies). */
const FULL_EDGE = { phone: 4096, tablet: 6144, desktop: 16384 } as const;

type Tool = "none" | "crop" | "heal" | "mask";

interface HistEntry {
  label: string;
  r: Full;
}

const ASPECTS: [string, number][] = [
  ["Original", -1],
  ["Frei", 0],
  ["1 : 1", 1],
  ["4 : 5", 4 / 5],
  ["5 : 4", 5 / 4],
  ["3 : 2", 3 / 2],
  ["2 : 3", 2 / 3],
  ["16 : 9", 16 / 9],
];

type Panel = "edit" | "presets" | "crop" | "heal" | "mask" | "history" | "more" | "light" | "color" | "effects" | "detail" | "lens";
type PhoneCat = "light" | "color" | "effects" | "detail" | "lens";
const PHONE_CATS: [PhoneCat, string][] = [
  ["lens", "Optik"],
  ["light", "Licht"],
  ["color", "Farbe"],
  ["effects", "Effekte"],
  ["detail", "Details"],
];

const MODE_LABEL: Record<Spot["mode"], string> = { remove: "Entfernen", heal: "Reparieren", clone: "Kopieren", ai: "KI" };

export function Develop() {
  const layout = useLayout();
  const [panel, setPanel] = useState<Panel | null>(() => (layout !== "desktop" ? "edit" : null));
  // iPhone: one edit category at a time, its sliders can be folded away
  const [phoneCat, setPhoneCat] = useState<PhoneCat>(() => {
    const c = localStorage.getItem("immerse.phoneCat") as PhoneCat | null;
    return c && PHONE_CATS.some((x) => x[0] === c) ? c : "light";
  });
  const [phoneSheet, setPhoneSheet] = useState(false);
  const [film, setFilm] = useState(() => localStorage.getItem("immerse.touchFilm") !== "0");
  const id = useApp((s) => s.current);
  const assets = useApp((s) => s.assets);
  const asset = useMemo(() => assets.find((a) => a.id === id) ?? null, [assets, id]);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const renRef = useRef<Renderer | null>(null);
  const [engineError, setEngineError] = useState<string | null>(null);

  const [r, setR] = useState<Full>(full(null));
  const rRef = useRef(r);
  rRef.current = r;
  // copy/paste/sync of settings, shown in the edit panels of every layout
  const transfer = useTransfer(async () => compact(rRef.current));
  const [history, setHistory] = useState<HistEntry[]>([]);
  const [hIndex, setHIndex] = useState(0);
  const [src, setSrc] = useState<Source | null>(null);
  // full-resolution source: loaded in the background when zooming past 1:1 or retouching
  const [hiRes, setHiRes] = useState<{ state: "idle" | "loading" | "done"; p: number; src: Source | null }>({ state: "idle", p: 0, src: null });
  const [loading, setLoading] = useState<{ p: number; text: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>("none");
  const [before, setBefore] = useState(false);
  // zoom relative to "fit" (1 = whole photo) and pan offset of the photo centre in CSS pixels
  const [zv, setZv] = useState({ s: 1, x: 0, y: 0 });
  const zvRef = useRef(zv);
  zvRef.current = zv;
  const ptrs = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; s: number; mx: number; my: number; x: number; y: number } | null>(null);
  const panDrag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const multiAt = useRef(0);
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null);
  const [peek, setPeek] = useState(false);
  // AI retouching: current selection (taps for SAM and/or painted strokes) before it is removed
  const { data: ai } = useQuery({ queryKey: ["ai-status"], queryFn: aiStatus, staleTime: 60_000 });
  const { data: ext, refetch: refetchExt } = useQuery({ queryKey: ["ext-status"], queryFn: extStatus, staleTime: 60_000 });
  /** big KI tool: local IOPaint or the user's external provider */
  const [aiWhere, setAiWhere] = useState<"local" | "ext">("local");
  const [extPrompt, setExtPrompt] = useState("");
  const [patches, setPatches] = useState<Map<string, Patch>>(new Map());
  const [aiToolPick, setAiTool] = useState<"tap" | "brush">("tap");
  const [aiSel, setAiSel] = useState<{ strokes: AiStroke[]; clicks: [number, number, number][]; sam: Uint8Array | null; url: string | null }>({
    strokes: [],
    clicks: [],
    sam: null,
    url: null,
  });
  const [aiBusy, setAiBusy] = useState<string | null>(null);
  /** "Entfernen" with the local AI instead of the classic fill (one tap = circle filled by LaMa) */
  const [quickAi, setQuickAi] = useState(false);
  /** circles marked for "Entfernen · KI", removed together with "Alle entfernen" */
  const [aiQueue, setAiQueue] = useState<{ x: number; y: number; r: number }[]>([]);
  useEffect(() => setAiQueue([]), [id, quickAi]);
  const aiTool = ai?.segment ? aiToolPick : "brush";
  const peekTimer = useRef(0);
  const sizeHeld = useRef(false);
  /** shows the brush size ring in the middle of the photo for `ms` */
  const showPeek = (ms: number) => {
    setPeek(true);
    window.clearTimeout(peekTimer.current);
    peekTimer.current = window.setTimeout(() => setPeek(false), ms);
  };
  const [view, setView] = useState({ w: 800, h: 600 });
  const [hist, setHist] = useState<Hist>(null);
  const [brush, setBrush] = useState({ r: 0.012, mode: "remove" as Spot["mode"], feather: 0.5 });
  const [selSpot, setSelSpot] = useState(-1);
  const [spotsKey, setSpotsKey] = useState("");
  const holdRef = useRef<{ x: number; y: number; held: boolean; timer: number } | null>(null);
  // ---- masks ----
  const [selMask, setSelMask] = useState<string | null>(null);
  const [selComp, setSelComp] = useState(0);
  // red overlay: "auto" shows it while the selection is edited and hides it as soon as a slider moves
  const [maskView, setMaskView] = useState<MaskView>(() => (localStorage.getItem("immerse.maskView") as MaskView) || "auto");
  const [maskFlash, setMaskFlash] = useState(true);
  const [maskSliding, setMaskSliding] = useState(false);
  const [maskPeek, setMaskPeek] = useState<string | null>(null);
  const maskShow = !maskSliding && (maskView === "always" || (maskView === "auto" && maskFlash));
  const [mBrush, setMBrush] = useState<BrushOpts>({ r: 0.04, feather: 0.6, flow: 1, erase: false });
  const rastersRef = useRef<MaskRasters>(new Map());
  const [rasterV, setRasterV] = useState(0);
  /** detected people waiting for a choice: as a mask (new or into `into`) or to remove with the AI */
  const [people, setPeople] = useState<{ found: FoundMask[]; selected: boolean[]; into?: { id: string; op: MaskComp["op"] } } | null>(null);

  // Crop/heal finished via their own "Fertig" button: back to the edit panel.
  useEffect(() => {
    if (tool === "none") setPanel((p) => (p === "crop" || p === "heal" || p === "mask" ? (layout !== "desktop" ? "edit" : null) : p));
  }, [tool, layout]);

  const { data: info } = useQuery({ queryKey: ["info", id], queryFn: () => api<AssetInfo>(`/api/assets/${id}/info`), enabled: !!id });
  const { data: lensInfo } = useQuery({
    queryKey: ["lens", id, r.lens.name ?? ""],
    queryFn: () => lensFor(id!, r.lens.name),
    enabled: !!id,
    staleTime: Infinity,
  });
  const lensProfile = lensInfo?.profile ?? null;
  // overlays map positions through the renderer in this render already
  renRef.current?.setLens(lensProfile);

  // ---- engine ---------------------------------------------------------------------------
  useEffect(() => {
    try {
      renRef.current = new Renderer(canvasRef.current!);
    } catch (e) {
      setEngineError((e as Error).message);
    }
    return () => {
      renRef.current?.dispose();
      renRef.current = null;
    };
  }, []);

  useEffect(() => {
    const el = viewRef.current!;
    const ro = new ResizeObserver(() => setView({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ---- saving ---------------------------------------------------------------------------
  const pending = useRef<{ id: string; r: Full; name: string } | null>(null);
  const saveTimer = useRef<number>(0);
  const thumbTimer = useRef<number>(0);

  const flush = useCallback(async () => {
    window.clearTimeout(saveTimer.current);
    const p = pending.current;
    pending.current = null;
    if (!p) return;
    const rec = compact(p.r);
    rememberRecipe(p.id, isEdited(rec) ? (rec as Record<string, unknown>) : null);
    try {
      await saveRecipe(p.id, isEdited(rec) ? rec : null, p.name);
      setState((s) => ({ assets: s.assets.map((a) => (a.id === p.id ? { ...a, edited: isEdited(rec) ? Date.now() : null } : a)) }));
    } catch (e) {
      toast(`Speichern fehlgeschlagen: ${(e as Error).message}`, "error");
    }
  }, []);

  const uploadThumb = useCallback((assetId: string) => {
    window.clearTimeout(thumbTimer.current);
    thumbTimer.current = window.setTimeout(async () => {
      const cv = canvasRef.current;
      if (!cv || getState().current !== assetId) return;
      const s = Math.min(1, 640 / Math.max(cv.width, cv.height));
      const t = document.createElement("canvas");
      t.width = Math.round(cv.width * s);
      t.height = Math.round(cv.height * s);
      t.getContext("2d")!.drawImage(cv, 0, 0, t.width, t.height);
      t.toBlob(
        (b) =>
          b &&
          void fetch(`/api/recipes/${assetId}/thumb`, { method: "PUT", body: b, headers: { "content-type": "image/jpeg" } }).then(
            (r) => r.ok && thumbUploaded(assetId),
          ),
        "image/jpeg",
        0.85,
      );
    }, 1200);
  }, []);

  const schedule = useCallback(
    (next: Full) => {
      if (!id || !asset) return;
      pending.current = { id, r: next, name: asset.name };
      window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => void flush(), 500);
    },
    [id, asset, flush],
  );

  const commit = useCallback(
    (label: string, next?: Full) => {
      const n = next ?? rRef.current;
      setR(n);
      setHistory((h) => [...h.slice(0, hIndex + 1), { label, r: n }]);
      setHIndex((i) => i + 1);
      schedule(n);
    },
    [hIndex, schedule],
  );

  const jump = (i: number) => {
    const e = history[i];
    if (!e) return;
    setHIndex(i);
    setR(e.r);
    schedule(e.r);
  };

  // ---- load photo -----------------------------------------------------------------------
  useEffect(() => {
    if (!id) return;
    const ctrl = new AbortController();
    void flush();
    setTool("none");
    setSelSpot(-1);
    setHiRes({ state: "idle", p: 0, src: null });
    setLoadError(null);
    const apply = (rec: Record<string, unknown> | null) => {
      const f = full(rec);
      setR(f);
      setHistory([{ label: rec ? "Gespeicherter Stand" : "Import", r: f }]);
      setHIndex(0);
      return f;
    };
    // preloaded neighbour: show it at once, then check the recipe quietly
    const ready = cachedSource(id, PREVIEW_EDGE);
    const known = cachedRecipe(id);
    if (ready && known !== undefined) {
      const shown = JSON.stringify(apply(known));
      setSrc(ready);
      setLoading(null);
      void api<{ recipe: Record<string, unknown> | null }>(`/api/recipes/${id}`)
        .then(({ recipe }) => {
          if (ctrl.signal.aborted) return;
          rememberRecipe(id, recipe);
          // changed elsewhere meanwhile (and not touched here yet): take the stored one
          if (JSON.stringify(full(recipe)) !== shown && JSON.stringify(rRef.current) === shown) apply(recipe);
        })
        .catch(() => {});
      return () => ctrl.abort();
    }
    setSrc(null);
    setHist(null);
    const a = getState().assets.find((x) => x.id === id);
    setLoading({ p: 0, text: a?.raw ? "Entwickle RAW" : "Lade Bild" });
    (async () => {
      try {
        // pixels and recipe at the same time
        const pending = openSource(id, PREVIEW_EDGE, ctrl.signal, (p) => p > 0 && setLoading({ p, text: "Übertrage" }));
        pending.catch(() => {});
        const rec = (await api<{ recipe: Record<string, unknown> | null }>(`/api/recipes/${id}`)).recipe;
        if (ctrl.signal.aborted) return;
        rememberRecipe(id, rec);
        apply(rec);
        const s = await pending;
        if (ctrl.signal.aborted) return;
        setSrc(s);
        setLoading(null);
      } catch (e) {
        if (ctrl.signal.aborted) return;
        setLoading(null);
        setLoadError((e as Error).message);
      }
    })();
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // upload source + spots
  useEffect(() => {
    const ren = renRef.current;
    if (!ren || !src) return;
    const key = JSON.stringify(r.spots) + "#" + [...patches.keys()].join();
    if (ren.source === src && key === spotsKey) return;
    let data = src.data;
    if (r.spots.length) {
      data = new Float32Array(src.data);
      applySpots(data, src.w, src.h, r.spots, patches);
    }
    try {
      ren.setSource(src, data);
      setSpotsKey(key);
    } catch (e) {
      setEngineError((e as Error).message);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, r.spots, patches]);

  // patches of AI retouches referenced by the recipe
  useEffect(() => {
    if (!r.spots.some((s) => s.mode === "ai" && s.patch && !patches.has(s.patch))) return;
    let live = true;
    void loadPatches(r.spots).then((m) => live && setPatches((old) => new Map([...old, ...m])));
    return () => {
      live = false;
    };
  }, [r.spots, patches]);

  // AI selections the masks use, decoded at mask size
  const maskIdsKey = r.masks.flatMap((m) => m.comps.map((c) => c.mask ?? "")).join();
  useEffect(() => {
    if (!src || !maskIdsKey.replace(/,/g, "")) return;
    let live = true;
    void loadMaskRasters(rRef.current, src.w, src.h, rastersRef.current).then(() => live && setRasterV((v) => v + 1));
    return () => {
      live = false;
    };
  }, [maskIdsKey, src]);
  useEffect(() => {
    setSelMask(null);
    setSelComp(0);
    setPeople(null);
  }, [id]);

  // a new photo or leaving the tool drops an unfinished AI selection
  const clearAi = () =>
    setAiSel((s) => {
      if (s.url) URL.revokeObjectURL(s.url);
      return { strokes: [], clicks: [], sam: null, url: null };
    });
  useEffect(clearAi, [id, tool]);
  useEffect(() => {
    setPeople(null);
    setMaskPeek(null);
    setMaskFlash(true);
  }, [tool]);

  // ---- render ---------------------------------------------------------------------------
  const dpr = window.devicePixelRatio || 1;
  const frame = tool === "crop";
  const out = src && renRef.current?.source ? renRef.current.outputSize(r, frame) : null;
  const pad = layout === "phone" ? 6 : layout === "tablet" ? 16 : 32;
  const fitScale = out ? Math.min((view.w - pad * 2) / out.w, (view.h - pad * 2) / out.h) : 1;
  const scale = Math.min(fitScale, 4 / dpr);
  const css = out ? { w: Math.max(1, Math.round(out.w * scale)), h: Math.max(1, Math.round(out.h * scale)) } : null;
  // up to 4 device pixels per source pixel; "1:1" = one device pixel per source pixel
  const maxZ = Math.max(2, 4 / (scale * dpr));
  // "1:1" means the original's pixels; the editing copy may be smaller until the full resolution is loaded
  const origLong = Math.max(info?.width ?? 0, info?.height ?? 0, (src?.reduced ? 2 : 1) * Math.max(src?.w ?? 0, src?.h ?? 0));
  const toFull = src?.reduced ? Math.min(origLong, FULL_EDGE[layout]) / Math.max(src.w, src.h) : 1;
  const oneToOne = Math.min(maxZ, Math.max(2, toFull / (scale * dpr)));
  const zoomed = zv.s > 1.01;
  // render resolution follows the zoom in powers of two, so a pinch does not re-render every frame
  const renderZ = Math.min(2 ** Math.ceil(Math.log2(Math.max(1, zv.s) - 1e-6)), 2 ** Math.ceil(Math.log2(maxZ)));
  // full resolution: past 1:1 of the editing copy, or for retouching (so AI fills and spots are computed sharp)
  const wantFull = !!src?.reduced && (tool === "heal" || zv.s * scale * dpr > 0.75);
  const hiResCtrl = useRef<AbortController | null>(null);
  useEffect(() => () => hiResCtrl.current?.abort(), [id]);
  useEffect(() => {
    if (!wantFull || hiRes.state !== "idle" || !id) return;
    // keeps loading when zooming out again; only a new photo cancels it
    const ctrl = new AbortController();
    hiResCtrl.current = ctrl;
    setHiRes({ state: "loading", p: 0, src: null });
    const edge = Math.min(FULL_EDGE[layout], renRef.current?.maxTexture ?? 8192);
    loadSource(id, "full", edge, ctrl.signal, (p) => !ctrl.signal.aborted && setHiRes((h) => (h.state === "loading" ? { ...h, p } : h)))
      .then((s) => !ctrl.signal.aborted && setHiRes({ state: "done", p: 1, src: s }))
      .catch((e) => {
        if (ctrl.signal.aborted) return;
        setHiRes({ state: "done", p: 1, src: null });
        toast(`Volle Auflösung nicht geladen: ${(e as Error).message}`, "error");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantFull, id, hiRes.state]);
  // swap it in once no AI selection (made on the current pixels) is in progress
  const aiPending = aiSel.strokes.length > 0 || aiSel.clicks.length > 0 || !!aiBusy;
  useEffect(() => {
    if (hiRes.src && src && hiRes.src.id === src.id && hiRes.src !== src && !aiPending) setSrc(hiRes.src);
  }, [hiRes.src, src, aiPending]);

  const clampZ = (s: number, x: number, y: number) => {
    s = Math.min(maxZ, Math.max(1, s));
    if (!css) return { s, x: 0, y: 0 };
    const lx = Math.max(0, (css.w * s - view.w) / 2 + pad);
    const ly = Math.max(0, (css.h * s - view.h) / 2 + pad);
    return { s, x: Math.min(lx, Math.max(-lx, x)), y: Math.min(ly, Math.max(-ly, y)) };
  };
  /** zoom to `s`, keeping the point (px, py) (relative to the view centre) under the finger/cursor */
  const zoomAt = (s: number, px = 0, py = 0) => {
    const z = zvRef.current;
    const k = Math.min(maxZ, Math.max(1, s)) / z.s;
    setZv(clampZ(z.s * k, px - (px - z.x) * k, py - (py - z.y) * k));
  };
  const toggleZoom = (px = 0, py = 0) => (zvRef.current.s > 1.01 ? setZv({ s: 1, x: 0, y: 0 }) : zoomAt(oneToOne, px, py));
  const fromCentre = (cx: number, cy: number) => {
    const b = viewRef.current!.getBoundingClientRect();
    return { x: cx - b.left - b.width / 2, y: cy - b.top - b.height / 2 };
  };

  // back to "fit" for a new photo, for cropping and when the view changes size
  useEffect(() => setZv({ s: 1, x: 0, y: 0 }), [id, tool === "crop", layout]);

  // trackpad pinch / Ctrl+wheel zooms, plain wheel pans a zoomed photo
  const wheelRef = useRef<(e: WheelEvent) => void>(() => {});
  wheelRef.current = (e: WheelEvent) => {
    if (tool === "crop" || !src) return;
    if (e.ctrlKey || e.metaKey) {
      // a WebKit trackpad pinch already zooms through the gesture events below
      if (trackGesture.current) return e.preventDefault();
      e.preventDefault();
      const p = fromCentre(e.clientX, e.clientY);
      zoomAt(zvRef.current.s * Math.exp(-e.deltaY * 0.005), p.x, p.y);
    } else if (zvRef.current.s > 1.01) {
      e.preventDefault();
      const z = zvRef.current;
      setZv(clampZ(z.s, z.x - e.deltaX, z.y - e.deltaY));
    }
  };
  // Safari / iPad trackpad pinch: WebKit sends only gesture events (no touches, no Ctrl+wheel).
  // A touch pinch sends them too, but that one runs through the pointer handlers (two pointers down).
  type GestureEv = Event & { scale: number; clientX?: number; clientY?: number };
  const trackGesture = useRef<{ s: number; x: number; y: number } | null>(null);
  const gestureRef = useRef<(e: GestureEv) => void>(() => {});
  gestureRef.current = (e: GestureEv) => {
    e.preventDefault(); // keep Safari's own page zoom out of the photo
    if (e.type === "gestureend") return void (trackGesture.current = null);
    if (ptrs.current.size >= 2 || tool === "crop" || !src) return void (trackGesture.current = null);
    if (e.type === "gesturestart" || !trackGesture.current) {
      const p = e.clientX != null && e.clientY != null ? fromCentre(e.clientX, e.clientY) : { x: 0, y: 0 };
      trackGesture.current = { s: zvRef.current.s / (e.type === "gesturestart" ? 1 : e.scale || 1), ...p };
      multiAt.current = performance.now();
      endHold();
      if (e.type === "gesturestart") return;
    }
    const t = trackGesture.current;
    if (!e.scale) return;
    zoomAt(t.s * e.scale, t.x, t.y);
    multiAt.current = performance.now();
  };
  useEffect(() => {
    const el = viewRef.current!;
    const h = (e: WheelEvent) => wheelRef.current(e);
    el.addEventListener("wheel", h, { passive: false });
    const g = (e: Event) => gestureRef.current(e as GestureEv);
    el.addEventListener("gesturestart", g);
    el.addEventListener("gesturechange", g);
    el.addEventListener("gestureend", g);
    return () => {
      el.removeEventListener("wheel", h);
      el.removeEventListener("gesturestart", g);
      el.removeEventListener("gesturechange", g);
      el.removeEventListener("gestureend", g);
    };
  }, []);

  const histTimer = useRef(0);
  useEffect(() => {
    const ren = renRef.current;
    if (!ren || !src || !css || ren.source !== src) return;
    const raf = requestAnimationFrame(() => {
      const bw = Math.min(Math.round(css.w * dpr * renderZ), out!.w);
      const bh = Math.max(1, Math.round((bw * css.h) / css.w));
      try {
        ren.setLens(lensProfile);
        // mask layers: only the ones whose parts changed are rasterised again
        const { mw, mh } = maskSize(src.w, src.h);
        const ras = rastersRef.current;
        const ms = activeMasks(r);
        ren.setMasks(
          mw,
          mh,
          ms.map((m) => ({
            key: JSON.stringify([m.comps, m.amount]) + m.comps.map((c) => (c.mask && ras.has(c.mask) ? "+" : "")).join(""),
            data: () => maskLayer(m, mw, mh, ras),
          })),
        );
        const showId = maskPeek ?? (maskShow ? selMask : null);
        const shown = tool === "mask" && showId ? ms.findIndex((m) => m.id === showId) : -1;
        ren.render(r, {
          width: bw,
          height: bh,
          before,
          frame,
          fullLong: Math.max(info?.width ?? src.w * 2, info?.height ?? src.h * 2, src.w, src.h),
          showMask: shown >= 0 ? shown : undefined,
        });
      } catch (e) {
        setEngineError((e as Error).message);
      }
      window.clearTimeout(histTimer.current);
      histTimer.current = window.setTimeout(() => setHist(ren.histogram()), 120);
    });
    return () => cancelAnimationFrame(raf);
  }, [r, before, frame, css?.w, css?.h, src, spotsKey, info, dpr, out, renderZ, lensProfile, rasterV, tool, maskShow, selMask, maskPeek]);

  // thumbnail after edits (not in crop mode / before view)
  const lastSaved = useRef("");
  useEffect(() => {
    // not while the crop frame or the mask overlay is shown (the thumbnail would show them)
    if (!id || !src || tool === "crop" || tool === "mask" || before || hIndex === 0) return;
    const key = JSON.stringify(r);
    if (key === lastSaved.current) return;
    lastSaved.current = key;
    uploadThumb(id);
  }, [r, id, src, tool, before, hIndex, uploadThumb]);

  // ---- actions --------------------------------------------------------------------------
  const vis = useApp(visibleAssets);
  const idx = vis.findIndex((a) => a.id === id);
  const go = (d: number) => {
    const n = vis[idx + d];
    if (n) setState({ current: n.id, selection: [n.id], anchor: n.id });
  };

  // preload the neighbours once the open photo is shown, the direction of travel first
  const qc = useQueryClient();
  const lastIdx = useRef({ idx: -1, dir: 1 });
  if (idx >= 0 && idx !== lastIdx.current.idx) {
    if (lastIdx.current.idx >= 0) lastIdx.current.dir = idx > lastIdx.current.idx ? 1 : -1;
    lastIdx.current.idx = idx;
  }
  const srcId = src?.id;
  const nd = lastIdx.current.dir;
  const near = (layout === "phone" ? [nd, -nd] : [nd, -nd, 2 * nd, -2 * nd])
    .map((k) => (idx >= 0 ? vis[idx + k]?.id : undefined))
    .filter((x): x is string => !!x)
    .join(",");
  useEffect(() => {
    if (!id || srcId !== id || !near) return;
    const t = window.setTimeout(() => {
      const ids = near.split(",");
      prefetchAround(id, ids, PREVIEW_EDGE, PREFETCH_BUDGET[layout]);
      for (const n of ids) {
        void qc.prefetchQuery({ queryKey: ["info", n], queryFn: () => api<AssetInfo>(`/api/assets/${n}/info`) });
        void qc.prefetchQuery({ queryKey: ["lens", n, ""], queryFn: () => lensFor(n, undefined), staleTime: Infinity });
      }
    }, 150);
    return () => window.clearTimeout(t);
  }, [id, srcId, near, layout, qc]);
  useEffect(() => clearPrefetch, []);

  const auto = () => {
    if (!hist) return;
    let sum = 0;
    let n = 0;
    for (let i = 0; i < 256; i++) {
      const c = hist.r[i] + hist.g[i] + hist.b[i];
      sum += i * c;
      n += c;
    }
    const mean = sum / Math.max(1, n) / 255;
    const ev = Math.max(-3, Math.min(3, Math.log2(Math.pow(0.45 / Math.max(0.02, mean), 2.2)) * 0.8));
    const hi = (hist.r[255] + hist.g[255] + hist.b[255]) / Math.max(1, n);
    const next: Full = {
      ...r,
      basic: {
        ...r.basic,
        exposure: Math.round((r.basic.exposure + ev) * 100) / 100,
        highlights: hi > 0.002 ? -40 : -15,
        shadows: mean < 0.35 ? 25 : 10,
        whites: 8,
        blacks: -6,
        vibrance: Math.max(r.basic.vibrance, 10),
      },
    };
    commit("Automatisch", next);
  };

  const previous = async () => {
    const prev = vis[idx - 1];
    if (!prev || !id) return;
    const rec = (await fetchRecipes([prev.id]))[prev.id] ?? {};
    const f = full(rec);
    const next: Full = { ...f, geo: r.geo, spots: r.spots, masks: r.masks };
    commit("Vorherige Einstellungen", next);
  };

  const setGeo = (g: Geo, label?: string) => {
    const next = { ...r, geo: g };
    if (label) commit(label, next);
    else setR(next);
  };

  // keyboard
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input, textarea")) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) jump(hIndex + 1);
        else jump(hIndex - 1);
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "c") {
        e.preventDefault();
        copySettings(compact(r), DEFAULT_COPY_GROUPS);
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "e") {
        e.preventDefault();
        if (id) openShare(targets(), { [id]: compact(r) });
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "v") {
        e.preventDefault();
        void pasteSettings(targets()).then(() => reloadRecipe());
        return;
      }
      if (mod) return;
      if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "\\") setBefore((b) => !b);
      else if (e.key === "r") setTool((t) => (t === "crop" ? "none" : "crop"));
      else if (e.key === "q") setTool((t) => (t === "heal" ? "none" : "heal"));
      else if (e.key === "k") setTool((t) => (t === "mask" ? "none" : "mask"));
      else if (e.key === "z") toggleZoom();
      else if (e.key === "Escape" || e.key === "Enter") setTool("none");
      else if ((e.key === "Delete" || e.key === "Backspace") && tool === "heal" && selSpot >= 0) {
        commit("Punkt entfernt", { ...r, spots: r.spots.filter((_, i) => i !== selSpot) });
        setSelSpot(-1);
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  });

  // other code (paste, sync, presets) may change the recipe of the open photo
  const reloadRecipe = useCallback(async () => {
    if (!id) return;
    await flush();
    const rec = (await api<{ recipe: Record<string, unknown> | null }>(`/api/recipes/${id}`)).recipe;
    const f = full(rec);
    setR(f);
    setHistory((h) => [...h.slice(0, hIndex + 1), { label: "Einstellungen übernommen", r: f }]);
    setHIndex((i) => i + 1);
  }, [id, flush, hIndex]);

  useEffect(() => {
    const h = (e: Event) => {
      const ids = (e as CustomEvent<string[]>).detail;
      if (id && ids.includes(id)) void reloadRecipe();
    };
    window.addEventListener("immerse:recipes-changed", h);
    return () => window.removeEventListener("immerse:recipes-changed", h);
  }, [id, reloadRecipe]);

  useEffect(() => () => void flush(), [flush]);

  if (!id || !asset)
    return (
      <div className="flex h-full items-center justify-center text-muted">
        <Button onClick={() => setState({ module: "library" })} icon={<ArrowLeft className="size-4" />}>
          Zur Bibliothek
        </Button>
      </div>
    );

  const api_ = { r, set: setR, commit };
  const lensPanel = (bare: boolean) => <LensPanel {...api_} bare={bare} info={lensInfo} jpeg={src?.kind === "image"} />;
  const W = src?.w ?? 1;
  const H = src?.h ?? 1;

  const cropBar = (
    <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface/50 px-3 py-2 text-[12px]">
      <select
        className="h-7 rounded-lg border border-line bg-surface-2 px-2 text-[12px]"
        value={r.geo.aspect === undefined || r.geo.aspect === 0 ? (r.geo.crop ? 0 : -1) : r.geo.aspect}
        onChange={(e) => {
          const v = Number(e.target.value);
          const orig = v === -1 ? (r.geo.rot % 2 ? H / W : W / H) : v;
          setGeo(v === 0 ? { ...r.geo, aspect: 0 } : cropForAspect(r.geo, W, H, orig), "Seitenverhältnis");
        }}
      >
        {ASPECTS.map(([l, v]) => (
          <option key={l} value={v}>
            {l}
          </option>
        ))}
      </select>
      <IconButton title="Links drehen" onClick={() => setGeo({ ...r.geo, rot: (r.geo.rot + 3) % 4, crop: null, aspect: 0 }, "Gedreht")}>
        <RotateCcw className="size-4" />
      </IconButton>
      <IconButton title="Rechts drehen" onClick={() => setGeo({ ...r.geo, rot: (r.geo.rot + 1) % 4, crop: null, aspect: 0 }, "Gedreht")}>
        <RotateCw className="size-4" />
      </IconButton>
      <IconButton
        title="Spiegeln"
        onClick={() =>
          setGeo(
            { ...r.geo, flip: !r.geo.flip, angle: -r.geo.angle, crop: r.geo.crop ? { ...r.geo.crop, x: 1 - r.geo.crop.x - r.geo.crop.w } : null },
            "Gespiegelt",
          )
        }
      >
        <FlipHorizontal2 className="size-4" />
      </IconButton>
      <div className="w-56">
        <Slider
          label="Ausrichten"
          value={r.geo.angle}
          min={-45}
          max={45}
          step={0.1}
          format={(v) => `${v.toFixed(1)}°`}
          onChange={(v) => setGeo(fitCrop({ ...r.geo, angle: v }, W, H))}
          onCommit={(v) => setGeo(fitCrop({ ...r.geo, angle: v }, W, H), `Ausrichten ${v.toFixed(1)}°`)}
        />
      </div>
      <div className="flex-1" />
      <Button size="sm" variant="ghost" onClick={() => setGeo({ ...DEF.geo }, "Freistellen zurückgesetzt")}>
        Zurücksetzen
      </Button>
      <Button size="sm" variant="primary" onClick={() => setTool("none")}>
        Fertig
      </Button>
    </div>
  );

  const spotData = () => {
    const d = new Float32Array(src!.data);
    if (r.spots.length) applySpots(d, W, H, r.spots, patches);
    return d;
  };
  const aiKey = `${id}|${JSON.stringify(r.spots)}|${[...patches.keys()].join()}`;
  const aiTap = async (x: number, y: number, add: boolean) => {
    if (!src || aiBusy || !ai?.segment) return;
    const clicks: [number, number, number][] = [...aiSel.clicks, [x, y, add ? 1 : 0]];
    setAiSel((s) => ({ ...s, clicks }));
    setAiBusy("KI wählt aus …");
    try {
      const m = await segment(spotData, W, H, aiKey, clicks);
      const url = await maskUrl(m, W, H);
      setAiSel((s) => {
        if (s.url) URL.revokeObjectURL(s.url);
        return { ...s, clicks, sam: m, url };
      });
    } catch (e) {
      setAiSel((s) => ({ ...s, clicks: s.clicks.slice(0, -1) }));
      toast((e as Error).message, "error");
    } finally {
      setAiBusy(null);
    }
  };
  const useExt = !!ext?.configured && (aiWhere === "ext" || !ai?.available);
  const aiRemove = async () => {
    if (!src || aiBusy) return;
    const mask = strokeMask(aiSel.strokes, aiSel.sam, W, H);
    setAiBusy(useExt ? `${ext?.provider ?? "Externe KI"} arbeitet …` : "KI entfernt …");
    try {
      const spot = await removeArea(
        spotData(),
        W,
        H,
        mask,
        useExt ? { external: { prompt: extPrompt, kind: ext?.kind }, feather: brush.feather } : { mat: !!ai?.models?.includes("mat"), feather: brush.feather },
      );
      if (useExt) {
        void refetchExt();
        if (lastExternal?.cost) toast(`Edit hat ${lastExternal.cost.replace(" USD", " $")} gekostet`, "success");
      }
      if (!spot) return;
      const p = await loadPatch(spot.patch!);
      setPatches((old) => new Map(old).set(spot.patch!, p));
      commit("KI-Entfernen", { ...rRef.current, spots: [...rRef.current.spots, spot] });
      clearAi();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setAiBusy(null);
    }
  };
  /** Entfernen with KI: fills the brush circle at (x, y) with LaMa. */
  /** removes all marked circles one after another (each sees the previous results) as one undo step */
  const aiCircles = async (list: { x: number; y: number; r: number }[]) => {
    if (!src || aiBusy || !list.length) return;
    const long = Math.max(W, H);
    const data = spotData();
    const local = new Map(patches);
    const added: Spot[] = [];
    try {
      for (const [n, c] of list.entries()) {
        setAiBusy(list.length > 1 ? `KI entfernt ${n + 1} von ${list.length} …` : "KI entfernt …");
        const cx = c.x * W;
        const cy = c.y * H;
        const rp = c.r * long;
        const mask = new Uint8Array(W * H);
        for (let yy = Math.max(0, Math.floor(cy - rp)); yy <= Math.min(H - 1, Math.ceil(cy + rp)); yy++)
          for (let xx = Math.max(0, Math.floor(cx - rp)); xx <= Math.min(W - 1, Math.ceil(cx + rp)); xx++)
            if ((xx - cx) ** 2 + (yy - cy) ** 2 <= rp * rp) mask[yy * W + xx] = 1;
        const spot = await removeArea(data, W, H, mask, { feather: brush.feather });
        if (!spot) continue;
        local.set(spot.patch!, await loadPatch(spot.patch!));
        applySpots(data, W, H, [spot], local);
        added.push(spot);
        setAiQueue((q) => q.filter((k) => k !== c));
      }
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      if (added.length) {
        setPatches(local);
        commit(added.length > 1 ? `KI-Entfernen (${added.length})` : "KI-Entfernen", { ...rRef.current, spots: [...rRef.current.spots, ...added] });
      }
      setAiBusy(null);
    }
  };
  // ---- masks ----------------------------------------------------------------------------
  /** sky and people through fal.ai: chosen, or the only way when the local selection is missing */
  const useExtMask = !!ext?.hasFal && (aiWhere === "ext" || !ai?.masks);
  const maskKinds: MaskKind[] = [
    ...(ai?.masks ? (["subject"] as const) : []),
    ...(ai?.masks || ext?.hasFal ? (["sky", "people"] as const) : []),
    "brush",
    "linear",
    "radial",
  ];
  const curMask = r.masks.find((m) => m.id === selMask) ?? null;
  const curComp = curMask?.comps[selComp] ?? null;
  /** the recipe with the selected part replaced */
  const withComp = (c: MaskComp): Full => {
    const cur = rRef.current;
    return { ...cur, masks: cur.masks.map((m) => (m.id === selMask ? { ...m, comps: m.comps.map((x, i) => (i === selComp ? c : x)) } : m)) };
  };
  const OP_WORD: Record<MaskComp["op"], string> = { add: "Hinzugefügt", sub: "Abgezogen", int: "Schnittmenge" };
  /** adds a part: as a new mask or to the selected one */
  const putComp = (c: MaskComp, op: MaskOp, into = selMask) => {
    const cur = rRef.current;
    setMaskFlash(true);
    const target = op === "new" ? null : cur.masks.find((m) => m.id === into);
    if (!target) {
      if (activeMasks(cur).length >= MAX_MASKS) return toast(`Höchstens ${MAX_MASKS} Masken je Foto`, "error");
      const base = KIND_SHORT[c.kind];
      const n = cur.masks.filter((m) => m.name === base || m.name.startsWith(`${base} `)).length;
      const m: Mask = { id: crypto.randomUUID().slice(0, 8), name: n ? `${base} ${n + 1}` : base, comps: [{ ...c, op: "add" }], adj: { ...MASK_ADJ }, amount: 100 };
      commit(`Neue Maske: ${m.name}`, { ...cur, masks: [...cur.masks, m] });
      setSelMask(m.id);
      setSelComp(0);
      return;
    }
    commit(`${OP_WORD[c.op]}: ${KIND_LABEL[c.kind]}`, { ...cur, masks: cur.masks.map((m) => (m.id === target.id ? { ...m, comps: [...m.comps, c] } : m)) });
    setSelMask(target.id);
    setSelComp(target.comps.length);
  };
  const addMask = async (kind: MaskKind, op: MaskOp) => {
    const cop: MaskComp["op"] = op === "new" ? "add" : op;
    const map = renRef.current?.source ? renRef.current.mapper(r) : null;
    // gradients start where they make sense on the photo as shown (rotation and crop included)
    const P = (u: number, v: number): [number, number] => (map ? map.toSrc(u, v) : [u, v]);
    if (kind === "linear") {
      const [x0, y0] = P(0.5, 0.05);
      const [x1, y1] = P(0.5, 0.45);
      return putComp({ kind, op: cop, x0, y0, x1, y1 }, op);
    }
    if (kind === "radial") {
      const [cx, cy] = P(0.5, 0.5);
      return putComp({ kind, op: cop, cx, cy, rx: 0.18, ry: 0.13, angle: 0, feather: 0.5 }, op);
    }
    if (kind === "brush") return putComp({ kind, op: cop, strokes: [] }, op);
    if (!src || aiBusy) return;
    setAiBusy(kind === "people" ? "Suche Personen …" : kind === "sky" ? "Suche den Himmel …" : "Suche das Motiv …");
    try {
      const found = await findMasks(kind as "subject" | "sky" | "people", spotData, W, H, aiKey, useExtMask);
      if (!found.length) return void toast(kind === "people" ? "Keine Personen gefunden" : kind === "sky" ? "Kein Himmel gefunden" : "Kein Motiv gefunden");
      if (kind === "people") {
        setPeople({ found, selected: found.map(() => true), into: op !== "new" && selMask ? { id: selMask, op: cop } : undefined });
        return;
      }
      const { mw, mh } = maskSize(W, H);
      const mid = await storeMask(union(found.map((f) => f.data)), mw, mh, rastersRef.current);
      setRasterV((v) => v + 1);
      putComp({ kind, op: cop, mask: mid }, op);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setAiBusy(null);
    }
  };
  /** people for removing: the big ones are probably the subject, so only the small ones start selected */
  const findPeople = async () => {
    if (!src || aiBusy) return;
    setAiBusy("Suche Personen …");
    try {
      const found = await findMasks("people", spotData, W, H, aiKey, useExtMask);
      if (!found.length) return void toast("Keine Personen gefunden");
      const big = Math.max(...found.map((f) => f.area));
      setPeople({ found, selected: found.map((f) => f.area < big * 0.5) });
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setAiBusy(null);
    }
  };
  const removePeople = async () => {
    if (!src || aiBusy || !people) return;
    const list = people.found.filter((_, i) => people.selected[i]);
    const { mw, mh } = maskSize(W, H);
    const data = spotData();
    const local = new Map(patches);
    const added: Spot[] = [];
    try {
      for (const [n, f] of list.entries()) {
        setAiBusy(list.length > 1 ? `KI entfernt Person ${n + 1} von ${list.length} …` : "KI entfernt die Person …");
        const mask = new Uint8Array(W * H);
        const [bx0, by0, bx1, by1] = f.box;
        for (let y = Math.max(0, Math.floor(by0 * H) - 2); y < Math.min(H, Math.ceil(by1 * H) + 2); y++) {
          const my = Math.min(mh - 1, Math.floor((y * mh) / H));
          for (let x = Math.max(0, Math.floor(bx0 * W) - 2); x < Math.min(W, Math.ceil(bx1 * W) + 2); x++)
            if (f.data[my * mw + Math.min(mw - 1, Math.floor((x * mw) / W))] > 0.3) mask[y * W + x] = 1;
        }
        const spot = await removeArea(data, W, H, mask, useExt ? { external: { prompt: "", kind: ext?.kind }, feather: brush.feather } : { mat: !!ai?.models?.includes("mat"), feather: brush.feather });
        if (!spot) continue;
        local.set(spot.patch!, await loadPatch(spot.patch!));
        applySpots(data, W, H, [spot], local);
        added.push(spot);
      }
      setPeople(null);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      if (added.length) {
        setPatches(local);
        commit(added.length > 1 ? `${added.length} Personen entfernt` : "Person entfernt", { ...rRef.current, spots: [...rRef.current.spots, ...added] });
      }
      if (useExt) void refetchExt();
      setAiBusy(null);
    }
  };
  const peopleRel = people ? people.found.map((f) => f.area / Math.max(...people.found.map((g) => g.area))) : [];
  const peoplePick: PeoplePick | null = people && {
    count: people.found.length,
    selected: people.selected,
    rel: peopleRel,
    into: people.into?.id,
    toggle: (i) => setPeople((p) => p && { ...p, selected: p.selected.map((v, k) => (k === i ? !v : v)) }),
    setAll: (v) =>
      setPeople(
        (p) =>
          p && {
            ...p,
            selected: v === "all" ? p.found.map(() => true) : v === "none" ? p.found.map(() => false) : v === "background" ? peopleRel.map((x) => x < 0.5) : v,
          },
      ),
    onMask: async () => {
      const chosen = people.found.filter((_, i) => people.selected[i]);
      if (!chosen.length) return;
      setAiBusy("Speichere die Auswahl …");
      try {
        const { mw, mh } = maskSize(W, H);
        const mid = await storeMask(union(chosen.map((f) => f.data)), mw, mh, rastersRef.current);
        setRasterV((v) => v + 1);
        const nums = people.selected.flatMap((on, i) => (on ? [i + 1] : []));
        const label = nums.length === people.found.length ? "" : nums.join(", ");
        putComp({ kind: "people", op: people.into?.op ?? "add", mask: mid, ...(label ? { label } : {}) }, people.into ? people.into.op : "new", people.into?.id);
        setPeople(null);
      } catch (e) {
        toast((e as Error).message, "error");
      } finally {
        setAiBusy(null);
      }
    },
    onRemove: ai?.available || ext?.configured ? () => void removePeople() : undefined,
    onClose: () => setPeople(null),
  };
  const maskSwitch = ai?.masks && ext?.hasFal && (
    <div className="flex items-center gap-2">
      <span className="text-subtle">Himmel/Personen</span>
      <div className="flex gap-1 rounded-lg bg-surface-2 p-0.5">
        {(["local", "ext"] as const).map((v) => (
          <button key={v} onClick={() => setAiWhere(v)} className={cn("rounded-md px-2.5 py-1 font-semibold", aiWhere === v ? "bg-surface-3 text-fg" : "text-subtle")}>
            {v === "local" ? "Lokal" : "fal.ai"}
          </button>
        ))}
      </div>
    </div>
  );
  const maskPanel = (
    <MaskPanel
      r={r}
      set={setR}
      commit={commit}
      sel={selMask}
      onSelect={(m) => {
        setSelMask(m);
        setSelComp(0);
        setMaskFlash(true);
      }}
      selComp={selComp}
      onSelectComp={(i) => {
        setSelComp(i);
        setMaskFlash(true);
      }}
      kinds={maskKinds}
      onAdd={(k, op) => void addMask(k, op)}
      busy={aiBusy}
      brush={mBrush}
      setBrush={setMBrush}
      view={maskView}
      setView={(v) => {
        localStorage.setItem("immerse.maskView", v);
        setMaskView(v);
        setMaskFlash(true);
      }}
      onSliding={setMaskSliding}
      onAdjust={() => setMaskFlash(false)}
      onPeek={setMaskPeek}
      people={peoplePick}
      extSwitch={maskSwitch}
    />
  );
  const maskBar = (
    <div className="flex flex-wrap items-center gap-3 border-b border-line bg-surface/50 px-3 py-2 text-[12px]">
      <span className="font-semibold">Masken</span>
      <span className="text-subtle">
        {people
          ? "Personen antippen zum An-/Abwählen"
          : curComp?.kind === "brush"
            ? `Malen auf dem Foto${mBrush.erase ? " (Radieren)" : ""}`
            : curComp?.kind === "linear" || curComp?.kind === "radial"
              ? "Ziehen zeichnet neu, Punkte verschieben"
              : r.masks.length
                ? "Maske wählen oder neue anlegen"
                : "Neue Maske rechts anlegen"}
      </span>
      <div className="flex-1" />
      <Button size="sm" variant="primary" onClick={() => setTool("none")}>
        Fertig
      </Button>
    </div>
  );

  const aiHas = aiSel.strokes.length > 0 || !!aiSel.sam;
  const left = extLeft(ext);
  const aiBar = (
    <>
      {ext?.configured && ai?.available && (
        <div className="flex gap-1 rounded-lg bg-surface-2 p-0.5">
          {(["local", "ext"] as const).map((v) => (
            <button
              key={v}
              onClick={() => setAiWhere(v)}
              className={cn("rounded-md px-2.5 py-1 font-semibold", aiWhere === v ? "bg-surface-3 text-fg" : "text-subtle")}
            >
              {v === "local" ? "Lokal" : (ext.provider ?? "Extern")}
            </button>
          ))}
        </div>
      )}
      <div className="flex gap-1 rounded-lg bg-surface-2 p-0.5">
        {ai?.segment && (
          <button
            onClick={() => setAiTool("tap")}
            className={cn("flex items-center gap-1.5 rounded-md px-2.5 py-1 font-semibold", aiTool === "tap" ? "bg-surface-3 text-fg" : "text-subtle")}
          >
            <Pointer className="size-3.5" /> Antippen
          </button>
        )}
        <button
          onClick={() => setAiTool("brush")}
          className={cn("flex items-center gap-1.5 rounded-md px-2.5 py-1 font-semibold", aiTool === "brush" ? "bg-surface-3 text-fg" : "text-subtle")}
        >
          <Brush className="size-3.5" /> Pinsel
        </button>
      </div>
      <Button size="sm" variant="primary" icon={<Sparkles className="size-3.5" />} disabled={!aiHas || !!aiBusy} onClick={() => void aiRemove()}>
        Entfernen
      </Button>
      {aiHas && (
        <Button size="sm" variant="ghost" disabled={!!aiBusy} onClick={clearAi}>
          Auswahl verwerfen
        </Button>
      )}
      {useExt && (
        <>
          <input
            value={extPrompt}
            onChange={(e) => setExtPrompt(e.target.value)}
            placeholder="Was soll hin? (leer = Hintergrund)"
            className="h-7 w-56 rounded-md border border-line bg-surface-2 px-2 text-[12px] text-fg placeholder:text-subtle touch:h-9"
          />
          <span className="text-subtle">
            {ext?.error ? ext.error : left ? `Guthaben ${left}${ext?.lastCost ? ` · letzter Edit ${ext.lastCost.replace(" USD", " $")}` : ""}` : ""}
          </span>
        </>
      )}
    </>
  );

  const healBar = (
    <div className="flex flex-wrap items-center gap-3 border-b border-line bg-surface/50 px-3 py-2 text-[12px]">
      <div className="flex gap-1 rounded-lg bg-surface-2 p-0.5">
        {(ai?.available || ext?.configured ? (["remove", "heal", "clone", "ai"] as const) : (["remove", "heal", "clone"] as const)).map((m) => (
          <button
            key={m}
            onClick={() => setBrush({ ...brush, mode: m })}
            className={cn("rounded-md px-2.5 py-1 font-semibold", brush.mode === m ? "bg-surface-3 text-fg" : "text-subtle")}
          >
            {MODE_LABEL[m]}
          </button>
        ))}
      </div>
      {brush.mode === "ai" && aiBar}
      {brush.mode === "remove" && ai?.available && (
        <div className="flex gap-1 rounded-lg bg-surface-2 p-0.5">
          {([false, true] as const).map((v) => (
            <button
              key={String(v)}
              onClick={() => setQuickAi(v)}
              className={cn("flex items-center gap-1.5 rounded-md px-2.5 py-1 font-semibold", quickAi === v ? "bg-surface-3 text-fg" : "text-subtle")}
            >
              {v && <Sparkles className="size-3.5" />}
              {v ? "KI" : "Normal"}
            </button>
          ))}
        </div>
      )}
      <div
        className={cn("w-44", brush.mode === "ai" && aiTool === "tap" && "hidden")}
        // the size ring stays in the middle of the photo while the finger is on the slider
        onPointerDownCapture={() => {
          sizeHeld.current = true;
          showPeek(10000);
        }}
        onPointerUpCapture={() => {
          sizeHeld.current = false;
          showPeek(700);
        }}
        onTouchEndCapture={() => {
          sizeHeld.current = false;
          showPeek(700);
        }}
      >
        <Slider
          label="Größe"
          value={Math.round(brush.r * 1000)}
          min={2}
          max={120}
          onChange={(v) => {
            setBrush({ ...brush, r: v / 1000 });
            if (selSpot >= 0) setR({ ...r, spots: r.spots.map((s, i) => (i === selSpot ? { ...s, r: v / 1000 } : s)) });
            // while held: until the finger lifts (10 s fallback if iOS drops the end event)
            showPeek(sizeHeld.current ? 10000 : 1500);
          }}
          onCommit={() => selSpot >= 0 && commit("Punktgröße")}
          format={(v) => String(v)}
          def={12}
        />
      </div>
      <div className="w-36">
        <Slider
          label="Weiche Kante"
          value={Math.round(brush.feather * 100)}
          min={0}
          max={100}
          onChange={(v) => {
            setBrush({ ...brush, feather: v / 100 });
            // AI spots have their soft edge baked into the patch: the slider only affects the next removal
            if (selSpot >= 0 && r.spots[selSpot]?.mode !== "ai")
              setR({ ...r, spots: r.spots.map((s, i) => (i === selSpot ? { ...s, feather: v / 100 } : s)) });
          }}
          onCommit={() => selSpot >= 0 && r.spots[selSpot]?.mode !== "ai" && commit("Weiche Kante")}
          def={50}
        />
      </div>
      {selSpot >= 0 && (
        <Button
          size="sm"
          variant="ghost"
          icon={<Trash2 className="size-3.5" />}
          onClick={() => {
            commit("Punkt entfernt", { ...r, spots: r.spots.filter((_, i) => i !== selSpot) });
            setSelSpot(-1);
          }}
        >
          Punkt löschen
        </Button>
      )}
      {brush.mode === "remove" && quickAi && ai?.available && aiQueue.length > 0 ? (
        <>
          <Button size="sm" variant="primary" icon={<Sparkles className="size-3.5" />} disabled={!!aiBusy} onClick={() => void aiCircles(aiQueue)}>
            Alle entfernen ({aiQueue.length})
          </Button>
          <Button size="sm" variant="ghost" disabled={!!aiBusy} onClick={() => setAiQueue([])}>
            Verwerfen
          </Button>
        </>
      ) : (
        <span className="text-subtle">
          {brush.mode === "ai"
            ? aiTool === "tap"
              ? "Objekt antippen, KI wählt es aus (Alt-Klick nimmt weg). Dann „Entfernen“."
              : "Über das Objekt malen, dann „Entfernen“."
            : brush.mode === "remove" && quickAi && ai?.available
              ? aiQueue.length
                ? "Weitere Stellen antippen, nochmal tippen hebt auf"
                : "Stellen antippen, dann „Alle entfernen“"
              : brush.mode === "remove"
                ? `${r.spots.length} Punkte · Antippen entfernt den Kreis`
                : `${r.spots.length} Punkte · Klicken setzt einen Punkt, Quelle wird automatisch gewählt`}
        </span>
      )}
      {(ai?.masks || ext?.hasFal) && (ai?.available || ext?.configured) && !people && (
        <Button size="sm" variant="ghost" icon={<Users className="size-3.5" />} disabled={!!aiBusy} onClick={() => void findPeople()}>
          Personen im Hintergrund
        </Button>
      )}
      {people && peoplePick && (
        <>
          <span className="text-subtle">
            {people.found.length} Personen · {people.selected.filter(Boolean).length} gewählt (antippen)
          </span>
          <Button size="sm" variant="ghost" onClick={() => peoplePick.setAll("background")}>
            Nur Hintergrund
          </Button>
          <Button size="sm" variant="ghost" onClick={() => peoplePick.setAll("all")}>
            Alle
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={<Sparkles className="size-3.5" />}
            disabled={!people.selected.some(Boolean) || !!aiBusy}
            onClick={() => void removePeople()}
          >
            Mit KI entfernen ({people.selected.filter(Boolean).length})
          </Button>
          <Button size="sm" variant="ghost" disabled={!!aiBusy} onClick={() => setPeople(null)}>
            Abbrechen
          </Button>
        </>
      )}
      <div className="flex-1" />
      <Button size="sm" variant="primary" onClick={() => setTool("none")}>
        Fertig
      </Button>
    </div>
  );

  // Photo gestures for every layout: two fingers pinch/pan (also over the heal and crop overlays),
  // one finger/mouse pans a zoomed photo, press and hold shows the original, a swipe at "fit"
  // changes the photo (touch), double tap / double click toggles fit and 1:1.
  const endHold = () => {
    const h = holdRef.current;
    holdRef.current = null;
    if (h) window.clearTimeout(h.timer);
    if (h?.held) setBefore(false);
  };
  const viewGestures = {
    onPointerDownCapture: (e: React.PointerEvent) => {
      ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.current.size === 2 && tool !== "crop") {
        const [a, b] = [...ptrs.current.values()];
        const m = fromCentre((a.x + b.x) / 2, (a.y + b.y) / 2);
        const z = zvRef.current;
        pinch.current = { d: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), s: z.s, mx: m.x, my: m.y, x: z.x, y: z.y };
        panDrag.current = null;
        multiAt.current = performance.now();
        endHold();
        e.stopPropagation();
      }
    },
    onPointerMoveCapture: (e: React.PointerEvent) => {
      if (!ptrs.current.has(e.pointerId)) return;
      ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const p = pinch.current;
      if (p && ptrs.current.size >= 2) {
        const [a, b] = [...ptrs.current.values()];
        const m = fromCentre((a.x + b.x) / 2, (a.y + b.y) / 2);
        const s = Math.min(maxZ, Math.max(1, (p.s * Math.hypot(a.x - b.x, a.y - b.y)) / p.d));
        const k = s / p.s;
        setZv(clampZ(s, m.x - (p.mx - p.x) * k, m.y - (p.my - p.y) * k));
        multiAt.current = performance.now();
        e.stopPropagation();
      }
    },
    onPointerUpCapture: (e: React.PointerEvent) => {
      ptrs.current.delete(e.pointerId);
      if (pinch.current) {
        multiAt.current = performance.now();
        if (ptrs.current.size < 2) pinch.current = null;
      }
    },
    onPointerCancelCapture: (e: React.PointerEvent) => {
      ptrs.current.delete(e.pointerId);
      if (ptrs.current.size < 2) pinch.current = null;
    },
    onPointerDown: (e: React.PointerEvent) => {
      if (tool !== "none" || ptrs.current.size > 1 || (e.pointerType === "mouse" && e.button !== 0)) return;
      if (zvRef.current.s > 1.01) {
        panDrag.current = { x: e.clientX, y: e.clientY, px: zvRef.current.x, py: zvRef.current.y };
        (e.currentTarget as Element).setPointerCapture(e.pointerId);
      }
      if (e.pointerType !== "mouse")
        holdRef.current = { x: e.clientX, y: e.clientY, held: false, timer: window.setTimeout(() => ((holdRef.current!.held = true), setBefore(true)), 350) };
    },
    onPointerMove: (e: React.PointerEvent) => {
      const h = holdRef.current;
      if (h && !h.held && Math.hypot(e.clientX - h.x, e.clientY - h.y) > 12) window.clearTimeout(h.timer);
      const d = panDrag.current;
      if (d && ptrs.current.size <= 1) setZv(clampZ(zvRef.current.s, d.px + e.clientX - d.x, d.py + e.clientY - d.y));
    },
    onPointerUp: (e: React.PointerEvent) => {
      panDrag.current = null;
      const h = holdRef.current;
      holdRef.current = null;
      if (!h || tool !== "none") return;
      window.clearTimeout(h.timer);
      if (h.held) return setBefore(false);
      if (multiAt.current >= performance.now() - 400) return;
      const dx = e.clientX - h.x;
      const dy = e.clientY - h.y;
      if (Math.hypot(dx, dy) < 10) {
        const t = performance.now();
        const l = lastTap.current;
        if (l && t - l.t < 300 && Math.hypot(e.clientX - l.x, e.clientY - l.y) < 30) {
          lastTap.current = null;
          const p = fromCentre(e.clientX, e.clientY);
          return toggleZoom(p.x, p.y);
        }
        lastTap.current = { t, x: e.clientX, y: e.clientY };
        return;
      }
      if (zvRef.current.s <= 1.01 && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
      // swipe up = pick, down = reject (like the loupe in the library)
      else if (zvRef.current.s <= 1.01 && id && Math.abs(dy) > 60 && Math.abs(dy) > Math.abs(dx) * 1.5) {
        void setFlag([id], dy < 0 ? 1 : -1);
        toast(dy < 0 ? "Markiert" : "Abgelehnt", "info", undoAction);
      }
    },
    onPointerCancel: () => {
      panDrag.current = null;
      endHold();
    },
    onDoubleClick: (e: React.MouseEvent) => {
      if (tool !== "none") return;
      const p = fromCentre(e.clientX, e.clientY);
      toggleZoom(p.x, p.y);
    },
  };

  // ---- context menu on the photo ----------------------------------------------------------
  const lastPointer = useRef("mouse");
  const pickTool = (t: Tool) => {
    setTool(t);
    if (layout !== "desktop") setPanel(t === "crop" || t === "heal" || t === "mask" ? t : "edit");
  };
  const viewMenu = (): MenuEntry[] | null => {
    // touch: press and hold shows the original, no menu
    if (lastPointer.current !== "mouse" || !asset || !src) return null;
    if (tool === "crop")
      return [
        { heading: "Freistellen" },
        { label: "Links drehen", icon: <RotateCcw />, onClick: () => setGeo({ ...r.geo, rot: (r.geo.rot + 3) % 4, crop: null, aspect: 0 }, "Gedreht") },
        { label: "Rechts drehen", icon: <RotateCw />, onClick: () => setGeo({ ...r.geo, rot: (r.geo.rot + 1) % 4, crop: null, aspect: 0 }, "Gedreht") },
        { label: "Freistellen zurücksetzen", icon: <Undo2 />, onClick: () => setGeo({ ...DEF.geo }, "Freistellen zurückgesetzt") },
        "-",
        { label: "Fertig", icon: <Check />, hint: "↩", onClick: () => pickTool("none") },
      ];
    if (tool === "heal")
      return [
        { heading: "Reparieren" },
        selSpot >= 0 && {
          label: "Punkt löschen",
          icon: <Trash2 />,
          hint: "⌫",
          onClick: () => {
            commit("Punkt entfernt", { ...r, spots: r.spots.filter((_, i) => i !== selSpot) });
            setSelSpot(-1);
          },
        },
        r.spots.length > 0 && {
          label: `Alle Punkte entfernen (${r.spots.length})`,
          icon: <Trash2 />,
          danger: true,
          onClick: () => {
            commit("Alle Punkte entfernt", { ...r, spots: [] });
            setSelSpot(-1);
          },
        },
        "-",
        { label: zoomed ? "Einpassen" : "1:1", icon: <ZoomIn />, hint: "Z", onClick: () => toggleZoom() },
        { label: "Fertig", icon: <Check />, hint: "↩", onClick: () => pickTool("none") },
      ];
    const rating = asset.rating ?? 0;
    return [
      { heading: asset.name },
      { label: "Vorher/Nachher", icon: <SplitSquareHorizontal />, checked: before, hint: "\\", onClick: () => setBefore(!before) },
      { label: zoomed ? "Einpassen" : "1:1 (Originalpixel)", icon: <ZoomIn />, hint: "Z", onClick: () => toggleZoom() },
      "-",
      { label: "Rückgängig", icon: <Undo2 />, hint: "⌘Z", disabled: hIndex <= 0, onClick: () => jump(hIndex - 1) },
      { label: "Wiederholen", icon: <Redo2 />, hint: "⌘⇧Z", disabled: hIndex >= history.length - 1, onClick: () => jump(hIndex + 1) },
      "-",
      { label: "Automatisch", icon: <Wand2 />, onClick: auto },
      { label: "Vorherige Einstellungen", icon: <ChevronLeft />, disabled: idx <= 0, onClick: () => previous() },
      { label: "Einstellungen kopieren", icon: <ClipboardCopy />, hint: "⌘⇧C", onClick: () => copySettings(compact(r), DEFAULT_COPY_GROUPS) },
      !!getState().clipboard && {
        label: "Einstellungen einfügen",
        icon: <ClipboardPaste />,
        hint: "⌘⇧V",
        onClick: () => pasteSettings(targets()).then(() => reloadRecipe()),
      },
      "-",
      { label: "Freistellen & Ausrichten", icon: <Crop />, hint: "R", onClick: () => pickTool("crop") },
      { label: "Reparieren", icon: <Bandage />, hint: "Q", onClick: () => pickTool("heal") },
      { label: "Masken", icon: <CircleDot />, hint: "K", onClick: () => pickTool("mask") },
      "-",
      {
        custom: (close) => (
          <div className="flex items-center justify-between px-1.5 py-0.5">
            <Stars value={rating} onChange={(n) => (close(), void setRating([asset.id], n))} />
          </div>
        ),
      },
      asset.flag !== 1 && { label: "Markieren", icon: <Flag />, hint: "M", onClick: () => setFlag([asset.id], 1) },
      asset.flag !== -1 && { label: "Ablehnen", icon: <FlagOff />, hint: "X", onClick: () => setFlag([asset.id], -1) },
      asset.flag !== 0 && { label: "Markierung aufheben", icon: <Undo2 />, hint: "U", onClick: () => setFlag([asset.id], 0) },
      "-",
      isEdited(compact(r)) && { label: "Alles zurücksetzen", icon: <RotateCcw />, danger: true, onClick: () => commit("Zurückgesetzt", full(null)) },
      { label: "Zurück zur Bibliothek", icon: <ArrowLeft />, hint: "G", onClick: () => setState({ module: "library" }) },
    ];
  };

  const viewArea = (
    <div
      ref={viewRef}
      onContextMenu={onMenu(viewMenu)}
      className={cn("relative min-h-0 flex-1 touch-none overflow-hidden select-none", zoomed && tool === "none" && "cursor-grab")}
      {...viewGestures}
      onPointerDownCapture={(e) => {
        lastPointer.current = e.pointerType;
        viewGestures.onPointerDownCapture(e);
      }}
    >
      <div className="flex h-full w-full items-center justify-center" style={{ padding: pad }}>
        <div
          className="relative shrink-0 will-change-transform"
          style={
            css
              ? ({
                  width: css.w,
                  height: css.h,
                  transform: `translate(${zv.x}px, ${zv.y}px) scale(${zv.s})`,
                  "--iz": 1 / zv.s,
                } as React.CSSProperties)
              : { display: "none" }
          }
        >
          <canvas ref={canvasRef} className="block h-full w-full shadow-[0_20px_60px_-20px_rgba(0,0,0,0.9)]" />
          {tool === "crop" && src && <CropOverlay geo={r.geo} W={W} H={H} onChange={(g) => setGeo(g)} onCommit={(g) => setGeo(g, "Freistellen")} />}
          {(tool === "mask" || (tool === "heal" && people)) && src && renRef.current && out && (
            <MaskOverlay
              map={renRef.current.mapper(r)}
              srcW={W}
              srcH={H}
              outW={out.w}
              comp={tool === "mask" ? curComp : null}
              brush={mBrush}
              zoom={zv.s}
              pan={zv}
              layer={viewRef.current}
              blocked={(t) => multiAt.current >= t}
              people={people ? people.found.map((f, i) => ({ box: f.box, selected: people.selected[i] })) : null}
              onPerson={(i) => peoplePick?.toggle(i)}
              onChange={(c) => {
                setMaskFlash(true);
                setR(withComp(c));
              }}
              onCommit={(label, c) => commit(label, withComp(c))}
              onStroke={(st) => {
                setMaskFlash(true);
                if (curComp) commit(st.erase ? "Radiert" : "Gemalt", withComp({ ...curComp, strokes: [...(curComp.strokes ?? []), st] }));
              }}
            />
          )}
          {tool === "heal" && !people && brush.mode === "ai" && src && renRef.current && out && (
            <AiOverlay
              map={renRef.current.mapper(r)}
              srcW={W}
              srcH={H}
              outW={out.w}
              brush={brush.r}
              zoom={zv.s}
              mode={aiTool}
              strokes={aiSel.strokes}
              maskUrl={aiSel.url}
              clicks={aiSel.clicks}
              blocked={(t) => multiAt.current >= t || !!aiBusy}
              onStroke={(st) => setAiSel((s) => ({ ...s, strokes: [...s.strokes, st] }))}
              onTap={(x, y, add) => void aiTap(x, y, add)}
            />
          )}
          {tool === "heal" && !people && brush.mode !== "ai" && src && renRef.current && out && (
            <HealOverlay
              spots={r.spots}
              selected={selSpot}
              map={renRef.current.mapper(r)}
              srcW={W}
              srcH={H}
              outW={out.w}
              brush={selSpot >= 0 ? (r.spots[selSpot]?.r ?? brush.r) : brush.r}
              zoom={zv.s}
              pan={zv}
              blocked={(t) => multiAt.current >= t}
              layer={viewRef.current}
              marked={brush.mode === "remove" && quickAi ? aiQueue : undefined}
              onSelect={setSelSpot}
              onAdd={(x, y) => {
                if (brush.mode === "remove" && quickAi && ai?.available) {
                  if (aiBusy) return;
                  // tapping a marked circle again unmarks it
                  const long = Math.max(W, H);
                  const hit = aiQueue.findIndex((c) => Math.hypot((c.x - x) * W, (c.y - y) * H) <= c.r * long);
                  return setAiQueue(hit >= 0 ? aiQueue.filter((_, i) => i !== hit) : [...aiQueue, { x, y, r: brush.r }]);
                }
                // sample the source from the pixels with the existing spots applied
                const data = new Float32Array(src.data);
                if (r.spots.length) applySpots(data, W, H, r.spots, patches);
                const s = autoSource(data, W, H, x, y, brush.r);
                const spot: Spot = { x, y, r: brush.r, sx: s.sx, sy: s.sy, mode: brush.mode, feather: brush.feather, opacity: 1 };
                commit(MODE_LABEL[brush.mode], { ...r, spots: [...r.spots, spot] });
                // "Entfernen" shows the result right away; heal/clone select the spot to adjust the source
                setSelSpot(brush.mode === "remove" ? -1 : r.spots.length);
              }}
              onMove={(i, x, y, which) => {
                const spots = r.spots.map((s, k) => {
                  if (k !== i || s.mode === "ai") return s;
                  if (which === "src") return { ...s, sx: x, sy: y };
                  return { ...s, sx: s.sx + (x - s.x), sy: s.sy + (y - s.y), x, y };
                });
                setR({ ...r, spots });
              }}
              onMoveCommit={() => commit("Punkt verschoben")}
            />
          )}
        </div>
      </div>
      {!src && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-10">
          <img src={`/api/assets/${id}/thumb?size=preview`} alt="" className="max-h-[75%] max-w-[85%] object-contain opacity-60 blur-[1px]" />
          {loading && (
            <div className="glass flex items-center gap-2 rounded-full border border-line px-4 py-1.5 text-[12px] text-muted">
              <Loader2 className="size-3.5 animate-spin" />
              {loading.text}
              {loading.p > 0 && ` ${Math.round(loading.p * 100)} %`}
            </div>
          )}
          {loadError && <div className="rounded-xl bg-danger-soft px-4 py-2 text-[12px] text-danger">{loadError}</div>}
        </div>
      )}
      {peek && tool === "heal" && css && out && (
        // brush size preview in screen pixels, for every brush mode (also while a spot is selected)
        <svg className="pointer-events-none absolute inset-0 z-20 h-full w-full">
          {(() => {
            const rad = (selSpot >= 0 ? (r.spots[selSpot]?.r ?? brush.r) : brush.r) * Math.max(W, H) * ((css.w * zv.s) / out.w);
            return (
              <>
                <circle cx="50%" cy="50%" r={rad} fill="rgba(255,255,255,0.12)" stroke="black" strokeOpacity={0.5} strokeWidth={3} />
                <circle cx="50%" cy="50%" r={rad} fill="none" stroke="white" strokeWidth={1.5} />
              </>
            );
          })()}
        </svg>
      )}
      {hiRes.state === "loading" && !aiBusy && (
        <div className="glass pointer-events-none absolute top-4 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full border border-line px-3 py-1 text-[12px] text-muted">
          <Loader2 className="size-3.5 animate-spin" />
          Volle Auflösung{hiRes.p > 0 && ` ${Math.round(hiRes.p * 100)} %`}
        </div>
      )}
      {aiBusy && (
        <div className="glass pointer-events-none absolute top-4 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full border border-line px-4 py-1.5 text-[13px] text-fg">
          <Loader2 className="size-4 animate-spin" />
          {aiBusy}
        </div>
      )}
      {engineError && <div className="absolute top-4 left-1/2 -translate-x-1/2 rounded-xl bg-danger-soft px-4 py-2 text-[12px] text-danger">{engineError}</div>}
    </div>
  );

  const editPanel = (
    <>
      <div className="border-b border-line p-3">
        <Histogram
          hist={hist}
          info={
            info && (
              <>
                {info.iso && <span>ISO {info.iso}</span>}
                {info.focalLength && <span>{Math.round(info.focalLength)} mm</span>}
                {info.fNumber && <span>f/{info.fNumber}</span>}
                {info.exposureTime && <span>{info.exposureTime} s</span>}
              </>
            )
          }
        />
      </div>
      <TransferButtons t={transfer} className="border-b border-line p-3" />
      {lensPanel(false)}
      <BasicPanel {...api_} onAuto={auto} />
      <CurvePanel {...api_} />
      <HslPanel {...api_} />
      <DetailPanel {...api_} />
      <EffectsPanel {...api_} />
      <div className="flex gap-2 p-3">
        <Button size="sm" className="flex-1" disabled={idx <= 0} onClick={() => void previous()} title="Einstellungen des vorherigen Fotos übernehmen">
          Vorherige
        </Button>
        <Button
          size="sm"
          className="flex-1"
          onClick={() => {
            const next = full(null);
            commit("Zurückgesetzt", next);
          }}
        >
          Zurücksetzen
        </Button>
      </div>
      <p className="px-3 pb-4 text-[11px] text-subtle">
        Alles bleibt veränderbar, bis du finalisierst. Gruppen: {GROUPS.length} · Doppelklick auf einen Regler setzt ihn zurück.
      </p>
    </>
  );

  // ---- touch layouts (iPad / iPhone) ----------------------
  function touchLayout() {
    const phone = layout === "phone";
    const choose = (p: Panel) => {
      const next = panel === p && !(phone && (p === "crop" || p === "heal" || p === "mask")) ? (phone ? null : p === "edit" ? null : "edit") : p;
      setPanel(next);
      setTool(next === "crop" ? "crop" : next === "heal" ? "heal" : next === "mask" ? "mask" : "none");
    };
    const histogram = (
      <div className="px-4 pt-3 pb-2">
        <Histogram
          hist={hist}
          info={
            info && (
              <>
                {info.iso && <span>ISO {info.iso}</span>}
                {info.focalLength && <span>{Math.round(info.focalLength)} mm</span>}
                {info.fNumber && <span>f/{info.fNumber}</span>}
                {info.exposureTime && <span>{info.exposureTime} s</span>}
              </>
            )
          }
        />
      </div>
    );
    const resetRow = (
      <div className="flex gap-2 px-4 py-3">
        <Button size="sm" className="flex-1" disabled={idx <= 0} onClick={() => void previous()}>
          Vorherige
        </Button>
        <Button size="sm" className="flex-1" onClick={() => commit("Zurückgesetzt", full(null))}>
          Alles zurücksetzen
        </Button>
      </div>
    );
    const historyList = (
      <div className="space-y-0.5 px-3 py-2">
        {history
          .map((h, i) => ({ h, i }))
          .reverse()
          .map(({ h, i }) => (
            <button
              key={i}
              onClick={() => jump(i)}
              className={cn(
                "block w-full truncate rounded-lg px-3 py-2 text-left text-[15px]",
                i === hIndex ? "bg-accent-soft text-fg" : i > hIndex ? "text-subtle/60" : "text-muted active:bg-surface-2",
              )}
            >
              {h.label}
            </button>
          ))}
      </div>
    );
    const presets = (
      <PresetList
        currentRecipe={() => compact(r)}
        onApply={(p) => {
          const groups = presetGroups(p);
          const f = full(p.recipe);
          const next = { ...r };
          for (const g of groups) (next as Record<string, unknown>)[g] = f[g];
          commit(`Preset: ${p.name}`, next);
        }}
      />
    );
    const more = <FinalizeSection bare />;
    const body = (p: Panel | null) => {
      switch (p) {
        case "light":
          return <LightBody {...api_} />;
        case "color":
          return <ColorBody {...api_} />;
        case "effects":
          return <EffectsBody {...api_} />;
        case "detail":
          return <DetailPanel {...api_} bare />;
        case "lens":
          return lensPanel(true);
        case "presets":
          return presets;
        case "history":
          return historyList;
        case "more":
          return more;
        case "crop":
          return cropBar;
        case "heal":
          return healBar;
        case "mask":
          return maskPanel;
        case "edit":
          return (
            <>
              {histogram}
              <div className="px-4 pb-2">
                <Button className="w-full" icon={<Wand2 className="size-4" />} onClick={auto}>
                  Automatisch
                </Button>
              </div>
              <TransferButtons t={transfer} className="px-4 pb-3" />
              <TouchGroup id="lens" title="Optik" icon={<Focus className="size-5" />}>
                {lensPanel(true)}
              </TouchGroup>
              <TouchGroup id="light" title="Licht" icon={<Sun className="size-5" />}>
                <LightBody {...api_} />
              </TouchGroup>
              <TouchGroup id="color" title="Farbe" icon={<Thermometer className="size-5" />}>
                <ColorBody {...api_} />
              </TouchGroup>
              <TouchGroup id="effects" title="Effekte" icon={<Aperture className="size-5" />}>
                <EffectsBody {...api_} />
              </TouchGroup>
              <TouchGroup id="detail" title="Details" icon={<Triangle className="size-5" />}>
                <DetailPanel {...api_} bare />
              </TouchGroup>
              {resetRow}
            </>
          );
        default:
          return null;
      }
    };

    const topBar = (
      <div className="flex h-14 shrink-0 items-center gap-1 border-b border-line bg-bg px-2">
        <IconButton title="Zurück zur Bibliothek" onClick={() => setState({ module: "library" })}>
          <ChevronLeft className="size-6" />
        </IconButton>
        <div className="min-w-0 flex-1 px-1">
          <div className="truncate text-[15px] font-semibold">{asset!.name}</div>
          <div className="text-[12px] text-subtle tabular-nums">
            {idx + 1} von {vis.length}
            {before ? " · Vorher" : ""}
          </div>
        </div>
        {!phone && (
          <>
            <IconButton title="Vorheriges Foto" disabled={idx <= 0} onClick={() => go(-1)}>
              <ChevronLeft className="size-5" />
            </IconButton>
            <IconButton title="Nächstes Foto" disabled={idx >= vis.length - 1} onClick={() => go(1)}>
              <ChevronRight className="size-5" />
            </IconButton>
            <div className="mx-1 h-6 w-px bg-line" />
          </>
        )}
        <IconButton title="Rückgängig" disabled={hIndex <= 0} onClick={() => jump(hIndex - 1)}>
          <Undo2 className="size-5" />
        </IconButton>
        <IconButton title="Wiederholen" disabled={hIndex >= history.length - 1} onClick={() => jump(hIndex + 1)}>
          <Redo2 className="size-5" />
        </IconButton>
        <IconButton title="Vorher/Nachher (oder Foto gedrückt halten)" active={before} onClick={() => setBefore(!before)}>
          <SplitSquareHorizontal className="size-5" />
        </IconButton>
        {phone && panel === "edit" && (
          <IconButton
            title="Einstellungen kopieren / einfügen"
            onClick={(e) => {
              const b = (e.currentTarget as HTMLElement).getBoundingClientRect();
              openMenu(b.right, b.bottom + 4, [
                { heading: "Einstellungen" },
                { label: "Kopieren …", icon: <ClipboardCopy />, disabled: !transfer.canCopy, onClick: transfer.copy },
                { label: transfer.n > 1 ? `Einfügen (${transfer.n})` : "Einfügen", icon: <ClipboardPaste />, disabled: !transfer.canPaste, onClick: transfer.paste },
                transfer.others.length > 0 && { label: `Synchronisieren (${transfer.others.length}) …`, icon: <RefreshCcw />, onClick: transfer.sync },
                "-",
                { label: "Wie vorheriges Foto", icon: <History />, disabled: idx <= 0, onClick: () => void previous() },
                { label: "Alles zurücksetzen", icon: <RotateCcw />, onClick: () => commit("Zurückgesetzt", full(null)) },
              ]);
            }}
          >
            <ClipboardPaste className="size-5" />
          </IconButton>
        )}
        <InfoButton />
        <IconButton title="Teilen" disabled={!id} onClick={() => id && openShare([id], { [id]: compact(r) })}>
          <Share2 className="size-5" />
        </IconButton>
        {!phone && (
          <>
            <IconButton title="Zoom: Einpassen / 1:1 (auch zwei Finger oder doppelt tippen)" active={zoomed} onClick={() => toggleZoom()}>
              <ZoomIn className="size-5" />
            </IconButton>
            <IconButton
              title="Filmstreifen"
              active={film}
              onClick={() => {
                localStorage.setItem("immerse.touchFilm", film ? "0" : "1");
                setFilm(!film);
              }}
            >
              <GalleryHorizontal className="size-5" />
            </IconButton>
          </>
        )}
      </div>
    );

    if (phone) {
      // Phone: a fixed main bar; "Bearbeiten" adds a row of categories above it and
      // shows the sliders of one category at a time (tap the active one again to fold them away).
      const tabs: [Panel, string, React.ReactNode][] = [
        ["edit", "Bearbeiten", <SlidersHorizontal key="e" className="size-[22px]" />],
        ["presets", "Presets", <Layers key="p" className="size-[22px]" />],
        ["crop", "Freistellen", <Crop key="c" className="size-[22px]" />],
        ["heal", "Reparieren", <Bandage key="h" className="size-[22px]" />],
        ["mask", "Masken", <CircleDot key="k" className="size-[22px]" />],
        ["history", "Verlauf", <History key="hi" className="size-[22px]" />],
        ["more", "Finalisieren", <Send key="m" className="size-[22px]" />],
      ];
      const pickCat = (c: PhoneCat) => {
        if (c === phoneCat) return setPhoneSheet(!phoneSheet);
        localStorage.setItem("immerse.phoneCat", c);
        setPhoneCat(c);
        setPhoneSheet(true);
      };
      const chip = "flex h-9 shrink-0 items-center gap-1 rounded-full px-[11px] text-[14px] font-medium transition";
      return (
        <div className="flex h-full flex-col bg-canvas">
          {topBar}
          <div className="relative flex min-h-0 flex-1 flex-col">{viewArea}</div>
          {panel === "edit" ? (
            <div className="shrink-0 border-t border-line bg-surface">
              {phoneSheet && <div className="sliders-inline scroll-thin max-h-[30vh] overflow-y-auto py-1">{body(phoneCat)}</div>}
              <div className={cn("no-scrollbar flex items-center justify-between overflow-x-auto px-1.5 py-2", phoneSheet && "border-t border-line")}>
                <button onClick={auto} className={cn(chip, "text-muted active:bg-surface-2")}>
                  <Wand2 className="size-4" />
                  Auto
                </button>
                <div className="h-5 w-px shrink-0 bg-line" />
                {PHONE_CATS.map(([c, label]) => (
                  <button
                    key={c}
                    onClick={() => pickCat(c)}
                    className={cn(chip, c === phoneCat && phoneSheet ? "bg-accent-soft text-fg" : c === phoneCat ? "text-fg" : "text-subtle active:bg-surface-2")}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            panel && <div className="scroll-thin max-h-[36vh] shrink-0 overflow-y-auto border-t border-line bg-surface pt-1">{body(panel)}</div>
          )}
          <nav className="flex h-[64px] shrink-0 items-stretch border-t border-line bg-bg px-0.5">
            {tabs.map(([id, label, icon]) => (
              <button
                key={id}
                onClick={() => choose(id)}
                className={cn(
                  "flex min-w-0 flex-1 flex-col items-center justify-center gap-1 text-[10.5px] font-medium tracking-tight max-[380px]:text-[10px]",
                  panel === id ? "text-fg" : "text-subtle",
                )}
              >
                {icon}
                <span className="max-w-full truncate">{label}</span>
              </button>
            ))}
          </nav>
        </div>
      );
    }

    // Tablet: photo left, panel + tool rail on the right, filmstrip below.
    const rail: [Panel, string, React.ReactNode][] = [
      ["edit", "Bearbeiten", <SlidersHorizontal key="e" className="size-[22px]" />],
      ["presets", "Presets", <Layers key="p" className="size-[22px]" />],
      ["crop", "Freistellen", <Crop key="c" className="size-[22px]" />],
      ["heal", "Reparieren", <Bandage key="h" className="size-[22px]" />],
      ["mask", "Masken", <CircleDot key="k" className="size-[22px]" />],
      ["history", "Verlauf", <History key="hi" className="size-[22px]" />],
      ["more", "Finalisieren", <Send key="m" className="size-[22px]" />],
    ];
    return (
      <div className="flex h-full flex-col">
        {topBar}
        <div className="flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col bg-canvas">
            <div className="relative flex min-h-0 flex-1 flex-col">{viewArea}</div>
            {film && <Filmstrip />}
          </div>
          {panel && (
            <aside className="scroll-thin w-[23rem] shrink-0 overflow-y-auto border-l border-line bg-surface">
              <div className="sticky top-0 z-10 flex h-12 items-center border-b border-line bg-surface px-4 text-[16px] font-semibold">
                {rail.find((x) => x[0] === panel)?.[1]}
              </div>
              {body(panel)}
            </aside>
          )}
          <nav className="flex w-[68px] shrink-0 flex-col items-center gap-1 border-l border-line bg-bg py-2">
            {rail.map(([id, label, icon]) => (
              <button
                key={id}
                title={label}
                onClick={() => choose(id)}
                className={cn(
                  "flex w-[60px] flex-col items-center gap-1 rounded-xl py-2 text-[10.5px] font-medium transition",
                  panel === id ? "bg-accent-soft text-fg" : "text-subtle active:bg-surface-2",
                )}
              >
                {icon}
                {label}
              </button>
            ))}
          </nav>
        </div>
      </div>
    );
  }

  if (layout !== "desktop")
    return (
      <>
        {touchLayout()}
        {transfer.dialogs}
      </>
    );

  return (
    <div className="flex h-full flex-col">
      <div className="flex min-h-0 flex-1">
        {/* left panel */}
        <aside className="scroll-thin w-64 shrink-0 overflow-y-auto border-r border-line bg-surface/40">
          <Section title="Navigator" id="nav">
            <div className="checker flex aspect-[3/2] items-center justify-center overflow-hidden rounded-lg">
              <img src={thumbUrl(asset.id, asset.edited)} alt="" className="max-h-full max-w-full object-contain" />
            </div>
            <div className="mt-2 truncate text-[12px] font-semibold" title={asset.name}>
              {asset.name}
            </div>
            {info && (
              <div className="text-[11px] text-subtle">
                {[
                  info.camera,
                  info.focalLength && `${Math.round(info.focalLength)} mm`,
                  info.fNumber && `f/${info.fNumber}`,
                  info.exposureTime && `${info.exposureTime} s`,
                  info.iso && `ISO ${info.iso}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            )}
          </Section>
          <PresetList
            currentRecipe={() => compact(r)}
            onApply={(p) => {
              const groups = presetGroups(p);
              const f = full(p.recipe);
              const next = { ...r };
              for (const g of groups) (next as Record<string, unknown>)[g] = f[g];
              commit(`Preset: ${p.name}`, next);
              const others = getState().selection.filter((x) => x !== id);
              if (others.length) void applyToMany(others, p.recipe, groups);
            }}
          />
          <Section title="Verlauf" id="history">
            <div className="scroll-thin max-h-56 space-y-0.5 overflow-y-auto">
              {history
                .map((h, i) => ({ h, i }))
                .reverse()
                .map(({ h, i }) => (
                  <button
                    key={i}
                    onClick={() => jump(i)}
                    className={cn(
                      "block w-full truncate rounded-md px-2 py-1 text-left text-[12px]",
                      i === hIndex ? "bg-accent-soft text-fg" : i > hIndex ? "text-subtle/60" : "text-muted hover:bg-surface-2",
                    )}
                  >
                    {h.label}
                  </button>
                ))}
            </div>
          </Section>
          <FinalizeSection />
        </aside>

        {/* centre */}
        <div className="flex min-w-0 flex-1 flex-col bg-canvas">
          <div className="flex h-11 shrink-0 items-center gap-1 border-b border-line px-3">
            <IconButton title="Zurück zur Bibliothek (G)" onClick={() => setState({ module: "library" })}>
              <ArrowLeft className="size-4" />
            </IconButton>
            <div className="mx-1 h-5 w-px bg-line" />
            <IconButton title="Freistellen & Ausrichten (R)" active={tool === "crop"} onClick={() => setTool(tool === "crop" ? "none" : "crop")}>
              <Crop className="size-4" />
            </IconButton>
            <IconButton title="Bereichsreparatur (Q)" active={tool === "heal"} onClick={() => setTool(tool === "heal" ? "none" : "heal")}>
              <Bandage className="size-4" />
            </IconButton>
            <IconButton title="Masken (K)" active={tool === "mask"} onClick={() => setTool(tool === "mask" ? "none" : "mask")}>
              <CircleDot className="size-4" />
            </IconButton>
            <div className="mx-1 h-5 w-px bg-line" />
            <IconButton title="Vorher/Nachher (\)" active={before} onClick={() => setBefore(!before)}>
              <SplitSquareHorizontal className="size-4" />
            </IconButton>
            <IconButton title="Zoom: Einpassen / 1:1 (Z, Doppelklick, Pinch)" active={zoomed} onClick={() => toggleZoom()}>
              <ZoomIn className="size-4" />
            </IconButton>
            <div className="mx-1 h-5 w-px bg-line" />
            <IconButton title="Rückgängig (⌘Z)" disabled={hIndex <= 0} onClick={() => jump(hIndex - 1)}>
              <Undo2 className="size-4" />
            </IconButton>
            <IconButton title="Wiederholen (⌘⇧Z)" disabled={hIndex >= history.length - 1} onClick={() => jump(hIndex + 1)}>
              <Redo2 className="size-4" />
            </IconButton>
            <div className="mx-1 h-5 w-px bg-line" />
            <InfoButton />
            <IconButton title="Teilen (⌘⇧E)" disabled={!id} onClick={() => id && openShare([id], { [id]: compact(r) })}>
              <Share2 className="size-4" />
            </IconButton>
            <div className="flex-1" />
            {before && <span className="rounded-full bg-surface-3 px-2.5 py-0.5 text-[11px] text-muted">Vorher</span>}
            <span className="ml-2 text-[11px] text-subtle tabular-nums">
              {idx + 1} / {vis.length}
            </span>
          </div>

          {tool === "crop" && cropBar}

          {tool === "heal" && healBar}

          {tool === "mask" && maskBar}

          {viewArea}
        </div>

        {/* right panel */}
        <aside className="scroll-thin w-80 shrink-0 overflow-y-auto border-l border-line bg-surface/40">{tool === "mask" ? maskPanel : editPanel}</aside>
      </div>
      <Filmstrip />
      {transfer.dialogs}
    </div>
  );
}

function Filmstrip() {
  const list = useApp(visibleAssets);
  const current = useApp((s) => s.current);
  const selection = useApp((s) => s.selection);
  const sel = useMemo(() => new Set(selection), [selection]);
  const ref = useRef<HTMLDivElement>(null);
  const [vp, setVp] = useState({ left: 0, w: 1200 });
  const size = 84;
  const gap = 6;
  useEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => setVp((v) => ({ ...v, w: el.clientWidth })));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const el = ref.current;
    const i = list.findIndex((a) => a.id === current);
    if (!el || i < 0) return;
    const x = i * (size + gap);
    if (x < el.scrollLeft || x + size > el.scrollLeft + el.clientWidth) el.scrollTo({ left: x - el.clientWidth / 2 + size / 2, behavior: "smooth" });
  }, [current, list]);
  const first = Math.max(0, Math.floor(vp.left / (size + gap)) - 4);
  const last = Math.min(list.length, Math.ceil((vp.left + vp.w) / (size + gap)) + 4);
  return (
    <div className="shrink-0 border-t border-line bg-surface/50">
      {/* the strip has its own height; a classic (non-overlay) scrollbar goes below it, not over the photos */}
      <div
        ref={ref}
        className="scroll-thin relative overflow-x-auto overflow-y-hidden"
        onScroll={(e) => setVp((v) => ({ ...v, left: (e.target as HTMLDivElement).scrollLeft }))}
        onWheel={(e) => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) (e.currentTarget as HTMLDivElement).scrollLeft += e.deltaY;
        }}
      >
        <div className="relative" style={{ width: list.length * (size + gap) + 16, height: size + 20 }}>
          {list.slice(first, last).map((a, k) => (
            <div key={a.id} className="absolute top-[10px]" style={{ left: 8 + (first + k) * (size + gap) }}>
              <Thumb a={a} size={size} compact selected={sel.has(a.id)} current={a.id === current} onClick={(e) => selectClick(a.id, e)} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Collapsible group in the iPad edit panel (Licht, Farbe, Effekte, Details). */
function TouchGroup({ id, title, icon, children }: { id: string; title: string; icon: React.ReactNode; children: React.ReactNode }) {
  const key = `immerse.touchGroup.${id}`;
  const [open, setOpen] = useState(() => (localStorage.getItem(key) ?? (id === "light" ? "1" : "0")) === "1");
  return (
    <section className="border-t border-line">
      <button
        onClick={() => {
          localStorage.setItem(key, open ? "0" : "1");
          setOpen(!open);
        }}
        className="flex h-14 w-full items-center gap-3 px-4 text-left text-[16px] font-semibold"
      >
        <span className="text-muted">{icon}</span>
        <span className="flex-1">{title}</span>
        <ChevronDown className={cn("size-5 text-subtle transition", !open && "-rotate-90")} />
      </button>
      {open && children}
    </section>
  );
}
