/**
 * A recipe describes every edit of one photo. The pixels of the original are never changed:
 * preview and export render the recipe on top of the source. Saved per photo in the server DB.
 *
 * Groups (wb, basic, …) are the unit for copy/paste, sync and presets, like the
 * "copy settings" dialog.
 */

export type CurvePoint = [number, number];

export interface Spot {
  /** Centre, normalised to the (oriented) source image, 0…1. */
  x: number;
  y: number;
  /** Radius relative to the long edge of the source image. */
  r: number;
  /** Where the patch is taken from (normalised like x/y). */
  sx: number;
  sy: number;
  /** remove: content-aware fill from the surroundings (source only adds texture), heal, clone,
   *  ai: pixels from a stored patch (IOPaint result), see lib/ai.ts */
  mode: "remove" | "heal" | "clone" | "ai";
  /** 0…1, soft edge share of the radius. */
  feather: number;
  opacity: number;
  /** ai: id of the patch PNG and the area it covers (normalised x0, y0, x1, y1) */
  patch?: string;
  rect?: [number, number, number, number];
}

export interface Geo {
  /** Quarter turns clockwise. */
  rot: number;
  flip: boolean;
  /** Straighten, degrees (positive = clockwise). */
  angle: number;
  /** Crop in normalised coordinates of the rotated frame. null = whole frame (or auto-fit when straightened). */
  crop: { x: number; y: number; w: number; h: number } | null;
  /** Aspect ratio the crop is locked to (w/h), 0 = free. Only for the crop tool. */
  aspect?: number;
}

/** Lens corrections (see engine/lens.ts). Amounts of the profile in %, manual sliders −100…100. */
export interface LensCorr {
  /** use the Lensfun profile of the lens */
  profile: boolean;
  /** Lensfun lens chosen by hand (otherwise from the EXIF data) */
  name?: string;
  dist: number;
  vig: number;
  /** remove colour fringes with the profile */
  ca: boolean;
  mDist: number;
  mVig: number;
  /** manual fringe correction red/cyan and blue/yellow */
  caR: number;
  caB: number;
}

/** One part of a mask. Positions are normalised to the (oriented) source image like spots, so crop and
 *  rotation do not move a mask; sizes are relative to the long edge. */
export interface MaskComp {
  kind: "linear" | "radial" | "brush" | "subject" | "sky" | "people" | "object";
  /** how it combines with the parts before it: add (union), sub (subtract), int (intersect) */
  op: "add" | "sub" | "int";
  invert?: boolean;
  /** linear: full effect at (x0, y0), none at (x1, y1) */
  x0?: number;
  y0?: number;
  x1?: number;
  y1?: number;
  /** radial: centre, radii (relative to the long edge), rotation in degrees, soft edge 0…1 (inside = effect) */
  cx?: number;
  cy?: number;
  rx?: number;
  ry?: number;
  angle?: number;
  feather?: number;
  /** brush: painted strokes (erase = takes away) */
  strokes?: MaskStroke[];
  /** AI selections: id of the stored mask PNG (grey = coverage), see lib/masks.ts */
  mask?: string;
  /** people: which of the detected people (index into the AI result), for the label only */
  label?: string;
}

export interface MaskStroke {
  /** points, normalised source coordinates */
  pts: [number, number][];
  /** radius relative to the long edge */
  r: number;
  /** soft edge share of the radius 0…1 */
  feather: number;
  /** 0…1 */
  flow: number;
  erase?: boolean;
}

/** Local adjustments of a mask: added to the global sliders inside the mask (same scales). */
export interface MaskAdj {
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  temp: number;
  tint: number;
  texture: number;
  clarity: number;
  dehaze: number;
  saturation: number;
  sharpness: number;
  /** own sharpening radius (full-res px) and detail 0…100, like the global sharpening */
  sharpRadius: number;
  sharpDetail: number;
  noise: number;
}

export interface Mask {
  id: string;
  name: string;
  comps: MaskComp[];
  adj: MaskAdj;
  /** strength of the whole mask 0…100 */
  amount: number;
  /** switched off (kept, not rendered) */
  hidden?: boolean;
}

export const MASK_ADJ: MaskAdj = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  temp: 0,
  tint: 0,
  texture: 0,
  clarity: 0,
  dehaze: 0,
  saturation: 0,
  sharpness: 0,
  sharpRadius: 1,
  sharpDetail: 25,
  noise: 0,
};

/** Most masks the renderer draws at once. */
export const MAX_MASKS = 16;

export interface Recipe {
  wb?: { temp: number; tint: number };
  basic?: {
    exposure: number;
    contrast: number;
    highlights: number;
    shadows: number;
    whites: number;
    blacks: number;
    texture: number;
    clarity: number;
    dehaze: number;
    vibrance: number;
    saturation: number;
  };
  curve?: { rgb: CurvePoint[]; r: CurvePoint[]; g: CurvePoint[]; b: CurvePoint[] };
  hsl?: { hue: number[]; sat: number[]; lum: number[] };
  detail?: { sharpen: number; radius: number; detail: number; noise?: number; colorNoise?: number };
  effects?: { vignette: number; midpoint: number; grain: number };
  lens?: LensCorr;
  geo?: Geo;
  spots?: Spot[];
  masks?: Mask[];
}

export const GROUPS = ["wb", "basic", "curve", "hsl", "detail", "lens", "effects", "geo", "spots", "masks"] as const;
export type Group = (typeof GROUPS)[number];

export const GROUP_LABEL: Record<Group, string> = {
  wb: "Weißabgleich",
  basic: "Grundeinstellungen",
  curve: "Gradationskurve",
  hsl: "HSL / Farbe",
  detail: "Details (Schärfen, Rauschen)",
  lens: "Objektivkorrektur",
  effects: "Effekte",
  geo: "Zuschnitt & Ausrichtung",
  spots: "Bereichsreparatur",
  masks: "Masken",
};

/** Groups that are usually not synced to other photos. */
export const LOCAL_GROUPS: Group[] = ["geo", "spots", "masks"];

export const LINEAR: CurvePoint[] = [
  [0, 0],
  [1, 1],
];

export const DEF = {
  wb: { temp: 0, tint: 0 },
  basic: {
    exposure: 0,
    contrast: 0,
    highlights: 0,
    shadows: 0,
    whites: 0,
    blacks: 0,
    texture: 0,
    clarity: 0,
    dehaze: 0,
    vibrance: 0,
    saturation: 0,
  },
  curve: { rgb: LINEAR, r: LINEAR, g: LINEAR, b: LINEAR },
  hsl: { hue: [0, 0, 0, 0, 0, 0, 0, 0], sat: [0, 0, 0, 0, 0, 0, 0, 0], lum: [0, 0, 0, 0, 0, 0, 0, 0] },
  detail: { sharpen: 40, radius: 1, detail: 25, noise: 0, colorNoise: 0 },
  effects: { vignette: 0, midpoint: 50, grain: 0 },
  lens: { profile: false, dist: 100, vig: 100, ca: true, mDist: 0, mVig: 0, caR: 0, caB: 0 } as LensCorr,
  geo: { rot: 0, flip: false, angle: 0, crop: null } as Geo,
  spots: [] as Spot[],
  masks: [] as Mask[],
} satisfies Required<Recipe>;

export type Full = typeof DEF;

/** Recipe with every group filled in. */
export function full(r: Recipe | null | undefined): Full {
  const o = r ?? {};
  return {
    wb: { ...DEF.wb, ...o.wb },
    basic: { ...DEF.basic, ...o.basic },
    curve: { ...DEF.curve, ...o.curve },
    hsl: {
      hue: o.hsl?.hue ?? DEF.hsl.hue,
      sat: o.hsl?.sat ?? DEF.hsl.sat,
      lum: o.hsl?.lum ?? DEF.hsl.lum,
    },
    detail: { ...DEF.detail, ...o.detail },
    effects: { ...DEF.effects, ...o.effects },
    lens: { ...DEF.lens, ...o.lens },
    geo: { ...DEF.geo, ...o.geo },
    spots: o.spots ?? [],
    masks: (o.masks ?? []).map((m) => ({ ...m, adj: { ...MASK_ADJ, ...m.adj }, amount: m.amount ?? 100 })),
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Drops groups that equal the defaults, so an untouched photo has an empty recipe. */
export function compact(f: Full): Recipe {
  const out: Recipe = {};
  for (const g of GROUPS) {
    if (!same(f[g], DEF[g])) (out as Record<string, unknown>)[g] = f[g];
  }
  return out;
}

export const isEdited = (r: Recipe | null | undefined) => !!r && GROUPS.some((g) => r[g] !== undefined);

/** Takes the chosen groups from `src` (missing group = reset to default). */
export function pick(src: Recipe, groups: Group[]): Recipe {
  const out: Recipe = {};
  const f = full(src);
  for (const g of groups) (out as Record<string, unknown>)[g] = f[g];
  return out;
}

export function applyGroups(target: Recipe | null, src: Recipe, groups: Group[]): Recipe {
  const f = full(target);
  const s = full(src);
  for (const g of groups) (f as Record<string, unknown>)[g] = s[g];
  return compact(f);
}

export const HSL_BANDS = [
  { id: "red", label: "Rot", hue: 0, color: "#ff4d4d" },
  { id: "orange", label: "Orange", hue: 30, color: "#ff9a3c" },
  { id: "yellow", label: "Gelb", hue: 58, color: "#ffe14d" },
  { id: "green", label: "Grün", hue: 120, color: "#4ddc6a" },
  { id: "aqua", label: "Aquamarin", hue: 180, color: "#3fe0e0" },
  { id: "blue", label: "Blau", hue: 225, color: "#4d7bff" },
  { id: "purple", label: "Lila", hue: 275, color: "#a35cff" },
  { id: "magenta", label: "Magenta", hue: 315, color: "#ff4dd2" },
] as const;
