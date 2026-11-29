// Surgical tubing roller: a printed holder with an 8 mm REX bore and N pieces of latex / silicone tubing pushed into
// radial holes, cut to length. Made with the Tubing tool (pick a shaft, pick the tubing). Every setting is encoded
// in the SKU, so share links, cloud files and undo rebuild the exact part from the SKU alone.
import type { CatalogPart, Extrusion, Vec3 } from '../types/cad';
import { snapsFromRecipe } from '../geometry/recipe';
import { circle, framed, prism, rexHole, roundHole } from '../data/builders';

export interface TubingSpec {
  /** tubes on the holder (1–8), evenly around it */
  count: number;
  /** inner / outer diameter (mm) */
  id: number;
  od: number;
  /** Shore A */
  duro: number;
  /** cut length of each piece (mm) */
  length: number;
}

const IN = 25.4;
/** Common surgical tubing sizes (latex unless noted). */
export const TUBING_PRESETS = [
  { label: '1/8″ ID × 1/4″ OD (latex)', id: IN / 8, od: IN / 4, duro: 35 },
  { label: '3/16″ ID × 5/16″ OD (latex)', id: (3 * IN) / 16, od: (5 * IN) / 16, duro: 35 },
  { label: '1/4″ ID × 3/8″ OD (latex)', id: IN / 4, od: (3 * IN) / 8, duro: 35 },
  { label: '3/32″ ID × 7/32″ OD (latex)', id: (3 * IN) / 32, od: (7 * IN) / 32, duro: 35 },
  { label: '1/8″ ID × 1/4″ OD (silicone, 50A)', id: IN / 8, od: IN / 4, duro: 50 },
];
export const DEFAULT_TUBING: TubingSpec = { count: 4, id: IN / 8, od: IN / 4, duro: 35, length: 60 };

export const isTubingSku = (sku: string) => sku.startsWith('ST-');

export function tubingSku(s: TubingSpec) {
  return `ST-${s.count}-${Math.round(s.id * 100)}-${Math.round(s.od * 100)}-${Math.round(s.duro)}-${Math.round(s.length)}`;
}

export function parseTubingSku(sku: string): TubingSpec | null {
  const m = /^ST-(\d)-(\d+)-(\d+)-(\d+)-(\d+)$/.exec(sku);
  if (!m) return null;
  const s = { count: +m[1], id: +m[2] / 100, od: +m[3] / 100, duro: +m[4], length: +m[5] };
  return validTubing(s) ? null : s;
}

/** Why a spec can't be built (null = fine). */
export function validTubing(s: TubingSpec): string | null {
  if (!(s.count >= 1 && s.count <= 8 && Number.isInteger(s.count))) return 'Pick 1 to 8 tubes.';
  if (!(s.od > 1 && s.od <= 16)) return 'Outer diameter must be 1–16 mm.';
  if (!(s.id >= 0 && s.id < s.od - 0.4)) return 'Inner diameter must be smaller than the outer diameter.';
  if (!(s.duro >= 10 && s.duro <= 95)) return 'Durometer must be 10A–95A.';
  if (!(s.length >= 20 && s.length <= 300)) return 'Cut length must be 20–300 mm.';
  return null;
}

/** Holder size for a tube: wide enough for the hole + 3 mm walls, deep enough to grip the tube. */
export function holderDims(s: TubingSpec) {
  const r = Math.max(14, s.od + 9); // holder radius: the tube sits in a radial hole (r − 5) deep
  const w = Math.max(10, Math.ceil(s.od + 6)); // holder width along the shaft
  const insert = r - 5;
  const out = Math.max(4, s.length - insert); // what sticks out past the holder
  return { r, w, insert, out, tip: r + out };
}

/** 3.175 -> 1/8″ (nearest 1/32″ fraction when it fits, else mm) */
const fmtIn = (mm: number) => {
  for (const d of [1, 2, 4, 8, 16, 32]) {
    const n = (mm / IN) * d;
    if (Math.abs(n - Math.round(n)) < 0.03 && Math.round(n) > 0) return d === 1 ? `${Math.round(n)}″` : `${Math.round(n)}/${d}″`;
  }
  return `${mm.toFixed(1)} mm`;
};
export const tubeSizeLabel = (s: TubingSpec) => `${fmtIn(s.id)} ID × ${fmtIn(s.od)} OD`;

const LATEX = '#d39a5b';
const SILICONE = '#c9cdd4';
/** colour of the printed holder (Live Test draws the tubes itself, bent) */
export const TUBING_HOLDER_COLOR = '#2b2d31';
const HOLDER = TUBING_HOLDER_COLOR;

export function tubingPart(sku: string): CatalogPart | null {
  const s = parseTubingSku(sku);
  if (!s) return null;
  const d = holderDims(s);
  // holder: axis along X like every wheel (0..w centred), REX bore -> snaps on both faces
  const solids: Extrusion[] = [prism('x', -d.w / 2, d.w, circle(d.r), { color: HOLDER, holes: [rexHole()] })];
  const tubeColor = s.duro >= 45 ? SILICONE : LATEX;
  for (let k = 0; k < s.count; k++) {
    const a = (2 * Math.PI * k) / s.count;
    const rad: Vec3 = [0, Math.cos(a), Math.sin(a)];
    const u: Vec3 = [1, 0, 0];
    // v = rad × u  ->  u × v = rad (extrude outward)
    const v: Vec3 = [rad[1] * u[2] - rad[2] * u[1], rad[2] * u[0] - rad[0] * u[2], rad[0] * u[1] - rad[1] * u[0]];
    const r0 = d.r - 0.6;
    solids.push(framed([0, rad[1] * r0, rad[2] * r0], u, v, d.out + 0.6, circle(s.od / 2), { color: tubeColor, holes: s.id > 0.3 ? [roundHole(s.id)] : [] }));
  }
  const recipe = { solids };
  // printed PETG holder (~60 % infill) + latex tubing
  const holderG = Math.PI * d.r * d.r * d.w * 0.00127 * 0.6;
  const tubeG = s.count * s.length * Math.PI * ((s.od / 2) ** 2 - (s.id / 2) ** 2) * (s.duro >= 45 ? 0.00115 : 0.00093);
  const tubePricePerMm = 1.6 / 304.8; // ≈ $1.60 / ft
  return {
    sku,
    name: `Surgical Tubing Roller (${s.count}× ${s.length} mm, ${tubeSizeLabel(s)}, ${s.duro}A Durometer, printed 8mm REX holder)`,
    category: 'Wheels',
    series: 'Surgical Tubing Roller',
    massGrams: Math.round((holderG + tubeG) * 10) / 10,
    priceUsd: Math.round((1 + s.count * s.length * tubePricePerMm) * 100) / 100,
    snapPoints: snapsFromRecipe(recipe),
    procedural: recipe,
    dimensions: [d.w, 2 * d.tip, 2 * d.tip],
    bounds: [
      [-d.w / 2, -d.tip, -d.tip],
      [d.w / 2, d.tip, d.tip],
    ],
    tubing: s,
    tags: ['surgical tubing', 'intake', 'roller', 'custom'],
  };
}

/** Catalogue entries for every tubing SKU used by these instances that the catalogue doesn't have yet. */
export function missingTubingParts(skus: Iterable<string>, catalog: Record<string, CatalogPart>) {
  const out: CatalogPart[] = [];
  for (const sku of new Set(skus)) {
    if (!isTubingSku(sku) || catalog[sku]) continue;
    const p = tubingPart(sku);
    if (p) out.push(p);
  }
  return out;
}
