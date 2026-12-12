// Triangle mesh of a (bent) polyurethane plate. The flat outline + holes are cut into small grid cells and each cell
// triangulated on its own (so no triangle spans more than a cell, and none needs splitting to follow the curve), then
// every vertex is carried onto the bent mid-surface (top and bottom faces offset along its normal). The flat layout is
// worked out once per plate design and cached: bending again only moves vertices. Used to draw it, pick it, check
// collisions and export it.
import { ShapeUtils, Vector2 } from 'three';
import polygonClipping, { type Polygon, type Ring } from 'polygon-clipping';
import type { CatalogPart, Pt2 } from '../../types/cad';
import { holePts, outlinePts, signedArea } from '../../geometry/recipe';
import { defaultSpacing, fieldFrame, type BendField } from './bend';

export interface PlateMeshData {
  /** xyz per vertex, 3 vertices per triangle (plate frame) */
  position: Float32Array;
  normal: Float32Array;
}

const ccw = (pts: Pt2[]) => (signedArea(pts) < 0 ? [...pts].reverse() : pts);
const cw = (pts: Pt2[]) => (signedArea(pts) > 0 ? [...pts].reverse() : pts);

/** The flat layout: unique outline points (u, v), face triangles (CCW, indices) and wall segments (index pairs, outward). */
interface Topo {
  uv: Float64Array;
  faces: Uint32Array;
  walls: Uint32Array;
}

const topoCache = new WeakMap<CatalogPart, Topo>();

/** cell size: about ¾ of the bend grid spacing (the curve is smooth on that scale), 2.5–10 mm */
export const cellSize = (part: CatalogPart) => Math.max(2.5, Math.min(0.75 * (part.plate ? defaultSpacing(part.plate.regions) : 1e9), 10));

const bbox = (pts: Pt2[]) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1] as const;
};
const open = (r: Pt2[]) => (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1] ? r.slice(0, -1) : r);

export function plateTopo(part: CatalogPart): Topo {
  const hit = topoCache.get(part);
  if (hit) return hit;
  const L = cellSize(part);
  const uv: number[] = [];
  const ids = new Map<string, number>();
  const vid = (u: number, v: number) => {
    const k = `${Math.round(u * 1e4)},${Math.round(v * 1e4)}`;
    let i = ids.get(k);
    if (i === undefined) {
      i = uv.length / 2;
      ids.set(k, i);
      uv.push(u, v);
    }
    return i;
  };
  const faces: number[] = [];
  const walls: number[] = [];
  for (const e of part.procedural?.solids ?? []) {
    const outer = ccw(outlinePts(e.outline));
    const holes = (e.holes ?? []).map((h) => cw(holePts(h)));
    const hb = holes.map(bbox);
    const [ox0, oy0, ox1, oy1] = bbox(outer);
    const nx = Math.max(1, Math.ceil((ox1 - ox0) / L)), ny = Math.max(1, Math.ceil((oy1 - oy0) / L));
    const cx = (ox1 - ox0) / nx, cy = (oy1 - oy0) / ny;
    const outerRing = outer.map((p) => [p[0], p[1]] as [number, number]);
    // a cell entirely inside the outline and away from every hole is just two triangles
    const insideOuter = (x: number, y: number) => {
      let inside = false;
      for (let i = 0, j = outer.length - 1; i < outer.length; j = i++) {
        const [xi, yi] = outer[i], [xj, yj] = outer[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    };
    const crossesOuter = (x0: number, y0: number, x1: number, y1: number) => {
      for (let i = 0, j = outer.length - 1; i < outer.length; j = i++) {
        const a = outer[j], b = outer[i];
        if (Math.max(a[0], b[0]) >= x0 && Math.min(a[0], b[0]) <= x1 && Math.max(a[1], b[1]) >= y0 && Math.min(a[1], b[1]) <= y1) return true;
      }
      return false;
    };
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const x0 = ox0 + i * cx, y0 = oy0 + j * cy, x1 = i === nx - 1 ? ox1 : x0 + cx, y1 = j === ny - 1 ? oy1 : y0 + cy;
        const near = hb.flatMap((b, k) => (b[2] > x0 && b[0] < x1 && b[3] > y0 && b[1] < y1 ? [k] : []));
        const edge = crossesOuter(x0, y0, x1, y1);
        if (!near.length && !edge) {
          if (!insideOuter((x0 + x1) / 2, (y0 + y1) / 2)) continue;
          const a = vid(x0, y0), b = vid(x1, y0), c = vid(x1, y1), d = vid(x0, y1);
          faces.push(a, b, c, a, c, d);
          continue;
        }
        const cell: Polygon = [
          [
            [x0, y0],
            [x1, y0],
            [x1, y1],
            [x0, y1],
          ],
        ];
        // the sheet in this cell: the outline (whole — only its edges near the cell matter) minus the holes near it
        let pieces = edge ? polygonClipping.intersection(cell, [outerRing]) : [cell];
        if (near.length) pieces = polygonClipping.difference(pieces, ...near.map((k) => [holes[k].map((p) => [p[0], p[1]] as [number, number])] as Polygon));
        for (const poly of pieces) {
          const contour = ccw(open(poly[0] as Pt2[]));
          const inner = poly.slice(1).map((r: Ring) => cw(open(r as Pt2[])));
          if (contour.length < 3) continue;
          const all = [...contour, ...inner.flat()];
          const idx = all.map((p) => vid(p[0], p[1]));
          for (const t of ShapeUtils.triangulateShape(
            contour.map((p) => new Vector2(p[0], p[1])),
            inner.map((h) => h.map((p) => new Vector2(p[0], p[1]))),
          )) {
            const [p, q, r] = t.map((k) => all[k]);
            const area = (q[0] - p[0]) * (r[1] - p[1]) - (r[0] - p[0]) * (q[1] - p[1]);
            if (Math.abs(area) < 1e-10) continue;
            if (area < 0) faces.push(idx[t[0]], idx[t[2]], idx[t[1]]);
            else faces.push(idx[t[0]], idx[t[1]], idx[t[2]]);
          }
        }
      }
    // walls (outline CCW, holes CW: the material is on the left, so edge × up points out of it), split along their length
    for (const ring of [outer, ...holes])
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length];
        const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / L));
        let prev = vid(p[0], p[1]);
        for (let s = 1; s <= n; s++) {
          const cur = s === n ? vid(q[0], q[1]) : vid(p[0] + ((q[0] - p[0]) * s) / n, p[1] + ((q[1] - p[1]) * s) / n);
          walls.push(prev, cur);
          prev = cur;
        }
      }
  }
  const topo = { uv: Float64Array.from(uv), faces: Uint32Array.from(faces), walls: Uint32Array.from(walls) };
  topoCache.set(part, topo);
  return topo;
}

/**
 * Mesh of the plate. `field` null: flat. The extrusion frame of a plate recipe maps outline (u, v) to plate (u, ·, −v)
 * with thickness along +Y.
 */
export function plateMesh(part: CatalogPart, field: BendField | null): PlateMeshData {
  const t = part.plate?.spec.t ?? 3;
  const { uv, faces, walls } = plateTopo(part);
  const nv = uv.length / 2;
  // every vertex's top and bottom point, and the sheet normal there
  const top = new Float32Array(nv * 3), bot = new Float32Array(nv * 3), nrm = new Float32Array(nv * 3);
  for (let i = 0; i < nv; i++) {
    const u = uv[2 * i], v = uv[2 * i + 1];
    if (field) {
      const f = fieldFrame(field, u, -v);
      for (let d = 0; d < 3; d++) {
        top[3 * i + d] = f.p[d] + (f.n[d] * t) / 2;
        bot[3 * i + d] = f.p[d] - (f.n[d] * t) / 2;
        nrm[3 * i + d] = f.n[d];
      }
    } else {
      top.set([u, t, -v], 3 * i);
      bot.set([u, 0, -v], 3 * i);
      nrm.set([0, 1, 0], 3 * i);
    }
  }
  const nt = (faces.length / 3) * 2 + (walls.length / 2) * 2;
  const pos = new Float32Array(nt * 9), nor = new Float32Array(nt * 9);
  let o = 0;
  const put = (src: Float32Array, i: number, nx: number, ny: number, nz: number) => {
    pos[o] = src[3 * i];
    pos[o + 1] = src[3 * i + 1];
    pos[o + 2] = src[3 * i + 2];
    nor[o] = nx;
    nor[o + 1] = ny;
    nor[o + 2] = nz;
    o += 3;
  };
  for (let f = 0; f < faces.length; f += 3) {
    const a = faces[f], b = faces[f + 1], c = faces[f + 2];
    // top (+n): outline CCW in (u, v) is CCW seen from +Y after v -> −z
    for (const k of [a, b, c]) put(top, k, nrm[3 * k], nrm[3 * k + 1], nrm[3 * k + 2]);
    // bottom (−n)
    for (const k of [a, c, b]) put(bot, k, -nrm[3 * k], -nrm[3 * k + 1], -nrm[3 * k + 2]);
  }
  for (let w = 0; w < walls.length; w += 2) {
    const a = walls[w], b = walls[w + 1];
    // outward normal: edge × sheet normal
    const ex = bot[3 * b] - bot[3 * a], ey = bot[3 * b + 1] - bot[3 * a + 1], ez = bot[3 * b + 2] - bot[3 * a + 2];
    const sx = nrm[3 * a], sy = nrm[3 * a + 1], sz = nrm[3 * a + 2];
    let nx = ey * sz - ez * sy, ny = ez * sx - ex * sz, nz = ex * sy - ey * sx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl;
    ny /= nl;
    nz /= nl;
    put(bot, a, nx, ny, nz);
    put(bot, b, nx, ny, nz);
    put(top, b, nx, ny, nz);
    put(bot, a, nx, ny, nz);
    put(top, b, nx, ny, nz);
    put(top, a, nx, ny, nz);
  }
  return { position: pos, normal: nor };
}
