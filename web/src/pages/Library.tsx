import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Calendar, ChevronRight, Heart, Menu, PanelRight, Images, Loader2, SlidersHorizontal, Star } from "lucide-react";
import { api, type AssetInfo } from "../lib/api";
import { scopeTitle } from "../lib/assets";
import { pasteSettings } from "../lib/actions";
import { getState, selectClick, setState, targets, useApp, visibleAssets } from "../lib/store";
import { BulkSection, PresetList, applyPreset, currentRecipeFromServer } from "../components/QuickPanel";
import { Thumb } from "../components/Thumb";
import { AlbumTree, ScopeItem } from "../components/Albums";
import { Button, cn, IconButton, Section, Toggle } from "../components/ui";
import { useLayout } from "../lib/layout";

export function Library() {
  const layout = useLayout();
  const [catalog, setCatalog] = useState(false);
  const [panel, setPanel] = useState(false);
  const right = (
    <>
      <InfoSection />
      <PresetList onApply={(p) => void applyPreset(p, targets())} />
      <BulkSection getCurrentRecipe={currentRecipeFromServer} />
    </>
  );
  if (layout === "desktop")
    return (
      <div className="flex h-full">
        <aside className="scroll-thin w-60 shrink-0 overflow-y-auto border-r border-line bg-surface/40">
          <Catalog />
        </aside>
        <Grid />
        <aside className="scroll-thin w-72 shrink-0 overflow-y-auto border-l border-line bg-surface/40">{right}</aside>
      </div>
    );
  // Touch: catalog left (drawer on the phone), actions on demand (drawer from the right).
  const phone = layout === "phone";
  return (
    <div className="relative flex h-full">
      {!phone && (
        <aside className="scroll-thin w-72 shrink-0 overflow-y-auto border-r border-line bg-surface/40">
          <Catalog />
        </aside>
      )}
      <Grid onCatalog={phone ? () => setCatalog(true) : undefined} onPanel={() => setPanel(!panel)} panelOpen={panel} />
      {!phone && panel && <aside className="scroll-thin w-80 shrink-0 overflow-y-auto border-l border-line bg-surface/40">{right}</aside>}
      {phone && (
        <Drawer open={catalog} side="left" onClose={() => setCatalog(false)}>
          <div onClick={(e) => (e.target as HTMLElement).closest("button[data-scope]") && setCatalog(false)}>
            <Catalog />
          </div>
        </Drawer>
      )}
      {phone && (
        <Drawer open={panel} side="right" onClose={() => setPanel(false)}>
          {right}
        </Drawer>
      )}
    </div>
  );
}

/** Slide-over panel for the phone. */
function Drawer({ open, side, onClose, children }: { open: boolean; side: "left" | "right"; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className={cn("fixed inset-0 z-40 transition", open ? "visible" : "pointer-events-none invisible")}>
      <div className={cn("absolute inset-0 bg-black/60 transition-opacity", open ? "opacity-100" : "opacity-0")} onClick={onClose} />
      <aside
        className={cn(
          "scroll-thin absolute top-0 bottom-0 w-[86%] max-w-sm overflow-y-auto border-line bg-surface pt-[var(--top-strip,0px)] pb-[env(safe-area-inset-bottom)] shadow-float transition-transform duration-200",
          side === "left" ? "left-0 border-r" : "right-0 border-l",
          open ? "translate-x-0" : side === "left" ? "-translate-x-full" : "translate-x-full",
        )}
      >
        {children}
      </aside>
    </div>
  );
}

function Catalog() {
  const months = useQuery({ queryKey: ["months"], queryFn: () => api<{ month: string; count: number }[]>("/api/months") });
  const years = useMemo(() => {
    const m = new Map<string, { month: string; count: number }[]>();
    for (const x of months.data ?? []) {
      const y = x.month.slice(0, 4);
      if (!m.has(y)) m.set(y, []);
      m.get(y)!.push(x);
    }
    return [...m.entries()];
  }, [months.data]);
  const [openYear, setOpenYear] = useState<string | null>(() =>
    getState().scope.kind === "month" ? (getState().scope as { month: string }).month.slice(0, 4) : null,
  );
  return (
    <>
      <Section title="Katalog" id="catalog">
        <ScopeItem scope={{ kind: "all" }} icon={<Images className="size-4" />} label="Alle Fotos" />
        <ScopeItem scope={{ kind: "edited" }} icon={<SlidersHorizontal className="size-4" />} label="Bearbeitet" />
        <ScopeItem scope={{ kind: "favorites" }} icon={<Heart className="size-4" />} label="Favoriten" />
      </Section>
      <Section title="Zeitleiste" id="months">
        {months.isLoading && <Loader2 className="size-4 animate-spin text-subtle" />}
        {years.map(([y, ms]) => (
          <div key={y}>
            <button
              onClick={() => setOpenYear(openYear === y ? null : y)}
              className="flex w-full items-center gap-1.5 rounded-lg px-1 py-1.5 text-left text-[12.5px] font-semibold text-muted hover:text-fg touch:py-2.5 touch:text-[15px]"
            >
              <ChevronRight className={cn("size-3.5 transition", openYear === y && "rotate-90")} />
              <Calendar className="size-3.5" />
              <span className="flex-1">{y}</span>
              <span className="text-[11px] font-normal text-subtle tabular-nums">{ms.reduce((a, b) => a + b.count, 0)}</span>
            </button>
            {openYear === y && (
              <div className="ml-5">
                {ms.map((m) => (
                  <ScopeItem
                    key={m.month}
                    scope={{ kind: "month", month: m.month }}
                    label={new Date(Number(m.month.slice(0, 4)), Number(m.month.slice(5, 7)) - 1, 1).toLocaleDateString("de-DE", { month: "long" })}
                    count={m.count}
                  />
                ))}
              </div>
            )}
          </div>
        ))}
      </Section>
      <AlbumTree />
    </>
  );
}

function Grid({ onCatalog, onPanel, panelOpen }: { onCatalog?: () => void; onPanel?: () => void; panelOpen?: boolean } = {}) {
  const layout = useLayout();
  const touch = layout !== "desktop";
  const selectMode = useApp((s) => s.selectMode);
  const scope = useApp((s) => s.scope);
  const all = useApp((s) => s.assets);
  const rawOnly = useApp((s) => s.rawOnly);
  // "Bearbeitet" drops a photo as soon as it is reset (the list itself only reloads with the scope)
  const list = useMemo(() => all.filter((a) => (!rawOnly || a.raw) && (scope.kind !== "edited" || a.edited)), [all, rawOnly, scope.kind]);
  const selection = useApp((s) => s.selection);
  const current = useApp((s) => s.current);
  const sel = useMemo(() => new Set(selection), [selection]);
  const [chosenSize, setSize] = useState(() => Number(localStorage.getItem(touch ? "immerse.gridSizeTouch" : "immerse.gridSize") ?? (touch ? 200 : 168)));
  const ref = useRef<HTMLDivElement>(null);
  const [vp, setVp] = useState({ w: 800, h: 600, top: 0 });
  const loading = useQuery({ queryKey: ["assets", scope], enabled: false }).isFetching && !all.length;

  useEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => setVp((v) => ({ ...v, w: el.clientWidth, h: el.clientHeight })));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => localStorage.setItem(touch ? "immerse.gridSizeTouch" : "immerse.gridSize", String(chosenSize)), [chosenSize, touch]);

  const gap = layout === "phone" ? 3 : 8;
  const pad = layout === "phone" ? 3 : 16;
  // Phone: three (portrait) or more columns filling the width, like the Photos app.
  const size = layout === "phone" ? Math.floor((vp.w - pad * 2 - gap * 2) / 3) - 1 : chosenSize;
  const cols = Math.max(1, Math.floor((vp.w - pad * 2 + gap) / (size + gap)));
  const cell = Math.floor((vp.w - pad * 2 - gap * (cols - 1)) / cols);
  const rowH = cell + gap;
  const rows = Math.ceil(list.length / cols);
  const first = Math.max(0, Math.floor((vp.top - pad) / rowH) - 2);
  const last = Math.min(rows, Math.ceil((vp.top + vp.h) / rowH) + 2);

  // keyboard: arrows move, Enter/D develops, ⌘A selects all, ⌘⇧V pastes
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input, textarea")) return;
      const s = getState();
      const vis = visibleAssets(s);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setState({ selection: vis.map((a) => a.id) });
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "v") {
        e.preventDefault();
        void pasteSettings(targets());
        return;
      }
      const i = vis.findIndex((a) => a.id === s.current);
      const move = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key];
      if (move) {
        e.preventDefault();
        const n = vis[Math.min(vis.length - 1, Math.max(0, (i < 0 ? 0 : i) + move))];
        if (n) selectClick(n.id, { metaKey: false, ctrlKey: false, shiftKey: e.shiftKey });
      }
      if (e.key === "Enter" && s.current) setState({ module: "develop" });
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [cols]);

  // keep current in view
  useEffect(() => {
    const i = list.findIndex((a) => a.id === current);
    const el = ref.current;
    if (i < 0 || !el) return;
    const y = pad + Math.floor(i / cols) * rowH;
    if (y < el.scrollTop) el.scrollTop = y - pad;
    else if (y + rowH > el.scrollTop + el.clientHeight) el.scrollTop = y + rowH - el.clientHeight + pad;
  }, [current, cols, rowH, list]);

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-canvas/60">
      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-line px-4 touch:h-14 touch:gap-2 touch:px-3">
        {onCatalog && (
          <IconButton title="Katalog und Alben" onClick={onCatalog}>
            <Menu className="size-4" />
          </IconButton>
        )}
        <h1 className="min-w-0 truncate font-display text-[14px] font-semibold whitespace-nowrap touch:text-[17px]">{scopeTitle(scope)}</h1>
        <span className="text-[12px] whitespace-nowrap text-subtle tabular-nums touch:text-[14px]">
          {list.length}
          {layout === "phone" ? "" : " Fotos"}
          {selection.length > 1 ? ` · ${selection.length} ausgewählt` : ""}
        </span>
        {loading && <Loader2 className="size-4 animate-spin text-subtle" />}
        <div className="flex-1" />
        {layout !== "phone" && (
          <Toggle
            checked={rawOnly}
            onChange={(v) => setState({ rawOnly: v })}
            label={<span className="text-[12px] whitespace-nowrap text-muted touch:text-[14px]">Nur RAW</span>}
          />
        )}
        {layout !== "phone" && (
          <input
            type="range"
            className="lr shrink-0"
            style={{ width: 112 }}
            min={touch ? 140 : 100}
            max={touch ? 360 : 320}
            value={chosenSize}
            onChange={(e) => setSize(Number(e.target.value))}
            title="Miniaturgröße"
          />
        )}
        {touch && (
          <Button
            size="sm"
            variant={selectMode ? "primary" : "secondary"}
            onClick={() => setState((s) => ({ selectMode: !s.selectMode, selection: s.selectMode ? [] : s.selection }))}
          >
            {selectMode ? "Fertig" : "Auswählen"}
          </Button>
        )}
        {onPanel && (
          <IconButton title="Info, Presets und Aktionen" active={panelOpen} onClick={onPanel}>
            <PanelRight className="size-4" />
          </IconButton>
        )}
      </div>
      <div
        ref={ref}
        className="scroll-thin relative min-h-0 flex-1 overflow-y-auto"
        onScroll={(e) => setVp((v) => ({ ...v, top: (e.target as HTMLDivElement).scrollTop }))}
      >
        <div style={{ height: rows * rowH + pad * 2 }} className="relative">
          {Array.from({ length: Math.max(0, last - first) }, (_, k) => {
            const r = first + k;
            return (
              <div key={r} className="absolute flex" style={{ top: pad + r * rowH, left: pad, gap }}>
                {list.slice(r * cols, r * cols + cols).map((a) => (
                  <Thumb
                    key={a.id}
                    a={a}
                    size={cell}
                    fill={layout === "phone"}
                    selected={sel.has(a.id)}
                    current={a.id === current}
                    onClick={(e) => {
                      // Touch: a tap opens the photo (like Lightroom/Photos), in select mode it toggles.
                      if (touch && selectMode) selectClick(a.id, { metaKey: true, ctrlKey: true, shiftKey: false });
                      else if (touch) setState({ current: a.id, selection: [a.id], anchor: a.id, module: "develop" });
                      else selectClick(a.id, e);
                    }}
                    onDoubleClick={() => setState({ current: a.id, module: "develop" })}
                  />
                ))}
              </div>
            );
          })}
        </div>
        {!loading && !list.length && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-muted">
            <Images className="size-8 text-subtle" />
            <p>Keine Fotos{rawOnly ? " (Filter „Nur RAW“ ist an)" : ""}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function InfoSection() {
  const current = useApp((s) => s.current);
  const { data: info } = useQuery({ queryKey: ["info", current], queryFn: () => api<AssetInfo>(`/api/assets/${current}/info`), enabled: !!current });
  if (!current || !info)
    return (
      <Section title="Info" id="info">
        {<p className="text-[12px] text-subtle">Kein Foto ausgewählt</p>}
      </Section>
    );
  return (
    <Section title="Info" id="info">
      <div className="space-y-1 text-[12px]">
        <div className="truncate font-semibold text-fg" title={info.name}>
          {info.name}
        </div>
        <div className="text-muted">{new Date(info.date).toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" })}</div>
        {info.camera && <div className="text-muted">{info.camera}</div>}
        {info.lens && <div className="truncate text-muted">{info.lens}</div>}
        <div className="flex flex-wrap gap-x-3 text-muted tabular-nums">
          {info.focalLength && <span>{Math.round(info.focalLength)} mm</span>}
          {info.fNumber && <span>f/{info.fNumber}</span>}
          {info.exposureTime && <span>{info.exposureTime} s</span>}
          {info.iso && <span>ISO {info.iso}</span>}
        </div>
        {info.width && info.height && (
          <div className="text-subtle">
            {info.width} × {info.height}
          </div>
        )}
        <div className="flex items-center gap-2 pt-1">
          {info.favorite && <Star className="size-3.5 fill-warning text-warning" />}
          {info.immichLink && (
            <a href={info.immichLink} target="_blank" rel="noreferrer" className="text-accent hover:underline">
              In Immich öffnen
            </a>
          )}
        </div>
      </div>
    </Section>
  );
}
