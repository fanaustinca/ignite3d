// Polyurethane plates: a sheet of any outline drawn in the Plate sketch (rectangles, circles, slots and polygons,
// added together or cut away), with a hole pattern punched automatically (the goBILDA channel pattern or plain M4 on
// an 8 mm grid), a thickness and a bendiness. Every setting is encoded in the SKU (like the tubing rollers), so share
// links, cloud files, undo and copies rebuild the exact plate from the SKU alone.
//
// Plate frame: the sheet lies in the part's X/Z plane, from Y = 0 to Y = thickness. Sketch coordinates (x, y) map to
// part (x, −z), so the sketch is what you see looking down on a plate lying flat.
import polygonClipping, { type MultiPolygon, type Polygon } from 'polygon-clipping';
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from 'lz-string';
import type { CatalogPart, Extrusion, HoleSpec, Pt2 } from '../../types/cad';
import { circleSegments, recipeBounds, snapsFromRecipe, signedArea } from '../../geometry/recipe';
import { bore14, m4, poly, prism } from '../../data/builders';

export type ShapeKind = 'rect' | 'circle' | 'slot' | 'poly';
interface ShapeBase {
  id: string;
  /** cut this shape out of the plate instead of adding it */
  cut?: boolean;
}
/** x, y: centre (mm). rot: degrees. */
export type SketchShape =
  | (ShapeBase & { kind: 'rect'; x: number; y: number; w: number; h: number; r?: number; rot?: number })
  | (ShapeBase & { kind: 'circle'; x: number; y: number; d: number })
  | (ShapeBase & { kind: 'slot'; x: number; y: number; len: number; w: number; rot?: number })
  | (ShapeBase & { kind: 'poly'; pts: Pt2[] });

/**
 * A driving dimension (like Onshape's): the distance from `a` (a shape or the sketch origin) to `b`, measured between
 * their centres along X, along Y, or straight. Editing the value moves `b`.
 */
export interface SketchDim {
  id: string;
  a: string | 'origin';
  b: string;
  axis: 'x' | 'y' | 'd';
  value: number;
}

export type PlatePattern = 'gobilda' | 'm4' | 'none';
export interface PlateSpec {
  v: 1;
  shapes: SketchShape[];
  dims?: SketchDim[];
  pattern: PlatePattern;
  /** thickness (mm) */
  t: number;
  /** 1 (stiff) … 100 (floppy) */
  bend: number;
  color: string;
  name?: string;
}

export const PLATE_THICKNESSES = [
  { t: 1.5875, label: '1/16″ (1.6 mm)' },
  { t: 3.175, label: '1/8″ (3.2 mm)' },
  { t: 4.7625, label: '3/16″ (4.8 mm)' },
  { t: 6.35, label: '1/4″ (6.4 mm)' },
];
export const PLATE_COLORS = ['#e8a33a', '#d9d4c5', '#2b2d31', '#c0392b', '#2f6fd6', '#2e9e5b', '#f2c200', '#8e44ad'];

export const DEFAULT_PLATE: PlateSpec = {
  v: 1,
  shapes: [{ id: 's1', kind: 'rect', x: 0, y: 0, w: 192, h: 96, r: 6 }],
  pattern: 'gobilda',
  t: 3.175,
  bend: 50,
  color: '#e8a33a',
};

// ---------------------------------------------------------------- stiffness

/** Young's modulus (MPa) for a bendiness 1 … 100: 300 MPa (≈75D, stiff) down to 2 MPa (≈40A, floppy); 50 ≈ 90A. */
export function plateModulus(bend: number) {
  const b = Math.min(100, Math.max(1, bend));
  return 300 * Math.pow(2 / 300, (b - 1) / 99);
}
const SHORE: [number, string][] = [
  [2, '40A'],
  [4, '60A'],
  [8, '75A'],
  [15, '85A'],
  [25, '90A'],
  [45, '95A'],
  [100, '55D'],
  [300, '75D'],
];
/** Rough durometer of polyurethane that stiff. */
export function plateShore(bend: number) {
  const E = plateModulus(bend);
  let best = SHORE[0];
  for (const s of SHORE) if (Math.abs(Math.log(s[0] / E)) < Math.abs(Math.log(best[0] / E))) best = s;
  return best[1];
}
/** Bending stiffness D = E t³ / 12(1 − ν²) in N·mm (ν = 0.48 for polyurethane). */
export const plateRigidity = (spec: Pick<PlateSpec, 't' | 'bend'>) => (plateModulus(spec.bend) * spec.t ** 3) / (12 * (1 - 0.48 ** 2));

// ---------------------------------------------------------------- shapes -> outline

const rad = (d: number) => (d * Math.PI) / 180;
function rotPts(pts: Pt2[], cx: number, cy: number, deg: number): Pt2[] {
  if (!deg) return pts.map(([x, y]) => [x + cx, y + cy]);
  const c = Math.cos(rad(deg)), s = Math.sin(rad(deg));
  return pts.map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c]);
}
const arc = (cx: number, cy: number, r: number, a0: number, a1: number, n: number): Pt2[] =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / n;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as Pt2;
  });

/** The shape's outline as a counter-clockwise ring (sketch mm). */
export function shapeRing(s: SketchShape): Pt2[] {
  switch (s.kind) {
    case 'rect': {
      const w = Math.max(0.5, s.w), h = Math.max(0.5, s.h);
      const r = Math.min(Math.max(0, s.r ?? 0), w / 2 - 0.01, h / 2 - 0.01);
      let pts: Pt2[];
      if (r < 0.05)
        pts = [
          [-w / 2, -h / 2],
          [w / 2, -h / 2],
          [w / 2, h / 2],
          [-w / 2, h / 2],
        ];
      else {
        const n = Math.max(3, Math.ceil(circleSegments(r) / 4));
        pts = [
          ...arc(w / 2 - r, -h / 2 + r, r, -Math.PI / 2, 0, n),
          ...arc(w / 2 - r, h / 2 - r, r, 0, Math.PI / 2, n),
          ...arc(-w / 2 + r, h / 2 - r, r, Math.PI / 2, Math.PI, n),
          ...arc(-w / 2 + r, -h / 2 + r, r, Math.PI, 1.5 * Math.PI, n),
        ];
      }
      return rotPts(pts, s.x, s.y, s.rot ?? 0);
    }
    case 'circle': {
      const r = Math.max(0.5, s.d / 2);
      const n = Math.max(24, circleSegments(r));
      return arc(s.x, s.y, r, 0, 2 * Math.PI, n).slice(0, n);
    }
    case 'slot': {
      const w = Math.max(0.5, s.w), L = Math.max(w, s.len);
      const r = w / 2, half = L / 2 - r;
      const n = Math.max(8, Math.ceil(circleSegments(r) / 2));
      return rotPts([...arc(half, 0, r, -Math.PI / 2, Math.PI / 2, n), ...arc(-half, 0, r, Math.PI / 2, 1.5 * Math.PI, n)], s.x, s.y, s.rot ?? 0);
    }
    case 'poly':
      return signedArea(s.pts) < 0 ? [...s.pts].reverse() : s.pts;
  }
}

/** Centre of a shape (dimensions measure between centres). */
export function shapeCentre(s: SketchShape): Pt2 {
  if (s.kind !== 'poly') return [s.x, s.y];
  const n = s.pts.length || 1;
  return [s.pts.reduce((a, p) => a + p[0], 0) / n, s.pts.reduce((a, p) => a + p[1], 0) / n];
}
/** Move a shape by (dx, dy). */
export function moveShape(s: SketchShape, dx: number, dy: number): SketchShape {
  if (s.kind === 'poly') return { ...s, pts: s.pts.map(([x, y]) => [x + dx, y + dy] as Pt2) };
  return { ...s, x: s.x + dx, y: s.y + dy };
}

/** Apply the driving dimensions in order: each one moves its `b` shape so the distance is exactly its value. */
export function applyDims(spec: PlateSpec): SketchShape[] {
  let shapes = spec.shapes;
  for (const d of spec.dims ?? []) {
    const b = shapes.find((s) => s.id === d.b);
    const a = d.a === 'origin' ? null : shapes.find((s) => s.id === d.a);
    if (!b || (d.a !== 'origin' && !a) || d.a === d.b) continue;
    const pa: Pt2 = a ? shapeCentre(a) : [0, 0];
    const pb = shapeCentre(b);
    let dx = 0, dy = 0;
    if (d.axis === 'x') dx = pa[0] + Math.sign(pb[0] - pa[0] || 1) * Math.abs(d.value) - pb[0];
    else if (d.axis === 'y') dy = pa[1] + Math.sign(pb[1] - pa[1] || 1) * Math.abs(d.value) - pb[1];
    else {
      const vx = pb[0] - pa[0], vy = pb[1] - pa[1];
      const L = Math.hypot(vx, vy);
      const ux = L > 1e-6 ? vx / L : 1, uy = L > 1e-6 ? vy / L : 0;
      dx = pa[0] + ux * Math.abs(d.value) - pb[0];
      dy = pa[1] + uy * Math.abs(d.value) - pb[1];
    }
    if (Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9) shapes = shapes.map((s) => (s.id === b.id ? moveShape(s, dx, dy) : s));
  }
  return shapes;
}

/** Measured value of a dimension right now. */
export function dimValue(shapes: SketchShape[], d: SketchDim) {
  const b = shapes.find((s) => s.id === d.b);
  const a = d.a === 'origin' ? null : shapes.find((s) => s.id === d.a);
  if (!b) return 0;
  const pa: Pt2 = a ? shapeCentre(a) : [0, 0];
  const pb = shapeCentre(b);
  return d.axis === 'x' ? Math.abs(pb[0] - pa[0]) : d.axis === 'y' ? Math.abs(pb[1] - pa[1]) : Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
}

const closeRing = (r: Pt2[]): [number, number][] => {
  const out = r.map((p) => [p[0], p[1]] as [number, number]);
  if (out.length && (out[0][0] !== out[out.length - 1][0] || out[0][1] !== out[out.length - 1][1])) out.push([out[0][0], out[0][1]]);
  return out;
};
const openRing = (r: [number, number][]): Pt2[] => {
  const out = r.map((p) => [Math.round(p[0] * 1e4) / 1e4, Math.round(p[1] * 1e4) / 1e4] as Pt2);
  if (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
  return out;
};

export interface PlateRegion {
  outer: Pt2[];
  holes: Pt2[][];
}
/** The plate's material: the added shapes joined together, minus the cut shapes (each piece with its cut-outs). */
export function plateRegions(spec: PlateSpec): PlateRegion[] {
  const shapes = applyDims(spec);
  const add = shapes.filter((s) => !s.cut).map((s) => [closeRing(shapeRing(s))] as Polygon);
  const cut = shapes.filter((s) => s.cut).map((s) => [closeRing(shapeRing(s))] as Polygon);
  if (!add.length) return [];
  let mp: MultiPolygon;
  try {
    mp = polygonClipping.union(add[0], ...add.slice(1));
    if (cut.length) mp = polygonClipping.difference(mp, ...cut);
  } catch {
    return [];
  }
  return mp
    .map((p) => ({ outer: openRing(p[0]), holes: p.slice(1).map(openRing).filter((h) => h.length >= 3 && Math.abs(signedArea(h)) > 0.5) }))
    .filter((r) => r.outer.length >= 3 && Math.abs(signedArea(r.outer)) > 1);
}

export function regionsArea(regions: PlateRegion[]) {
  return regions.reduce((a, r) => a + Math.abs(signedArea(r.outer)) - r.holes.reduce((b, h) => b + Math.abs(signedArea(h)), 0), 0);
}

// ---------------------------------------------------------------- hole pattern

function inRing(p: Pt2, ring: Pt2[]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function distToRing(p: Pt2, ring: Pt2[]) {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j], [bx, by] = ring[i];
    const dx = bx - ax, dy = by - ay;
    const L2 = dx * dx + dy * dy || 1e-12;
    const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / L2));
    best = Math.min(best, Math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy));
  }
  return best;
}
/** Is a hole of radius r at p fully inside the region with `edge` mm of material around it? */
export function holeFits(region: PlateRegion, p: Pt2, r: number, edge = 1.6) {
  if (!inRing(p, region.outer) || distToRing(p, region.outer) < r + edge) return false;
  for (const h of region.holes) if (inRing(p, h) || distToRing(p, h) < r + edge) return false;
  return true;
}

export interface PatternHole {
  x: number;
  y: number;
  big: boolean;
}
/** Every candidate hole of the pattern over a box (sketch mm), on the grid through the sketch origin. */
export function patternCandidates(pattern: PlatePattern, x0: number, y0: number, x1: number, y1: number): PatternHole[] {
  const out: PatternHole[] = [];
  if (pattern === 'none') return out;
  if (pattern === 'm4') {
    for (let i = Math.ceil(x0 / 8); i * 8 <= x1; i++) for (let j = Math.ceil(y0 / 8); j * 8 <= y1; j++) out.push({ x: i * 8, y: j * 8, big: false });
    return out;
  }
  // goBILDA pattern (as on U-channel): 14 mm bores on a 24 mm grid, 4×M4 on the 16 mm square around each bore,
  // and an M4 halfway between neighbouring bores
  for (let i = Math.floor(x0 / 24) - 1; i * 24 <= x1 + 24; i++)
    for (let j = Math.floor(y0 / 24) - 1; j * 24 <= y1 + 24; j++) {
      const cx = i * 24, cy = j * 24;
      out.push({ x: cx, y: cy, big: true });
      for (const [dx, dy] of [
        [8, 8],
        [-8, 8],
        [8, -8],
        [-8, -8],
        [12, 0],
        [0, 12],
      ])
        out.push({ x: cx + dx, y: cy + dy, big: false });
    }
  return out.filter((h) => h.x >= x0 - 1e-6 && h.x <= x1 + 1e-6 && h.y >= y0 - 1e-6 && h.y <= y1 + 1e-6);
}

/** The holes punched in one piece of the plate. */
export function regionHoles(region: PlateRegion, pattern: PlatePattern): PatternHole[] {
  const xs = region.outer.map((p) => p[0]), ys = region.outer.map((p) => p[1]);
  return patternCandidates(pattern, Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)).filter((h) => holeFits(region, [h.x, h.y], h.big ? 7 : 2.15));
}

// ---------------------------------------------------------------- SKU

export const isPlateSku = (sku: string) => sku.startsWith('PU-');
const r2 = (x: number) => Math.round(x * 100) / 100;
/** The spec trimmed to what matters (stable SKU for the same plate). */
export function normalizeSpec(s: PlateSpec): PlateSpec {
  const shapes = s.shapes.map((sh): SketchShape => {
    const cut = sh.cut ? { cut: true } : {};
    switch (sh.kind) {
      case 'rect':
        return { id: sh.id, kind: 'rect', x: r2(sh.x), y: r2(sh.y), w: r2(sh.w), h: r2(sh.h), ...(sh.r ? { r: r2(sh.r) } : {}), ...(sh.rot ? { rot: r2(sh.rot) } : {}), ...cut };
      case 'circle':
        return { id: sh.id, kind: 'circle', x: r2(sh.x), y: r2(sh.y), d: r2(sh.d), ...cut };
      case 'slot':
        return { id: sh.id, kind: 'slot', x: r2(sh.x), y: r2(sh.y), len: r2(sh.len), w: r2(sh.w), ...(sh.rot ? { rot: r2(sh.rot) } : {}), ...cut };
      case 'poly':
        return { id: sh.id, kind: 'poly', pts: sh.pts.map(([x, y]) => [r2(x), r2(y)] as Pt2), ...cut };
    }
  });
  const dims = (s.dims ?? []).filter((d) => shapes.some((x) => x.id === d.b)).map((d) => ({ id: d.id, a: d.a, b: d.b, axis: d.axis, value: r2(d.value) }));
  return { v: 1, shapes, ...(dims.length ? { dims } : {}), pattern: s.pattern, t: r2(s.t * 1000) / 1000 || 3.175, bend: Math.round(Math.min(100, Math.max(1, s.bend))), color: s.color, ...(s.name?.trim() ? { name: s.name.trim().slice(0, 60) } : {}) };
}
export function plateSku(spec: PlateSpec) {
  return `PU-${compressToEncodedURIComponent(JSON.stringify(normalizeSpec(spec)))}`;
}
/** A shape with every number it needs (a hand-edited or cut-off SKU must not throw while the plate is built). */
function shapeOk(sh: SketchShape | null): boolean {
  const fin = (...v: unknown[]) => v.every((x) => typeof x === 'number' && Number.isFinite(x));
  if (!sh || typeof sh !== 'object') return false;
  switch (sh.kind) {
    case 'rect':
      return fin(sh.x, sh.y, sh.w, sh.h) && (sh.r === undefined || fin(sh.r)) && (sh.rot === undefined || fin(sh.rot));
    case 'circle':
      return fin(sh.x, sh.y, sh.d);
    case 'slot':
      return fin(sh.x, sh.y, sh.len, sh.w) && (sh.rot === undefined || fin(sh.rot));
    case 'poly':
      return Array.isArray(sh.pts) && sh.pts.every((p) => Array.isArray(p) && fin(p[0], p[1]));
    default:
      return false;
  }
}
export function parsePlateSku(sku: string): PlateSpec | null {
  if (!isPlateSku(sku)) return null;
  try {
    const s = JSON.parse(decompressFromEncodedURIComponent(sku.slice(3)) || 'null') as PlateSpec | null;
    if (!s || s.v !== 1 || !Array.isArray(s.shapes) || !s.shapes.every(shapeOk)) return null;
    if (s.dims !== undefined && !(Array.isArray(s.dims) && s.dims.every((d) => d && typeof d === 'object' && Number.isFinite(d.value)))) return null;
    return s;
  } catch {
    return null;
  }
}

/** Why a plate can't be made (null = fine). */
export function validPlate(spec: PlateSpec): string | null {
  if (!spec.shapes.some((s) => !s.cut)) return 'Draw at least one shape.';
  if (!(spec.t >= 0.5 && spec.t <= 13)) return 'Thickness must be 0.5–13 mm.';
  const regions = plateRegions(spec);
  if (!regions.length) return 'The shapes don’t leave any plate (everything is cut away).';
  const xs = regions.flatMap((r) => r.outer.map((p) => p[0])), ys = regions.flatMap((r) => r.outer.map((p) => p[1]));
  if (Math.max(...xs) - Math.min(...xs) > 1200 || Math.max(...ys) - Math.min(...ys) > 1200) return 'Plates can be up to 1200 mm across.';
  if (regions.length > 1) return 'The shapes must touch or overlap — this makes separate pieces.';
  return null;
}

// ---------------------------------------------------------------- catalogue part

export interface PlateInfo {
  spec: PlateSpec;
  regions: PlateRegion[];
  /** mm² */
  area: number;
}
const DENSITY = 0.0012; // g/mm³ (polyurethane ≈ 1.2 g/cm³)
const PRICE_PER_MM2_AT_EIGHTH = 0.00043; // ≈ $40 for a 12″ × 12″ × 1/8″ sheet

export function platePart(sku: string): CatalogPart | null {
  const spec = parsePlateSku(sku);
  if (!spec || validPlate(spec)) return null;
  const regions = plateRegions(spec);
  const solids: Extrusion[] = regions.map((reg) => {
    const holes: HoleSpec[] = regionHoles(reg, spec.pattern).map((h) => (h.big ? bore14(h.x, h.y) : m4(h.x, h.y)));
    // cut-outs: arbitrary outlines (no snap)
    for (const ring of reg.holes) holes.push({ x: 0, y: 0, d: 0, shape: 'poly', pts: ring.map(([x, y]) => [x, -y] as Pt2), snap: 'none' });
    return prism('y', 0, spec.t, poly(reg.outer), { holes, color: spec.color });
  });
  const recipe = { solids };
  const area = regionsArea(regions);
  const { min, max } = recipeBounds(recipe);
  const w = max[0] - min[0], d = max[2] - min[2];
  const pat = spec.pattern === 'gobilda' ? 'goBILDA pattern' : spec.pattern === 'm4' ? 'M4 8 mm grid' : 'no holes';
  const thick = PLATE_THICKNESSES.find((x) => Math.abs(x.t - spec.t) < 0.01)?.label.replace(/ \(.*/, '') ?? `${r2(spec.t)} mm`;
  return {
    sku,
    name: `${spec.name ? `${spec.name}: ` : ''}Polyurethane Sheet ${thick} (${Math.round(w)} × ${Math.round(d)} mm, ${pat}, ≈${plateShore(spec.bend)})`,
    category: 'Structure',
    series: 'Polyurethane Plate',
    massGrams: Math.round(area * spec.t * DENSITY * 10) / 10,
    priceUsd: Math.max(1, Math.round(area * (spec.t / 3.175) * PRICE_PER_MM2_AT_EIGHTH * 100) / 100),
    snapPoints: snapsFromRecipe(recipe),
    procedural: recipe,
    dimensions: [r2(w), Math.round(spec.t * 1000) / 1000, r2(d)],
    bounds: [min, max],
    plate: { spec, regions, area },
    tags: ['polyurethane', 'plate', 'sheet', 'flexible', 'custom'],
  };
}

/** Catalogue entries for every plate SKU used by these instances that the catalogue doesn't have yet. */
export function missingPlateParts(skus: Iterable<string>, catalog: Record<string, CatalogPart>) {
  const out: CatalogPart[] = [];
  for (const sku of new Set(skus)) {
    if (!isPlateSku(sku) || catalog[sku]) continue;
    const p = platePart(sku);
    if (p) out.push(p);
  }
  return out;
}
