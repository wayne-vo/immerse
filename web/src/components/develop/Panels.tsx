import { useState } from "react";
import type { LensInfo } from "../../lib/api";
import { DEF, HSL_BANDS, type Full } from "../../lib/engine/recipe";
import { RotateCcw, Wand2 } from "lucide-react";
import { cn, Section, Slider, Toggle } from "../ui";
import type { MenuEntry } from "../Menu";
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

/** Context menu of a panel section: reset its groups (like Lightroom's double click on the panel name). */
function resetMenu({ r, commit }: EditApi, title: string, groups: (keyof Full)[]) {
  return (): MenuEntry[] => {
    const changed = groups.some((g) => JSON.stringify(r[g]) !== JSON.stringify(DEF[g]));
    const next = { ...r };
    for (const g of groups) (next as Record<string, unknown>)[g] = DEF[g];
    return [{ label: `${title} zurücksetzen`, icon: <RotateCcw />, disabled: !changed, onClick: () => commit(`${title} zurückgesetzt`, next) }];
  };
}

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
  const menu = resetMenu({ r, set, commit }, "Grundeinstellungen", ["wb", "basic"]);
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
      menu={() => [onAuto && { label: "Automatisch", icon: <Wand2 />, onClick: onAuto }, ...menu()]}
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
    <Section title="Gradationskurve" id="curve" defaultOpen={false} bare={bare} menu={resetMenu({ r, set, commit }, "Gradationskurve", ["curve"])}>
      <CurveEditor curve={r.curve} onChange={(c) => set({ ...r, curve: c })} onCommit={(c) => commit("Gradationskurve", { ...r, curve: c })} />
    </Section>
  );
}

export function HslPanel({ r, set, commit, bare }: EditApi) {
  const [tab, setTab] = useState<"hue" | "sat" | "lum">("hue");
  const labels = { hue: "Farbton", sat: "Sättigung", lum: "Luminanz" } as const;
  return (
    <Section title="HSL / Farbe" id="hsl" defaultOpen={false} bare={bare} menu={resetMenu({ r, set, commit }, "HSL", ["hsl"])}>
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
    <Section title="Details" id="detail" defaultOpen={false} bare={bare} menu={resetMenu({ r, set, commit }, "Details", ["detail"])}>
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

/** Lens corrections: Lensfun profile from the EXIF data (or picked by hand) plus manual sliders. */
export function LensPanel({ r, set, commit, bare, info, jpeg }: EditApi & { info?: LensInfo; jpeg?: boolean }) {
  const l = r.lens;
  const put = (p: Partial<Full["lens"]>) => ({ ...r, lens: { ...l, ...p } });
  const s = (k: "dist" | "vig" | "mDist" | "mVig" | "caR" | "caB", label: string, min: number, max: number, track?: string) => (
    <Slider
      label={label}
      value={l[k]}
      min={min}
      max={max}
      def={DEF.lens[k]}
      track={track}
      onChange={(v) => set(put({ [k]: v }))}
      onCommit={(v) => commit(`Objektiv ${label} ${v}`, put({ [k]: v }))}
    />
  );
  const p = info?.profile;
  return (
    <Section title="Objektivkorrektur" id="lens" defaultOpen={false} bare={bare} menu={resetMenu({ r, set, commit }, "Objektivkorrektur", ["lens"])}>
      <div className={SUB}>Profil</div>
      <div className="py-1">
        <Toggle checked={l.profile} onChange={(v) => commit(v ? "Objektivprofil an" : "Objektivprofil aus", put({ profile: v }))} label="Profilkorrektur aktivieren" />
      </div>
      {l.profile && (
        <>
          <p className="mt-1 text-[11.5px] text-subtle touch:text-[13px]">
            {!info
              ? "Suche Profil …"
              : p
                ? `Profil: ${p.name}`
                : info.exif.lens
                  ? `Kein Profil für „${info.exif.lens}“ – Objektiv unten wählen oder manuell korrigieren.`
                  : "Das Foto nennt kein Objektiv – unten wählen oder manuell korrigieren."}
          </p>
          {info && info.choices.length > 0 && (
            <select
              className="mt-1.5 h-8 w-full rounded-lg border border-line bg-surface-2 px-2 text-[12px] touch:h-10 touch:text-[15px]"
              value={l.name ?? ""}
              onChange={(e) => commit("Objektiv gewählt", put({ name: e.target.value || undefined }))}
            >
              <option value="">Automatisch (aus den Fotodaten)</option>
              {info.choices.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          )}
          {p && (
            <div className="mt-2">
              {p.dist && s("dist", "Verzeichnung", 0, 200)}
              {p.vig && s("vig", "Vignettierung", 0, 200)}
              {p.tcaR && (
                <div className="py-1.5">
                  <Toggle checked={l.ca} onChange={(v) => commit(v ? "Farbsäume entfernen an" : "Farbsäume entfernen aus", put({ ca: v }))} label="Farbsäume entfernen" />
                </div>
              )}
            </div>
          )}
          {jpeg && <p className="mt-1 text-[11px] text-subtle touch:text-[12.5px]">JPEG/HEIC: die Kamera hat meist schon korrigiert – Profil nur bei Bedarf.</p>}
        </>
      )}
      <div className={cn(SUB, "mt-3")}>Manuell</div>
      {s("mDist", "Verzeichnung", -100, 100)}
      {s("mVig", "Vignettierung", -100, 100)}
      {s("caR", "Farbsaum Rot/Cyan", -100, 100, "linear-gradient(90deg,#3fe0e0,#d9d9d9,#ff4d4d)")}
      {s("caB", "Farbsaum Blau/Gelb", -100, 100, "linear-gradient(90deg,#ffe14d,#d9d9d9,#4d7bff)")}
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
    <Section title="Effekte" id="effects" defaultOpen={false} bare={bare} menu={resetMenu({ r, set, commit }, "Effekte", ["effects"])}>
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
