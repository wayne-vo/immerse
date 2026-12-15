import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Calendar, ChevronRight, Folder, Heart, Images, Loader2, SlidersHorizontal, Star } from "lucide-react";
import { api, type Album, type AssetInfo, type Scope } from "../lib/api";
import { scopeTitle } from "../lib/assets";
import { pasteSettings } from "../lib/actions";
import { getState, selectClick, setState, targets, useApp, visibleAssets } from "../lib/store";
import { BulkSection, PresetList, applyPreset, currentRecipeFromServer } from "../components/QuickPanel";
import { Thumb } from "../components/Thumb";
import { cn, Section, Toggle } from "../components/ui";

export function Library() {
  return (
    <div className="flex h-full">
      <aside className="scroll-thin w-60 shrink-0 overflow-y-auto border-r border-line bg-surface/40">
        <Catalog />
      </aside>
      <Grid />
      <aside className="scroll-thin w-72 shrink-0 overflow-y-auto border-l border-line bg-surface/40">
        <InfoSection />
        <PresetList onApply={(p) => void applyPreset(p, targets())} />
        <BulkSection getCurrentRecipe={currentRecipeFromServer} />
      </aside>
    </div>
  );
}

function sameScope(a: Scope, b: Scope) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function ScopeItem({ scope, icon, label, count }: { scope: Scope; icon?: React.ReactNode; label: string; count?: number }) {
  const cur = useApp((s) => s.scope);
  const active = sameScope(cur, scope);
  return (
    <button
      onClick={() => setState({ scope, selection: [] })}
      className={cn(
        "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] transition",
        active ? "bg-accent-soft text-fg" : "text-muted hover:bg-surface-2 hover:text-fg",
      )}
    >
      {icon}
      <span className="flex-1 truncate">{label}</span>
      {count !== undefined && <span className="text-[11px] text-subtle tabular-nums">{count}</span>}
    </button>
  );
}

function Catalog() {
  const months = useQuery({ queryKey: ["months"], queryFn: () => api<{ month: string; count: number }[]>("/api/months") });
  const albums = useQuery({ queryKey: ["albums"], queryFn: () => api<Album[]>("/api/albums") });
  const years = useMemo(() => {
    const m = new Map<string, { month: string; count: number }[]>();
    for (const x of months.data ?? []) {
      const y = x.month.slice(0, 4);
      if (!m.has(y)) m.set(y, []);
      m.get(y)!.push(x);
    }
    return [...m.entries()];
  }, [months.data]);
  const [openYear, setOpenYear] = useState<string | null>(() => getState().scope.kind === "month" ? (getState().scope as { month: string }).month.slice(0, 4) : null);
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
              className="flex w-full items-center gap-1.5 rounded-lg px-1 py-1.5 text-left text-[12.5px] font-semibold text-muted hover:text-fg"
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
      <Section title="Alben" id="albums">
        {albums.isLoading && <Loader2 className="size-4 animate-spin text-subtle" />}
        {albums.data?.map((a) => (
          <ScopeItem key={a.id} scope={{ kind: "album", id: a.id, name: a.name }} icon={<Folder className="size-3.5" />} label={a.name} count={a.count} />
        ))}
        {albums.data && !albums.data.length && <p className="text-[12px] text-subtle">Keine Alben</p>}
      </Section>
    </>
  );
}

function Grid() {
  const scope = useApp((s) => s.scope);
  const all = useApp((s) => s.assets);
  const rawOnly = useApp((s) => s.rawOnly);
  const list = useMemo(() => (rawOnly ? all.filter((a) => a.raw) : all), [all, rawOnly]);
  const selection = useApp((s) => s.selection);
  const current = useApp((s) => s.current);
  const sel = useMemo(() => new Set(selection), [selection]);
  const [size, setSize] = useState(() => Number(localStorage.getItem("immerse.gridSize") ?? 168));
  const ref = useRef<HTMLDivElement>(null);
  const [vp, setVp] = useState({ w: 800, h: 600, top: 0 });
  const loading = useQuery({ queryKey: ["assets", scope], enabled: false }).isFetching && !all.length;

  useEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => setVp((v) => ({ ...v, w: el.clientWidth, h: el.clientHeight })));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => localStorage.setItem("immerse.gridSize", String(size)), [size]);

  const gap = 8;
  const pad = 16;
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
      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-line px-4">
        <h1 className="truncate font-display text-[14px] font-semibold whitespace-nowrap">{scopeTitle(scope)}</h1>
        <span className="text-[12px] whitespace-nowrap text-subtle tabular-nums">
          {list.length} Fotos{selection.length > 1 ? ` · ${selection.length} ausgewählt` : ""}
        </span>
        {loading && <Loader2 className="size-4 animate-spin text-subtle" />}
        <div className="flex-1" />
        <Toggle checked={rawOnly} onChange={(v) => setState({ rawOnly: v })} label={<span className="text-[12px] whitespace-nowrap text-muted">Nur RAW</span>} />
        <input type="range" className="lr w-28" min={100} max={320} value={size} onChange={(e) => setSize(Number(e.target.value))} title="Miniaturgröße" />
      </div>
      <div ref={ref} className="scroll-thin relative min-h-0 flex-1 overflow-y-auto" onScroll={(e) => setVp((v) => ({ ...v, top: (e.target as HTMLDivElement).scrollTop }))}>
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
                    selected={sel.has(a.id)}
                    current={a.id === current}
                    onClick={(e) => selectClick(a.id, e)}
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
  if (!current || !info) return <Section title="Info" id="info">{<p className="text-[12px] text-subtle">Kein Foto ausgewählt</p>}</Section>;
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
