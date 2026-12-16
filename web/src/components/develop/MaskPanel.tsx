import { Blend, Brush, CircleDashed, Cloud, Copy, Eraser, Eye, EyeOff, Loader2, Minus, Plus, RotateCcw, Sparkles, SquaresIntersect, Trash2, User, Users, X } from "lucide-react";
import { MASK_ADJ, type Full, type Mask, type MaskAdj, type MaskComp } from "../../lib/engine/recipe";
import { openMenu, type MenuEntry } from "../Menu";
import { Button, cn, Slider } from "../ui";
import type { BrushOpts } from "./MaskOverlay";

export type MaskKind = MaskComp["kind"];
export type MaskOp = "new" | MaskComp["op"];

export const KIND_LABEL: Record<MaskKind, string> = {
  subject: "Motiv",
  sky: "Himmel",
  people: "Personen",
  object: "Objekt",
  brush: "Pinsel",
  linear: "Linearer Verlauf",
  radial: "Radialer Verlauf",
};
export const KIND_SHORT: Record<MaskKind, string> = { ...KIND_LABEL, linear: "Linear", radial: "Radial" };
export const KIND_ICON: Record<MaskKind, React.ReactNode> = {
  subject: <User />,
  sky: <Cloud />,
  people: <Users />,
  object: <Sparkles />,
  brush: <Brush />,
  linear: <Blend />,
  radial: <CircleDashed />,
};
const OP_LABEL: Record<MaskComp["op"], string> = { add: "Hinzufügen", sub: "Abziehen", int: "Schnittmenge" };
const OP_ICON: Record<MaskComp["op"], React.ReactNode> = { add: <Plus />, sub: <Minus />, int: <SquaresIntersect /> };

const ADJ: { k: keyof MaskAdj; label: string; min: number; max: number; step?: number; group?: string; def?: number; sharp?: boolean }[] = [
  { k: "exposure", label: "Belichtung", min: -4, max: 4, step: 0.01, group: "Licht" },
  { k: "contrast", label: "Kontrast", min: -100, max: 100 },
  { k: "highlights", label: "Lichter", min: -100, max: 100 },
  { k: "shadows", label: "Tiefen", min: -100, max: 100 },
  { k: "whites", label: "Weiß", min: -100, max: 100 },
  { k: "blacks", label: "Schwarz", min: -100, max: 100 },
  { k: "temp", label: "Temperatur", min: -100, max: 100, group: "Farbe" },
  { k: "tint", label: "Tönung", min: -100, max: 100 },
  { k: "saturation", label: "Sättigung", min: -100, max: 100 },
  { k: "texture", label: "Struktur", min: -100, max: 100, group: "Effekte" },
  { k: "clarity", label: "Klarheit", min: -100, max: 100 },
  { k: "dehaze", label: "Dunst entfernen", min: -100, max: 100 },
  { k: "sharpness", label: "Betrag", min: -100, max: 150, group: "Schärfen" },
  { k: "sharpRadius", label: "Radius", min: 0.5, max: 3, step: 0.1, def: 1, sharp: true },
  { k: "sharpDetail", label: "Details", min: 0, max: 100, def: 25, sharp: true },
  { k: "noise", label: "Rauschen reduzieren", min: 0, max: 100, group: "Rauschen" },
];

export type MaskView = "auto" | "always" | "off";
const VIEW_LABEL: Record<MaskView, string> = { auto: "Auto", always: "Immer", off: "Aus" };

/** reports a held slider until the pointer is let go anywhere (iOS may skip pointerup) */
function holdSliders(on: (held: boolean) => void) {
  on(true);
  const up = () => {
    on(false);
    for (const t of ["pointerup", "pointercancel", "touchend", "touchcancel"]) window.removeEventListener(t, up, true);
  };
  for (const t of ["pointerup", "pointercancel", "touchend", "touchcancel"]) window.addEventListener(t, up, true);
}

const SUB = "mt-2 mb-1 text-[11px] font-semibold tracking-wide text-subtle uppercase touch:text-[12.5px]";

export interface PeoplePick {
  count: number;
  selected: boolean[];
  /** relative size of each person (1 = largest) */
  rel: number[];
  toggle: (i: number) => void;
  setAll: (v: boolean[] | "all" | "none" | "background") => void;
  onMask: () => void;
  onRemove?: () => void;
  onClose: () => void;
  /** adding to the selected mask instead of making a new one */
  into?: string;
}

export function MaskPanel({
  r,
  set,
  commit,
  sel,
  onSelect,
  selComp,
  onSelectComp,
  kinds,
  onAdd,
  busy,
  brush,
  setBrush,
  view,
  setView,
  onSliding,
  onAdjust,
  onPeek,
  people,
  extSwitch,
}: {
  r: Full;
  set: (n: Full) => void;
  commit: (label: string, n?: Full) => void;
  sel: string | null;
  onSelect: (id: string | null) => void;
  selComp: number;
  onSelectComp: (i: number) => void;
  /** which kinds can be made (AI kinds need the server) */
  kinds: MaskKind[];
  onAdd: (kind: MaskKind, op: MaskOp) => void;
  busy: string | null;
  brush: BrushOpts;
  setBrush: (b: BrushOpts) => void;
  view: MaskView;
  setView: (v: MaskView) => void;
  /** a slider is held: the overlay steps aside */
  onSliding: (on: boolean) => void;
  /** an adjustment changed: "auto" hides the overlay */
  onAdjust: () => void;
  /** hovering a mask row previews its overlay */
  onPeek: (id: string | null) => void;
  people: PeoplePick | null;
  /** local / external switch for the AI selections */
  extSwitch?: React.ReactNode;
}) {
  const mask = r.masks.find((m) => m.id === sel) ?? null;
  const comp = mask?.comps[selComp] ?? null;
  const upd = (m: Mask, label?: string) => {
    const next = { ...r, masks: r.masks.map((x) => (x.id === m.id ? m : x)) };
    if (label) commit(label, next);
    else set(next);
  };
  const kindMenu = (e: React.MouseEvent, op: MaskOp) => {
    const b = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openMenu(
      b.left,
      b.bottom + 4,
      kinds.map((k) => ({ label: KIND_LABEL[k], icon: KIND_ICON[k], onClick: () => onAdd(k, op) })),
    );
  };
  const maskMenu = (m: Mask): MenuEntry[] => [
    { heading: m.name },
    { label: m.hidden ? "Einblenden" : "Ausblenden", icon: m.hidden ? <Eye /> : <EyeOff />, onClick: () => upd({ ...m, hidden: !m.hidden }, m.hidden ? "Maske eingeblendet" : "Maske ausgeblendet") },
    {
      label: "Duplizieren",
      icon: <Copy />,
      onClick: () => {
        const c = { ...structuredClone(m), id: crypto.randomUUID().slice(0, 8), name: `${m.name} Kopie` };
        commit("Maske dupliziert", { ...r, masks: [...r.masks, c] });
        onSelect(c.id);
      },
    },
    { label: "Einstellungen zurücksetzen", icon: <RotateCcw />, onClick: () => upd({ ...m, adj: { ...MASK_ADJ }, amount: 100 }, "Maske zurückgesetzt") },
    "-",
    {
      label: "Maske löschen",
      icon: <Trash2 />,
      danger: true,
      onClick: () => {
        commit("Maske gelöscht", { ...r, masks: r.masks.filter((x) => x.id !== m.id) });
        if (sel === m.id) onSelect(null);
      },
    },
  ];

  return (
    <div className="space-y-3 px-3 py-3 text-[12px] touch:px-4 touch:text-[14px]">
      {extSwitch}
      {busy && (
        <div className="flex items-center gap-2 rounded-lg bg-surface-2 px-3 py-2 text-muted">
          <Loader2 className="size-4 animate-spin" />
          {busy}
        </div>
      )}

      {people && (
        <div className="space-y-2 rounded-xl border border-line bg-surface-2/60 p-2.5">
          <div className="flex items-center gap-2 font-semibold">
            <Users className="size-4 text-muted" />
            <span className="flex-1">{people.count === 1 ? "1 Person gefunden" : `${people.count} Personen gefunden`}</span>
            <button className="rounded-md p-1 text-subtle hover:bg-surface-3 hover:text-fg" title="Schließen" onClick={people.onClose}>
              <X className="size-4" />
            </button>
          </div>
          <div className="flex flex-wrap gap-1">
            <Button size="xs" onClick={() => people.setAll("background")}>
              Nur Hintergrund
            </Button>
            <Button size="xs" onClick={() => people.setAll("all")}>
              Alle
            </Button>
            <Button size="xs" onClick={() => people.setAll("none")}>
              Keine
            </Button>
          </div>
          <div className="flex flex-wrap gap-1">
            {people.selected.map((on, i) => (
              <button
                key={i}
                onClick={() => people.toggle(i)}
                className={cn("rounded-md px-2 py-1 font-semibold tabular-nums touch:px-3 touch:py-1.5", on ? "bg-fg text-bg" : "bg-surface-3 text-subtle")}
                title={people.rel[i] >= 0.5 ? "groß im Bild" : "klein / Hintergrund"}
              >
                {i + 1}
              </button>
            ))}
          </div>
          <p className="text-subtle">Personen im Foto antippen, um sie an- oder abzuwählen.</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="primary" disabled={!people.selected.some(Boolean) || !!busy} onClick={people.onMask}>
              {people.into ? "Zur Maske" : "Als Maske"}
            </Button>
            {people.onRemove && (
              <Button size="sm" icon={<Sparkles className="size-3.5" />} disabled={!people.selected.some(Boolean) || !!busy} onClick={people.onRemove}>
                Mit KI entfernen
              </Button>
            )}
          </div>
        </div>
      )}

      <div>
        <div className={SUB}>Neue Maske</div>
        <div className="grid grid-cols-3 gap-1.5">
          {kinds.map((k) => (
            <button
              key={k}
              disabled={!!busy}
              onClick={() => onAdd(k, "new")}
              className="flex flex-col items-center gap-1 rounded-lg bg-surface-2 px-1 py-2 text-[11px] font-medium text-muted hover:bg-surface-3 hover:text-fg disabled:opacity-50 touch:py-3 touch:text-[12.5px] [&_svg]:size-4 touch:[&_svg]:size-5"
            >
              {KIND_ICON[k]}
              <span className="leading-tight">{KIND_SHORT[k]}</span>
            </button>
          ))}
        </div>
      </div>

      {r.masks.length > 0 && (
        <div>
          <div className={SUB}>Masken</div>
          <div className="space-y-1">
            {r.masks.map((m) => (
              <div
                key={m.id}
                onPointerEnter={(e) => e.pointerType === "mouse" && onPeek(m.id)}
                onPointerLeave={() => onPeek(null)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  openMenu(e.clientX, e.clientY, maskMenu(m));
                }}
                className={cn(
                  "flex items-center gap-2 rounded-lg px-2 py-1.5 touch:py-2.5",
                  m.id === sel ? "bg-accent-soft text-fg" : "text-muted hover:bg-surface-2",
                  m.hidden && "opacity-50",
                )}
              >
                <button className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => onSelect(m.id === sel ? null : m.id)}>
                  <span className="text-subtle [&_svg]:size-4">{KIND_ICON[m.comps[0]?.kind ?? "brush"]}</span>
                  <span className="truncate font-semibold">{m.name}</span>
                </button>
                <button
                  className="rounded p-1 text-subtle hover:text-fg"
                  title={m.hidden ? "Einblenden" : "Ausblenden"}
                  onClick={() => upd({ ...m, hidden: !m.hidden }, m.hidden ? "Maske eingeblendet" : "Maske ausgeblendet")}
                >
                  {m.hidden ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
                <button
                  className="rounded p-1 text-subtle hover:text-fg"
                  title="Mehr"
                  onClick={(e) => {
                    const b = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    openMenu(b.left, b.bottom + 4, maskMenu(m));
                  }}
                >
                  ⋯
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {mask && (
        <>
          <div>
            <div className={cn(SUB, "flex items-center")}>
              <span className="flex-1">Teile von „{mask.name}“</span>
            </div>
            <div className="space-y-1">
              {mask.comps.map((c, i) => (
                <div
                  key={i}
                  className={cn("flex items-center gap-1.5 rounded-lg px-2 py-1 touch:py-2", i === selComp ? "bg-surface-3 text-fg" : "text-muted hover:bg-surface-2")}
                >
                  <button className="flex min-w-0 flex-1 items-center gap-2 text-left [&_svg]:size-3.5" onClick={() => onSelectComp(i)}>
                    {i > 0 && <span className="text-subtle">{OP_ICON[c.op]}</span>}
                    {KIND_ICON[c.kind]}
                    <span className="truncate">
                      {KIND_LABEL[c.kind]}
                      {c.label ? ` ${c.label}` : ""}
                    </span>
                  </button>
                  <button
                    title="Umkehren"
                    className={cn("rounded px-1.5 py-0.5 text-[11px] font-semibold", c.invert ? "bg-fg text-bg" : "text-subtle hover:text-fg")}
                    onClick={() => upd({ ...mask, comps: mask.comps.map((x, k) => (k === i ? { ...x, invert: !x.invert } : x)) }, "Teil umgekehrt")}
                  >
                    Umk.
                  </button>
                  <button
                    title="Teil löschen"
                    className="rounded p-1 text-subtle hover:text-fg"
                    onClick={() => {
                      const comps = mask.comps.filter((_, k) => k !== i);
                      if (!comps.length) {
                        commit("Maske gelöscht", { ...r, masks: r.masks.filter((x) => x.id !== mask.id) });
                        onSelect(null);
                        return;
                      }
                      // the new first part always adds
                      upd({ ...mask, comps: comps.map((x, k) => (k === 0 ? { ...x, op: "add" } : x)) }, "Teil gelöscht");
                      onSelectComp(Math.max(0, Math.min(selComp, comps.length - 1)));
                    }}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              ))}
            </div>
            <div className="mt-1.5 grid grid-cols-3 gap-1">
              {(["add", "sub", "int"] as const).map((op) => (
                <button
                  key={op}
                  disabled={!!busy}
                  onClick={(e) => kindMenu(e, op)}
                  title={`${OP_LABEL[op]}: Teil zur Maske nehmen`}
                  className="flex items-center justify-center gap-1 rounded-lg bg-surface-2 px-1 py-1.5 text-[11px] font-semibold text-muted hover:bg-surface-3 hover:text-fg disabled:opacity-50 touch:py-2.5 touch:text-[12.5px] [&_svg]:size-3.5"
                >
                  {OP_ICON[op]}
                  {op === "int" ? "Schnitt" : OP_LABEL[op]}
                </button>
              ))}
            </div>
          </div>

          {comp?.kind === "brush" && (
            <div>
              <div className={SUB}>Pinsel</div>
              <div className="mb-2 flex gap-1 rounded-lg bg-surface-2 p-0.5">
                {([false, true] as const).map((v) => (
                  <button
                    key={String(v)}
                    onClick={() => setBrush({ ...brush, erase: v })}
                    className={cn("flex flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 py-1 font-semibold touch:py-2", brush.erase === v ? "bg-surface-3 text-fg" : "text-subtle")}
                  >
                    {v ? <Eraser className="size-3.5" /> : <Brush className="size-3.5" />}
                    {v ? "Radieren" : "Malen"}
                  </button>
                ))}
              </div>
              <Slider label="Größe" value={Math.round(brush.r * 1000)} min={3} max={250} def={40} onChange={(v) => setBrush({ ...brush, r: v / 1000 })} />
              <Slider label="Weiche Kante" value={Math.round(brush.feather * 100)} min={0} max={100} def={60} onChange={(v) => setBrush({ ...brush, feather: v / 100 })} />
              <Slider label="Fluss" value={Math.round(brush.flow * 100)} min={5} max={100} def={100} onChange={(v) => setBrush({ ...brush, flow: v / 100 })} />
            </div>
          )}
          {comp?.kind === "radial" && (
            <div>
              <div className={SUB}>Radialer Verlauf</div>
              <Slider
                label="Weiche Kante"
                value={Math.round((comp.feather ?? 0.5) * 100)}
                min={0}
                max={100}
                def={50}
                onChange={(v) => upd({ ...mask, comps: mask.comps.map((x, k) => (k === selComp ? { ...x, feather: v / 100 } : x)) })}
                onCommit={(v) => upd({ ...mask, comps: mask.comps.map((x, k) => (k === selComp ? { ...x, feather: v / 100 } : x)) }, "Weiche Kante")}
              />
            </div>
          )}
          {(comp?.kind === "linear" || comp?.kind === "radial") && (
            <p className="text-subtle">
              {comp.kind === "linear"
                ? "Auf dem Foto ziehen zeichnet den Verlauf neu, die Punkte verschieben ihn."
                : "Auf dem Foto ziehen zeichnet den Kreis neu; Mitte verschiebt, äußerer Punkt ändert Größe und Drehung."}
            </p>
          )}

          <div className="flex items-center justify-between gap-2">
            <span className="text-muted">Überlagerung</span>
            <div className="flex gap-1 rounded-lg bg-surface-2 p-0.5">
              {(Object.keys(VIEW_LABEL) as MaskView[]).map((v) => (
                <button
                  key={v}
                  onClick={() => setView(v)}
                  className={cn("rounded-md px-2.5 py-1 font-semibold touch:py-1.5", view === v ? "bg-surface-3 text-fg" : "text-subtle")}
                >
                  {VIEW_LABEL[v]}
                </button>
              ))}
            </div>
          </div>
          {view === "auto" && <p className="-mt-1 text-subtle">Rot beim Auswählen und Zeichnen, weg sobald ein Regler bewegt wird.</p>}

          <div onPointerDown={() => holdSliders(onSliding)}>
            <Slider
              label="Stärke"
              value={mask.amount}
              min={0}
              max={100}
              def={100}
              onChange={(v) => {
                onAdjust();
                upd({ ...mask, amount: v });
              }}
              onCommit={(v) => upd({ ...mask, amount: v }, `Stärke ${v}`)}
            />
            {ADJ.map((a) => (
              <div key={a.k}>
                {a.group && <div className={SUB}>{a.group}</div>}
                <Slider
                  label={a.label}
                  value={mask.adj[a.k]}
                  min={a.min}
                  max={a.max}
                  step={a.step ?? 1}
                  def={a.def ?? 0}
                  disabled={a.sharp && mask.adj.sharpness <= 0}
                  onChange={(v) => {
                    onAdjust();
                    upd({ ...mask, adj: { ...mask.adj, [a.k]: v } });
                  }}
                  onCommit={(v) => upd({ ...mask, adj: { ...mask.adj, [a.k]: v } }, `${mask.name}: ${a.k.startsWith("sharp") ? "Schärfen " : ""}${a.label} ${v > 0 && !a.sharp ? "+" : ""}${v}`)}
                />
              </div>
            ))}
          </div>
        </>
      )}
      {!r.masks.length && !people && (
        <p className="text-subtle">
          Masken wirken nur auf einen Teil des Fotos. Mit „Hinzufügen“, „Abziehen“ und „Schnittmenge“ lassen sie sich kombinieren, z. B. Himmel minus
          Motiv.
        </p>
      )}
    </div>
  );
}
