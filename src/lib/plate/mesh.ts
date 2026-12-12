// Triangle mesh of a (bent) polyurethane plate: the flat outline + holes triangulated, split into small triangles so
// the sheet can curve, then every vertex carried onto the bent mid-surface (top and bottom faces offset along its
// normal). Used to draw it, pick it, check collisions and export it.
import { ShapeUtils, Vector2 } from 'three';
import type { CatalogPart, Pt2 } from '../../types/cad';
import { holePts, outlinePts, signedArea } from '../../geometry/recipe';
import { fieldFrame, type BendField } from './bend';

export interface PlateMeshData {
  /** xyz per vertex, 3 vertices per triangle (plate frame) */
  position: Float32Array;
  normal: Float32Array;
}

const ccw = (pts: Pt2[]) => (signedArea(pts) < 0 ? [...pts].reverse() : pts);
const cw = (pts: Pt2[]) => (signedArea(pts) > 0 ? [...pts].reverse() : pts);

/** Split 2D triangles until no edge is longer than `L`. */
function subdivide(tris: Pt2[][], L: number): Pt2[][] {
  const out: Pt2[][] = [];
  const L2 = L * L;
  const stack = [...tris];
  while (stack.length) {
    const t = stack.pop()!;
    const d = [0, 1, 2].map((i) => {
      const a = t[i], b = t[(i + 1) % 3];
      return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
    });
    const k = d.indexOf(Math.max(...d));
    if (d[k] <= L2 || out.length + stack.length > 60000) {
      out.push(t);
      continue;
    }
    const a = t[k], b = t[(k + 1) % 3], c = t[(k + 2) % 3];
    const m: Pt2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    stack.push([a, m, c], [m, b, c]);
  }
  return out;
}

/**
 * Mesh of the plate. `field` null: flat. The extrusion frame of a plate recipe maps outline (u, v) to plate (u, ·, −v)
 * with thickness along +Y.
 */
export function plateMesh(part: CatalogPart, field: BendField | null): PlateMeshData {
  const pos: number[] = [];
  const nor: number[] = [];
  const t = part.plate?.spec.t ?? 3;
  const L = field ? Math.max(2.5, Math.min(field.h * 0.75, 10)) : 1e9;
  const frameCache = new Map<string, ReturnType<typeof fieldFrame>>();
  const frame = (x: number, z: number) => {
    const k = `${x.toFixed(3)},${z.toFixed(3)}`;
    let f = frameCache.get(k);
    if (!f) {
      f = field ? fieldFrame(field, x, z) : { p: [x, t / 2, z] as [number, number, number], tx: [1, 0, 0] as [number, number, number], tz: [0, 0, 1] as [number, number, number], n: [0, 1, 0] as [number, number, number] };
      frameCache.set(k, f);
    }
    return f;
  };
  /** point at outline (u, v), height y (0 … t) */
  const at = (u: number, v: number, y: number) => {
    const f = frame(u, -v);
    const o = y - t / 2;
    return [f.p[0] + f.n[0] * o, f.p[1] + f.n[1] * o, f.p[2] + f.n[2] * o, f.n] as const;
  };
  const vert = (u: number, v: number, y: number, n: readonly number[] | null) => {
    const q = at(u, v, y);
    pos.push(q[0], q[1], q[2]);
    const nn = n ?? q[3].map((x) => (y > t / 2 ? x : -x));
    nor.push(nn[0], nn[1], nn[2]);
  };
  for (const e of part.procedural?.solids ?? []) {
    const outer = ccw(outlinePts(e.outline));
    const holes = (e.holes ?? []).map((h) => cw(holePts(h)));
    const all: Pt2[] = [...outer, ...holes.flat()];
    const tri = ShapeUtils.triangulateShape(
      outer.map((p) => new Vector2(p[0], p[1])),
      holes.map((h) => h.map((p) => new Vector2(p[0], p[1]))),
    ).map((ix) => {
      const tt = ix.map((i) => all[i]);
      const area = (tt[1][0] - tt[0][0]) * (tt[2][1] - tt[0][1]) - (tt[2][0] - tt[0][0]) * (tt[1][1] - tt[0][1]);
      return area < 0 ? [tt[0], tt[2], tt[1]] : tt;
    });
    for (const [a, b, c] of field ? subdivide(tri, L) : tri) {
      // top (+n)
      vert(a[0], a[1], t, null);
      vert(b[0], b[1], t, null);
      vert(c[0], c[1], t, null);
      // bottom
      vert(a[0], a[1], 0, null);
      vert(c[0], c[1], 0, null);
      vert(b[0], b[1], 0, null);
    }
    // walls (outline and holes), split along their length
    const ring = (pts: Pt2[], hole: boolean) => {
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        const n = field ? Math.max(1, Math.ceil(len / L)) : 1;
        for (let s = 0; s < n; s++) {
          const u0 = p[0] + ((q[0] - p[0]) * s) / n, v0 = p[1] + ((q[1] - p[1]) * s) / n;
          const u1 = p[0] + ((q[0] - p[0]) * (s + 1)) / n, v1 = p[1] + ((q[1] - p[1]) * (s + 1)) / n;
          const b0 = at(u0, v0, 0), b1 = at(u1, v1, 0), t0 = at(u0, v0, t), t1 = at(u1, v1, t);
          // outward normal: (edge × sheet normal), flipped for holes
          const ex = b1[0] - b0[0], ey = b1[1] - b0[1], ez = b1[2] - b0[2];
          const sn = b0[3];
          let nx = ey * sn[2] - ez * sn[1], ny = ez * sn[0] - ex * sn[2], nz = ex * sn[1] - ey * sn[0];
          const nl = Math.hypot(nx, ny, nz) || 1;
          nx /= nl;
          ny /= nl;
          nz /= nl;
          void hole;
          const N = [nx, ny, nz];
          const push = (v: readonly [number, number, number, unknown]) => {
            pos.push(v[0], v[1], v[2]);
            nor.push(N[0], N[1], N[2]);
          };
          push(b0);
          push(b1);
          push(t1);
          push(b0);
          push(t1);
          push(t0);
        }
      }
    };
    ring(outer, false);
    holes.forEach((h) => ring(h, true));
  }
  return { position: Float32Array.from(pos), normal: Float32Array.from(nor) };
}
