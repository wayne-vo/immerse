import { useState } from "react";
import { DEF, HSL_BANDS, type Full } from "../../lib/engine/recipe";
import { cn, Section, Slider } from "../ui";
import { CurveEditor } from "./CurveEditor";

export interface EditApi {
  /** Content only, without the collapsible header (touch tool panels). */
  bare?: boolean;
  r: Full;
  /** Live change (render only). */
  set: (next: Full) => void;
  /** Finish a change: history entry + save. */
  commit: (label: string, next?: Full) => void;
}

type BasicKey = keyof Full["basic"];

const SUB = "mb-1 text-[11px] font-semibold tracking-wide text-subtle uppercase touch:mt-1 touch:text-[12.5px]";

const BASIC: { k: BasicKey; label: string; min: number; max: number; step?: number }[] = [
  { k: "exposure", label: "Belichtung", min: -5, max: 5, step: 0.01 },
  { k: "contrast", label: "Kontrast", min: -100, max: 100 },
  { k: "highlights", label: "Lichter", min: -100, max: 100 },
  { k: "shadows", label: "Tiefen", min: -100, max: 100 },
  { k: "whites", label: "Weiß", min: -100, max: 100 },
  { k: "blacks", label: "Schwarz", min: -100, max: 100 },
];
const PRESENCE: { k: BasicKey; label: string }[] = [
  { k: "texture", label: "Struktur" },
  { k: "clarity", label: "Klarheit" },
  { k: "dehaze", label: "Dunst entfernen" },
  { k: "vibrance", label: "Dynamik" },
  { k: "saturation", label: "Sättigung" },
];

export function BasicPanel({ r, set, commit, onAuto }: EditApi & { onAuto?: () => void }) {
  const b = (k: BasicKey, label: string, min: number, max: number, step = 1) => (
    <Slider
      key={k}
      label={label}
      value={r.basic[k]}
      min={min}
      max={max}
      step={step}
      def={DEF.basic[k]}
      onChange={(v) => set({ ...r, basic: { ...r.basic, [k]: v } })}
      onCommit={(v) => commit(`${label} ${v > 0 ? "+" : ""}${v}`, { ...r, basic: { ...r.basic, [k]: v } })}
    />
  );
  return (
    <Section
      title="Grundeinstellungen"
      id="basic"
      right={
        onAuto && (
          <button onClick={onAuto} className="rounded-md px-2 py-0.5 text-[11px] font-semibold text-accent hover:bg-accent-soft">
            Automatisch
          </button>
        )
      }
    >
      <div className={SUB}>Weißabgleich</div>
      <Slider
        label="Temperatur"
        value={r.wb.temp}
        min={-100}
        max={100}
        track="linear-gradient(90deg,#4d7bff,#d9d9d9,#ffb547)"
        onChange={(v) => set({ ...r, wb: { ...r.wb, temp: v } })}
        onCommit={(v) => commit(`Temperatur ${v}`, { ...r, wb: { ...r.wb, temp: v } })}
      />
      <Slider
        label="Tönung"
        value={r.wb.tint}
        min={-100}
        max={100}
        track="linear-gradient(90deg,#3fcf5a,#d9d9d9,#e14de0)"
        onChange={(v) => set({ ...r, wb: { ...r.wb, tint: v } })}
        onCommit={(v) => commit(`Tönung ${v}`, { ...r, wb: { ...r.wb, tint: v } })}
      />
      <div className={cn(SUB, "mt-3")}>Ton</div>
      {BASIC.map((x) => b(x.k, x.label, x.min, x.max, x.step))}
      <div className={cn(SUB, "mt-3")}>Präsenz</div>
      {PRESENCE.map((x) => b(x.k, x.label, -100, 100))}
    </Section>
  );
}

export function CurvePanel({ r, set, commit, bare }: EditApi) {
  return (
    <Section title="Gradationskurve" id="curve" defaultOpen={false} bare={bare}>
      <CurveEditor curve={r.curve} onChange={(c) => set({ ...r, curve: c })} onCommit={(c) => commit("Gradationskurve", { ...r, curve: c })} />
    </Section>
  );
}

export function HslPanel({ r, set, commit, bare }: EditApi) {
  const [tab, setTab] = useState<"hue" | "sat" | "lum">("hue");
  const labels = { hue: "Farbton", sat: "Sättigung", lum: "Luminanz" } as const;
  return (
    <Section title="HSL / Farbe" id="hsl" defaultOpen={false} bare={bare}>
      <div className="mb-2 flex gap-1 rounded-lg bg-surface-2 p-0.5">
        {(["hue", "sat", "lum"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={cn("flex-1 rounded-md py-1 text-[11.5px] font-semibold", tab === t ? "bg-surface-3 text-fg" : "text-subtle")}
          >
            {labels[t]}
          </button>
        ))}
      </div>
      {HSL_BANDS.map((band, i) => {
        const val = r.hsl[tab][i];
        const next = (v: number) => {
          const arr = [...r.hsl[tab]];
          arr[i] = v;
          return { ...r, hsl: { ...r.hsl, [tab]: arr } };
        };
        const track =
          tab === "hue"
            ? `linear-gradient(90deg, hsl(${band.hue - 30} 85% 55%), hsl(${band.hue} 85% 55%), hsl(${band.hue + 30} 85% 55%))`
            : tab === "sat"
              ? `linear-gradient(90deg, hsl(${band.hue} 5% 55%), hsl(${band.hue} 90% 55%))`
              : `linear-gradient(90deg, hsl(${band.hue} 70% 18%), hsl(${band.hue} 70% 75%))`;
        return (
          <Slider
            key={band.id}
            label={band.label}
            value={val}
            min={-100}
            max={100}
            track={track}
            onChange={(v) => set(next(v))}
            onCommit={(v) => commit(`${labels[tab]} ${band.label} ${v}`, next(v))}
          />
        );
      })}
    </Section>
  );
}

export function DetailPanel({ r, set, commit, bare }: EditApi) {
  const d = (k: keyof Full["detail"], label: string, min: number, max: number, step = 1, what = "Schärfen") => (
    <Slider
      label={label}
      value={r.detail[k] ?? 0}
      min={min}
      max={max}
      step={step}
      def={DEF.detail[k]}
      onChange={(v) => set({ ...r, detail: { ...r.detail, [k]: v } })}
      onCommit={(v) => commit(`${what} ${label} ${v}`, { ...r, detail: { ...r.detail, [k]: v } })}
    />
  );
  return (
    <Section title="Details" id="detail" defaultOpen={false} bare={bare}>
      <div className={SUB}>Schärfen</div>
      {d("sharpen", "Betrag", 0, 150)}
      {d("radius", "Radius", 0.5, 3, 0.1)}
      {d("detail", "Details", 0, 100)}
      <div className={SUB}>Rauschreduzierung</div>
      {d("noise", "Luminanz", 0, 100, 1, "Rauschen")}
      {d("colorNoise", "Farbe", 0, 100, 1, "Rauschen")}
      <p className="mt-1 text-[11px] text-subtle">Schärfen und Entrauschen wirken in voller Größe am stärksten – zum Beurteilen auf 1:1 zoomen.</p>
    </Section>
  );
}

export function EffectsPanel({ r, set, commit, bare }: EditApi) {
  const e = (k: keyof Full["effects"], label: string, min: number, max: number) => (
    <Slider
      label={label}
      value={r.effects[k]}
      min={min}
      max={max}
      def={DEF.effects[k]}
      onChange={(v) => set({ ...r, effects: { ...r.effects, [k]: v } })}
      onCommit={(v) => commit(`${label} ${v}`, { ...r, effects: { ...r.effects, [k]: v } })}
    />
  );
  return (
    <Section title="Effekte" id="effects" defaultOpen={false} bare={bare}>
      <div className={SUB}>Vignettierung nach Freistellen</div>
      {e("vignette", "Betrag", -100, 100)}
      {e("midpoint", "Mittelpunkt", 0, 100)}
      <div className={cn(SUB, "mt-3")}>Körnung</div>
      {e("grain", "Stärke", 0, 100)}
    </Section>
  );
}

// ---- Lightroom-mobile grouping (touch layouts): Licht · Farbe · Effekte · Details ----------------

function useBasicSlider({ r, set, commit }: EditApi) {
  return (k: BasicKey, label: string, min: number, max: number, step = 1) => (
    <Slider
      key={k}
      label={label}
      value={r.basic[k]}
      min={min}
      max={max}
      step={step}
      def={DEF.basic[k]}
      onChange={(v) => set({ ...r, basic: { ...r.basic, [k]: v } })}
      onCommit={(v) => commit(`${label} ${v > 0 ? "+" : ""}${v}`, { ...r, basic: { ...r.basic, [k]: v } })}
    />
  );
}

export function LightBody(p: EditApi) {
  const b = useBasicSlider(p);
  return (
    <div className="px-3 pb-3 touch:px-4 touch:pb-4">
      {BASIC.map((x) => b(x.k, x.label, x.min, x.max, x.step))}
      <div className={cn(SUB, "mt-4")}>Gradationskurve</div>
      <CurveEditor curve={p.r.curve} onChange={(c) => p.set({ ...p.r, curve: c })} onCommit={(c) => p.commit("Gradationskurve", { ...p.r, curve: c })} />
    </div>
  );
}

export function ColorBody(p: EditApi) {
  const { r, set, commit } = p;
  const b = useBasicSlider(p);
  return (
    <>
      <div className="px-3 touch:px-4">
        <div className={SUB}>Weißabgleich</div>
        <Slider
          label="Temperatur"
          value={r.wb.temp}
          min={-100}
          max={100}
          track="linear-gradient(90deg,#4d7bff,#d9d9d9,#ffb547)"
          onChange={(v) => set({ ...r, wb: { ...r.wb, temp: v } })}
          onCommit={(v) => commit(`Temperatur ${v}`, { ...r, wb: { ...r.wb, temp: v } })}
        />
        <Slider
          label="Tönung"
          value={r.wb.tint}
          min={-100}
          max={100}
          track="linear-gradient(90deg,#3fcf5a,#d9d9d9,#e14de0)"
          onChange={(v) => set({ ...r, wb: { ...r.wb, tint: v } })}
          onCommit={(v) => commit(`Tönung ${v}`, { ...r, wb: { ...r.wb, tint: v } })}
        />
        <div className={cn(SUB, "mt-3")}>Präsenz</div>
        {b("vibrance", "Dynamik", -100, 100)}
        {b("saturation", "Sättigung", -100, 100)}
        <div className={cn(SUB, "mt-3")}>Farbmischung</div>
      </div>
      <HslPanel {...p} bare />
    </>
  );
}

export function EffectsBody(p: EditApi) {
  const b = useBasicSlider(p);
  return (
    <>
      <div className="px-3 touch:px-4">
        {b("texture", "Struktur", -100, 100)}
        {b("clarity", "Klarheit", -100, 100)}
        {b("dehaze", "Dunst entfernen", -100, 100)}
        <div className="h-3" />
      </div>
      <EffectsPanel {...p} bare />
    </>
  );
}
