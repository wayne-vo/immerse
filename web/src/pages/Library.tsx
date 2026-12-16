import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Calendar,
  ChevronRight,
  Columns2,
  CheckSquare,
  ClipboardPaste,
  Filter,
  FilterX,
  Heart,
  ImagePlus,
  Square,
  Menu,
  PanelRight,
  Images,
  Layers,
  Loader2,
  Maximize,
  ScanEye,
  SlidersHorizontal,
  Star,
  Trash2,
  Undo2,
  ArchiveRestore,
} from "lucide-react";
import { api, type AssetInfo, type LibAsset } from "../lib/api";
import { openInfo } from "../components/PhotoInfo";
import { scopeTitle } from "../lib/assets";
import { pasteSettings } from "../lib/actions";
import { getState, pruneSelection, selectClick, setState, targets, useApp, visibleAssets } from "../lib/store";
import { BulkSection, PresetList, applyPreset, currentRecipeFromServer } from "../components/QuickPanel";
import { Thumb } from "../components/Thumb";
import { AlbumTree, ScopeItem } from "../components/Albums";
import { Button, cn, IconButton, Modal, Section, toast, Toggle } from "../components/ui";
import { FlagButtons, Stars } from "../components/Cull";
import { openCompare, openLoupe, restorePhotos, setFlag, setRating, trashRejected, undo } from "../lib/cull";
import { DEFAULT_FILTERS, filtersActive, seriesMap, type Filters } from "../lib/filters";
import { measure, onSharpProgress, sharpProgress } from "../lib/sharpness";
import { useLayout } from "../lib/layout";
import { onMenu } from "../components/Menu";
import { openImport } from "../components/ImportDialog";

export function Library() {
  const layout = useLayout();
  const [catalog, setCatalog] = useState(false);
  const [panel, setPanel] = useState(false);
  const inTrash = useApp((s) => s.scope.kind === "trash");
  const right = inTrash ? (
    <InfoSection />
  ) : (
    <>
      <RatingSection />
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
        <ScopeItem scope={{ kind: "trash" }} icon={<Trash2 className="size-4" />} label="Papierkorb" />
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
      <CullSection />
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
  const filters = useApp((s) => s.filters);
  const list = useApp(visibleAssets);
  const series = useMemo(() => seriesMap(all), [all]);
  const [filterOpen, setFilterOpen] = useState(layout !== "phone");
  const selection = useApp((s) => s.selection);
  const current = useApp((s) => s.current);
  const sel = useMemo(() => new Set(selection), [selection]);
  const [chosenSize, setSize] = useState(() => Number(localStorage.getItem(touch ? "immerse.gridSizeTouch" : "immerse.gridSize") ?? (touch ? 200 : 168)));
  const ref = useRef<HTMLDivElement>(null);
  const [vp, setVp] = useState({ w: 800, h: 600, top: 0 });
  const loading = useQuery({ queryKey: ["assets", scope], enabled: false }).isFetching && !all.length;
  const inTrash = scope.kind === "trash";
  const [restoring, setRestoring] = useState(false);
  const restore = async (ids: string[]) => {
    setRestoring(true);
    await restorePhotos(ids);
    setRestoring(false);
  };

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
      if ((e.target as HTMLElement)?.closest("input, textarea, select")) return;
      const s = getState();
      if (s.view !== "grid") return;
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
      if (e.key === "Enter" && s.current) {
        if (s.scope.kind === "trash") openLoupe(s.current);
        else setState({ module: "develop" });
      }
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
        {inTrash &&
          !!list.length &&
          (layout === "phone" ? (
            <IconButton
              title={selection.length ? `Wiederherstellen (${selection.length})` : "Alle wiederherstellen"}
              disabled={restoring}
              onClick={() => void restore(selection.length ? selection : list.map((a) => a.id))}
            >
              <ArchiveRestore className="size-4" />
            </IconButton>
          ) : (
            <Button
              size="sm"
              icon={<ArchiveRestore className="size-3.5" />}
              loading={restoring}
              onClick={() => void restore(selection.length ? selection : list.map((a) => a.id))}
              title="Zurück in die Immich-Zeitleiste und ihre Alben"
            >
              {selection.length ? `Wiederherstellen (${selection.length})` : "Alle wiederherstellen"}
            </Button>
          ))}
        {selection.length >= 2 && selection.length <= 4 && (
          <IconButton title="Auswahl vergleichen (C)" onClick={() => openCompare(selection)}>
            <Columns2 className="size-4" />
          </IconButton>
        )}
        {layout === "phone" ? (
          <IconButton title="Sichten: Vollbild zum Bewerten (E)" disabled={!list.length} onClick={() => openLoupe()}>
            <Maximize className="size-4" />
          </IconButton>
        ) : (
          <Button size="sm" icon={<Maximize className="size-3.5" />} disabled={!list.length} onClick={() => openLoupe()} title="Vollbild zum Bewerten: Tasten bzw. Wischen (E)">
            Sichten
          </Button>
        )}
        {!inTrash && (
          <IconButton title="Filter" active={filterOpen || filtersActive(filters)} onClick={() => setFilterOpen(!filterOpen)}>
            <Filter className="size-4" />
          </IconButton>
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
      {inTrash ? <TrashBar /> : filterOpen && <FilterBar />}
      <div
        ref={ref}
        className="scroll-thin relative min-h-0 flex-1 overflow-y-auto"
        onContextMenu={onMenu(() => {
          const st = getState();
          return [
            { heading: scopeTitle(scope) },
            !!list.length && { label: "Alle auswählen", icon: <CheckSquare />, hint: "⌘A", onClick: () => setState({ selection: list.map((a) => a.id) }) },
            !!selection.length && { label: "Auswahl aufheben", icon: <Square />, onClick: () => setState({ selection: [] }) },
            !!st.clipboard &&
              !!selection.length && {
                label: `Einstellungen einfügen (${selection.length})`,
                icon: <ClipboardPaste />,
                hint: "⌘⇧V",
                onClick: () => pasteSettings(selection),
              },
            "-",
            inTrash && !!list.length && {
                label: selection.length ? `Wiederherstellen (${selection.length})` : "Alle wiederherstellen",
                icon: <ArchiveRestore />,
                onClick: () => void restore(selection.length ? selection : list.map((a) => a.id)),
              },
            !!list.length && { label: "Sichten (Vollbild)", icon: <Maximize />, hint: "E", onClick: () => openLoupe() },
            series.size > 0 && { label: "Serien prüfen", icon: <Layers />, onClick: () => setState({ view: "series" }) },
            { label: "Rückgängig", icon: <Undo2 />, hint: "⌘Z", onClick: () => undo() },
            "-",
            { label: "Filterleiste", checked: filterOpen, onClick: () => setFilterOpen(!filterOpen) },
            filtersActive(filters) && { label: "Filter zurücksetzen", icon: <FilterX />, onClick: () => (setState({ filters: DEFAULT_FILTERS }), pruneSelection()) },
            { label: "Nur RAW", checked: rawOnly, onClick: () => setState({ rawOnly: !rawOnly }) },
            "-",
            { label: "Fotos importieren …", icon: <ImagePlus />, onClick: () => openImport() },
          ];
        })}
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
                    series={series.get(a.id)}
                    selected={sel.has(a.id)}
                    current={a.id === current}
                    onClick={(e) => {
                      // Touch: a tap opens the photo (like Photos), in select mode it toggles.
                      // ⌘/Ctrl/Shift (iPad with keyboard or trackpad) select like on the desktop.
                      const mod = e.metaKey || e.ctrlKey || e.shiftKey;
                      if (touch && mod) selectClick(a.id, e);
                      else if (touch && selectMode) selectClick(a.id, { metaKey: true, ctrlKey: true, shiftKey: false });
                      else if (touch && inTrash) openLoupe(a.id);
                      else if (touch) setState({ current: a.id, selection: [a.id], anchor: a.id, module: "develop" });
                      else selectClick(a.id, e);
                    }}
                    onDoubleClick={() => (inTrash ? openLoupe(a.id) : setState({ current: a.id, module: "develop" }))}
                  />
                ))}
              </div>
            );
          })}
        </div>
        {!loading && !list.length && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-muted">
            {inTrash ? <Trash2 className="size-8 text-subtle" /> : <Images className="size-8 text-subtle" />}
            <p>
              {inTrash ? "Der Papierkorb ist leer" : "Keine Fotos"}
              {rawOnly ? " (Filter „Nur RAW“ ist an)" : ""}
            </p>
            {filtersActive(filters) && !!all.length && (
              <Button size="sm" onClick={() => (setState({ filters: DEFAULT_FILTERS }), pruneSelection())}>
                Filter zurücksetzen
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Hint above the trash: how long Immich keeps the photos there. */
function TrashBar() {
  const { data } = useQuery({ queryKey: ["trash", "info"], queryFn: () => api<{ days: number | null }>("/api/trash/info"), staleTime: 10 * 60_000 });
  const days = data?.days;
  const phone = useLayout() === "phone";
  return (
    <div className="shrink-0 border-b border-line px-4 py-2 text-[12px] text-muted touch:px-3 touch:text-[14px]">
      {days === 0
        ? "Der Papierkorb ist in Immich aus: Fotos werden sofort endgültig gelöscht."
        : days
          ? `Immich löscht Fotos hier ${days} Tage nach dem Verschieben endgültig.`
          : "Immich löscht Fotos hier nach der eingestellten Frist endgültig."}
      {!phone && " Wiederherstellen holt sie zurück in Zeitleiste und Alben."}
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
        <div className="flex items-center gap-3 pt-1">
          {info.favorite && <Star className="size-3.5 fill-warning text-warning" />}
          <button type="button" className="text-accent hover:underline" onClick={() => openInfo(info.id)}>
            Alle Aufnahmedaten (I)
          </button>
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

// ---- Culling --------------------------------------------------------------------------------

const selectCls =
  "h-7 rounded-lg border border-line bg-surface-2 px-2 text-[12px] text-fg outline-none focus:border-accent touch:h-9 touch:text-[14px]";

function Chip({ active, onClick, title, children }: { active: boolean; onClick: () => void; title?: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={cn(
        "flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-semibold whitespace-nowrap transition touch:h-9 touch:text-[14px]",
        active ? "border-accent bg-accent text-accent-fg" : "border-line bg-surface-2 text-muted hover:text-fg",
      )}
    >
      {children}
    </button>
  );
}

/** Filter bar: flags, stars, edited, camera, series and focus. */
function FilterBar() {
  const qc = useQueryClient();
  const f = useApp((s) => s.filters);
  const all = useApp((s) => s.assets);
  const shown = useApp(visibleAssets).length;
  const progress = useSyncExternalStore(onSharpProgress, sharpProgress);
  const [trashOpen, setTrashOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const cameras = useMemo(() => [...new Set(all.map((a) => a.camera).filter((c): c is string => !!c))].sort(), [all]);
  const rejected = useMemo(() => all.filter((a) => a.flag === -1).length, [all]);
  const series = useMemo(() => new Set([...seriesMap(all).values()].map((x) => x.key)).size, [all]);
  const unmeasured = useMemo(() => all.filter((a) => a.sharp === null).length, [all]);
  const layout = useLayout();
  const set = (p: Partial<Filters>) => {
    setState((s) => ({ filters: { ...s.filters, ...p } }));
    pruneSelection();
    // series and focus filters need the focus scores
    if (p.bestOnly || p.blurry) measure(all.map((a) => a.id));
  };
  return (
    <div className={cn("scroll-thin flex shrink-0 items-center gap-2 border-b border-line px-4 py-2 touch:px-3", layout === "phone" ? "overflow-x-auto" : "flex-wrap")}>
      <select className={selectCls} value={f.flag} onChange={(e) => set({ flag: e.target.value as Filters["flag"] })} title="Markierung">
        <option value="all">Alle Markierungen</option>
        <option value="picked">Markiert</option>
        <option value="unflagged">Unmarkiert</option>
        <option value="keep">Ohne Abgelehnte</option>
        <option value="rejected">Abgelehnt</option>
      </select>
      <select className={selectCls} value={f.rating} onChange={(e) => set({ rating: e.target.value })} title="Sterne">
        <option value="all">Alle Sterne</option>
        <option value="0">Ohne Sterne</option>
        {[1, 2, 3, 4, 5].map((n) => (
          <option key={`>=${n}`} value={`>=${n}`}>
            {"★".repeat(n)}
            {n < 5 ? " und mehr" : ""}
          </option>
        ))}
        {[1, 2, 3, 4].map((n) => (
          <option key={`=${n}`} value={`=${n}`}>
            Genau {"★".repeat(n)}
          </option>
        ))}
      </select>
      <select className={selectCls} value={f.edited} onChange={(e) => set({ edited: e.target.value as Filters["edited"] })} title="Bearbeitung">
        <option value="all">Alle (Bearbeitung)</option>
        <option value="yes">Bearbeitet</option>
        <option value="no">Unbearbeitet</option>
      </select>
      {cameras.length > 1 && (
        <select className={selectCls} value={f.camera} onChange={(e) => set({ camera: e.target.value })} title="Kamera">
          <option value="">Alle Kameras</option>
          {cameras.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      )}
      {series > 0 && (
        <Chip active={f.bestOnly} onClick={() => set({ bestOnly: !f.bestOnly })} title="Jede Serie nur mit ihrem schärfsten Foto zeigen">
          <Layers className="size-3.5" />
          Bestes je Serie
        </Chip>
      )}
      <Chip active={f.blurry} onClick={() => set({ blurry: !f.blurry })} title="Nur Fotos zeigen, die unscharf wirken">
        <ScanEye className="size-3.5" />
        Unscharfe
      </Chip>
      {progress.left > 0 ? (
        <span className="flex shrink-0 items-center gap-1.5 text-[12px] whitespace-nowrap text-subtle tabular-nums touch:text-[13px]">
          <Loader2 className="size-3.5 animate-spin" />
          Schärfe {progress.done}/{progress.done + progress.left}
        </span>
      ) : (
        unmeasured > 0 && (
          <Button size="sm" variant="ghost" icon={<ScanEye className="size-3.5" />} onClick={() => measure(all.map((a) => a.id))} title="Alle Fotos auf Schärfe prüfen (für Serien und Unschärfe-Hinweise)">
            Schärfe prüfen
          </Button>
        )
      )}
      {series > 0 && (
        <Button size="sm" variant="ghost" icon={<Layers className="size-3.5" />} onClick={() => setState({ view: "series" })} title="Alle Serien untereinander ansehen, vorsortieren und korrigieren">
          Serien prüfen
        </Button>
      )}
      {filtersActive(f) && (
        <Button size="sm" variant="ghost" onClick={() => (setState({ filters: DEFAULT_FILTERS }), pruneSelection())}>
          Zurücksetzen
        </Button>
      )}
      <span className="flex-1" />
      {filtersActive(f) && <span className="shrink-0 text-[12px] whitespace-nowrap text-subtle tabular-nums">{shown} von {all.length}</span>}
      {rejected > 0 && (
        <Button size="sm" variant="danger" icon={<Trash2 className="size-3.5" />} onClick={() => setTrashOpen(true)}>
          {rejected} Abgelehnte löschen
        </Button>
      )}
      <Modal
        open={trashOpen}
        onClose={() => setTrashOpen(false)}
        title="Abgelehnte löschen"
        footer={
          <>
            <Button variant="ghost" onClick={() => setTrashOpen(false)}>
              Abbrechen
            </Button>
            <Button
              variant="danger"
              loading={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const n = await trashRejected();
                  toast(`${n} Fotos in den Immich-Papierkorb verschoben`, "success");
                  void qc.invalidateQueries({ queryKey: ["months"] });
                  void qc.invalidateQueries({ queryKey: ["albums"] });
                  setTrashOpen(false);
                } catch (e) {
                  toast((e as Error).message, "error");
                } finally {
                  setBusy(false);
                }
              }}
            >
              In den Papierkorb
            </Button>
          </>
        }
      >
        <p className="text-[13px] text-muted touch:text-[15px]">
          {rejected} abgelehnte {rejected === 1 ? "Foto kommt" : "Fotos kommen"} in den Papierkorb von Immich. Dort lassen sie sich wiederherstellen, bis Immich
          den Papierkorb leert.
        </p>
      </Modal>
    </div>
  );
}

/** Stars and flags for the selection (or the current photo), e.g. on the iPad in select mode. */
function RatingSection() {
  const selection = useApp((s) => s.selection);
  const current = useApp((s) => s.current);
  const all = useApp((s) => s.assets);
  const list = useMemo(() => {
    const set = new Set(selection.length ? selection : current ? [current] : []);
    return all.filter((a) => set.has(a.id));
  }, [selection, current, all]);
  if (!list.length) return null;
  const same = <T,>(f: (a: LibAsset) => T) => (list.every((a) => f(a) === f(list[0])) ? f(list[0]) : null);
  const rating = same((a) => a.rating ?? 0) ?? 0;
  const flag = same((a) => a.flag) ?? 0;
  const keys = list.map((a) => a.id);
  return (
    <Section title={list.length > 1 ? `Bewertung · ${list.length} Fotos` : "Bewertung"} id="rating">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Stars value={rating} onChange={(n) => void setRating(keys, n)} />
        <FlagButtons value={flag} onChange={(f) => void setFlag(keys, f)} />
      </div>
      <p className="mt-1.5 text-[11px] text-subtle touch:text-[12.5px]">Sterne werden in Immich gespeichert. Tasten: 0–5, M, X, U · ⌘Z rückgängig</p>
    </Section>
  );
}

/** Culling in the catalog panel: start the loupe or the series overview, auto-advance, undo. */
function CullSection() {
  const auto = useApp((s) => s.autoAdvance);
  const count = useApp(visibleAssets).length;
  const all = useApp((s) => s.assets);
  const series = useMemo(() => new Set([...seriesMap(all).values()].map((x) => x.key)).size, [all]);
  const row = "flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] text-muted hover:bg-surface-2 hover:text-fg touch:py-2.5 touch:text-[16px]";
  return (
    <Section title="Aussortieren" id="cull">
      <button className={row} disabled={!count} onClick={() => openLoupe()}>
        <Maximize className="size-4" />
        <span className="flex-1">Sichten (Vollbild)</span>
        <span className="text-[11px] text-subtle">E</span>
      </button>
      <button className={row} onClick={() => setState({ view: "series" })}>
        <Layers className="size-4" />
        <span className="flex-1">Serien prüfen</span>
        <span className="text-[11px] text-subtle tabular-nums">{series || ""}</span>
      </button>
      <button className={row} onClick={() => void undo()}>
        <Undo2 className="size-4" />
        <span className="flex-1">Rückgängig</span>
        <span className="text-[11px] text-subtle">⌘Z</span>
      </button>
      <div className="px-2 pt-1.5" title="Nach Sternen oder Markieren automatisch zum nächsten Foto">
        <Toggle
          checked={auto}
          onChange={(v) => setState({ autoAdvance: v })}
          label={<span className="text-[13px] text-muted touch:text-[15px]">Auto-Weiter</span>}
        />
      </div>
    </Section>
  );
}
