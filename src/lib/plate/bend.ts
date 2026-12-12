// Bending a polyurethane plate: the sheet's mid-surface as a grid of nodes, solved for static equilibrium.
//
//   • stretching: edges keep their length (the sheet bends, it doesn't stretch)
//   • bending:    every three nodes in a row resist curving, C = p0 + p2 − 2·p1, with compliance h² / D (D = E t³ / 12(1−ν²)),
//                 which is the discrete form of the plate's bending energy ∫ D/2 κ² dA (diagonals resist twisting)
//   • clamps:     where a solid part is screwed on, the sheet lies flat on that part's face (nodes pinned)
//   • ties:       a zip tie pulls a hole toward its partner with a strap's stiffness, but never harder than `maxForce`
//                 (a cinched tie can't out-pull a stiff sheet: it stays taut short of the hole)
//
// Solved with XPBD (compliant constraints, Gauss–Seidel), coarse grid first and refined twice, so a long sheet settles
// in a few hundred sweeps. Everything is in the plate's own frame (sheet in X/Z, thickness along +Y).
import type { PlateRegion } from './spec';

function inRing(p: [number, number], ring: [number, number][]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function distToRing(p: [number, number], ring: [number, number][]) {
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
/** on the sheet's material, or within `margin` mm of it */
export function nearSheet(r: PlateRegion, p: [number, number], margin: number) {
  if (!inRing(p, r.outer)) return distToRing(p, r.outer) <= margin;
  for (const h of r.holes) if (inRing(p, h) && distToRing(p, h) > margin) return false;
  return true;
}

export interface BendClamp {
  /** nodes to pin: by rest position (x, z) → target mid-surface point (plate frame), or null when not clamped */
  target: (x: number, z: number) => [number, number, number] | null;
}
export interface BendTie {
  /** rest position of the hole on the sheet (x, z) */
  x: number;
  z: number;
  /** where it's pulled (plate frame) */
  to: [number, number, number];
  /** distance at which it stops pulling (mm) */
  gap: number;
  /** N/mm */
  stiffness: number;
  /** N */
  maxForce: number;
}
export interface BendInput {
  regions: PlateRegion[];
  /** thickness (mm) */
  t: number;
  /** bending stiffness D (N·mm) */
  D: number;
  clamps: BendClamp[];
  ties: BendTie[];
  /** a previous solution to start from (same plate) */
  warm?: BendField | null;
  /** max node spacing on the finest grid (default: from the plate size) */
  h?: number;
  /**
   * Other parts the sheet can't pass through: for the patch of sheet within `r` of rest point (x, z), the lowest and
   * highest the mid-surface may sit (plate-frame y; ±Infinity when nothing is there). The sheet rests on them.
   */
  contact?: (x: number, z: number, r: number) => [number, number];
}

/** The solved sheet: mid-surface positions on a regular grid (plate frame). */
export interface BendField {
  x0: number;
  z0: number;
  h: number;
  nx: number;
  nz: number;
  /** node positions, xyz per node (nodes off the sheet hold an extrapolated position) */
  p: Float32Array;
  t: number;
  /** how far each tie is from closing (mm), and the force it pulls with (N) */
  ties: { gap: number; force: number }[];
  /** largest bend: max |second difference| / h² (1/mm) */
  maxCurvature: number;
  iterations: number;
  flat: boolean;
}

/** sketch (x, y) -> plate frame (x, −z): regions are in sketch coordinates */
function regionsPlate(regions: PlateRegion[]): PlateRegion[] {
  return regions.map((r) => ({ outer: r.outer.map(([x, y]) => [x, -y] as [number, number]), holes: r.holes.map((h) => h.map(([x, y]) => [x, -y] as [number, number])) }));
}

interface Grid {
  x0: number;
  z0: number;
  h: number;
  nx: number;
  nz: number;
  active: Uint8Array;
}

function makeGrid(regions: PlateRegion[], h: number): Grid {
  const xs = regions.flatMap((r) => r.outer.map((p) => p[0])), zs = regions.flatMap((r) => r.outer.map((p) => p[1]));
  const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
  const nx = Math.max(2, Math.ceil((maxX - minX) / h) + 1), nz = Math.max(2, Math.ceil((maxZ - minZ) / h) + 1);
  // centre the grid on the sheet
  const x0 = (minX + maxX) / 2 - ((nx - 1) * h) / 2, z0 = (minZ + maxZ) / 2 - ((nz - 1) * h) / 2;
  const active = new Uint8Array(nx * nz);
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const x = x0 + i * h, z = z0 + j * h;
      // on the sheet, or within ~¾ of a cell of its edge (nodes just outside carry the edge)
      if (regions.some((r) => nearSheet(r, [x, z], 0.75 * h))) active[j * nx + i] = 1;
    }
  return { x0, z0, h, nx, nz, active };
}

/** is the straight segment between two nodes on the sheet (its midpoint near material)? */
const onSheet = (regions: PlateRegion[], x: number, z: number, h: number) => regions.some((r) => nearSheet(r, [x, z], 0.55 * h));

interface System {
  g: Grid;
  n: number;
  p: Float64Array;
  w: Float64Array;
  edges: Int32Array;
  rest: Float64Array;
  bends: Int32Array;
  bendAlpha: Float64Array;
  pins: { k: number; to: [number, number, number] }[];
  /** per node: lowest / highest mid-surface y allowed (other parts in the way) */
  lo: Float64Array | null;
  hi: Float64Array | null;
}

function build(regions: PlateRegion[], g: Grid, D: number, t: number): System {
  const { nx, nz, h, x0, z0, active } = g;
  const n = nx * nz;
  const p = new Float64Array(n * 3);
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      p[3 * k] = x0 + i * h;
      p[3 * k + 1] = t / 2;
      p[3 * k + 2] = z0 + j * h;
    }
  const w = new Float64Array(n).fill(1);
  const edges: number[] = [], rest: number[] = [];
  const bends: number[] = [], alpha: number[] = [];
  const A = (i: number, j: number) => i >= 0 && j >= 0 && i < nx && j < nz && active[j * nx + i] === 1;
  const edgeOk = (i0: number, j0: number, i1: number, j1: number) => A(i0, j0) && A(i1, j1) && onSheet(regions, x0 + ((i0 + i1) / 2) * h, z0 + ((j0 + j1) / 2) * h, h);
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      for (const [di, dj] of [
        [1, 0],
        [0, 1],
        [1, 1],
        [1, -1],
      ]) {
        if (!edgeOk(i, j, i + di, j + dj)) continue;
        edges.push(k, (j + dj) * nx + i + di);
        rest.push(h * Math.hypot(di, dj));
      }
      // bending along rows / columns, and diagonals (twist)
      for (const [di, dj, a] of [
        [1, 0, (h * h) / D],
        [0, 1, (h * h) / D],
        [1, 1, (16 * h * h) / D],
        [1, -1, (16 * h * h) / D],
      ]) {
        if (!edgeOk(i - di, j - dj, i, j) || !edgeOk(i, j, i + di, j + dj)) continue;
        bends.push((j - dj) * nx + i - di, k, (j + dj) * nx + i + di);
        alpha.push(a);
      }
    }
  return { g, n, p, w, edges: Int32Array.from(edges), rest: Float64Array.from(rest), bends: Int32Array.from(bends), bendAlpha: Float64Array.from(alpha), pins: [], lo: null, hi: null };
}

/** bilinear weights of (x, z) on the grid: 4 node indices + weights (inactive corners dropped, the rest renormalised) */
function weights(g: Grid, x: number, z: number): { k: number[]; b: number[] } {
  const fi = Math.min(g.nx - 1.000001, Math.max(0, (x - g.x0) / g.h)), fj = Math.min(g.nz - 1.000001, Math.max(0, (z - g.z0) / g.h));
  const i = Math.floor(fi), j = Math.floor(fj);
  const u = fi - i, v = fj - j;
  const cand = [
    [i, j, (1 - u) * (1 - v)],
    [i + 1, j, u * (1 - v)],
    [i, j + 1, (1 - u) * v],
    [i + 1, j + 1, u * v],
  ];
  const k: number[] = [], b: number[] = [];
  for (const [ci, cj, wt] of cand) {
    const id = cj * g.nx + ci;
    if (g.active[id] && wt > 1e-9) {
      k.push(id);
      b.push(wt);
    }
  }
  if (!k.length) {
    // nearest active node
    let best = -1, bd = Infinity;
    for (let id = 0; id < g.active.length; id++) {
      if (!g.active[id]) continue;
      const d = (g.x0 + (id % g.nx) * g.h - x) ** 2 + (g.z0 + Math.floor(id / g.nx) * g.h - z) ** 2;
      if (d < bd) {
        bd = d;
        best = id;
      }
    }
    return { k: best >= 0 ? [best] : [], b: best >= 0 ? [1] : [] };
  }
  const s = b.reduce((a, x) => a + x, 0);
  return { k, b: b.map((x) => x / s) };
}

/** A tie loops around the sheet: its pull is spread over the nodes within ~1.5 cells (a contact patch, not a point). */
function patch(g: Grid, x: number, z: number): { k: number[]; b: number[] } {
  const r = 1.5 * g.h;
  const k: number[] = [], b: number[] = [];
  const i0 = Math.floor((x - g.x0) / g.h) - 2, j0 = Math.floor((z - g.z0) / g.h) - 2;
  for (let j = j0; j <= j0 + 5; j++)
    for (let i = i0; i <= i0 + 5; i++) {
      if (i < 0 || j < 0 || i >= g.nx || j >= g.nz || !g.active[j * g.nx + i]) continue;
      const d = Math.hypot(g.x0 + i * g.h - x, g.z0 + j * g.h - z);
      if (d >= r) continue;
      k.push(j * g.nx + i);
      b.push(1 - d / r);
    }
  if (!k.length) return weights(g, x, z);
  const s = b.reduce((a, v) => a + v, 0);
  return { k, b: b.map((v) => v / s) };
}

/** Sample a solved / warm field at rest point (x, z): its mid-surface position. */
export function fieldPoint(f: BendField, x: number, z: number): [number, number, number] {
  const fi = Math.min(f.nx - 1.000001, Math.max(0, (x - f.x0) / f.h)), fj = Math.min(f.nz - 1.000001, Math.max(0, (z - f.z0) / f.h));
  const i = Math.floor(fi), j = Math.floor(fj);
  const u = fi - i, v = fj - j;
  const out: [number, number, number] = [0, 0, 0];
  const add = (ci: number, cj: number, wt: number) => {
    const k = 3 * (cj * f.nx + ci);
    // (extrapolated beyond the grid: displacement of the edge node + the rest offset)
    out[0] += wt * f.p[k];
    out[1] += wt * f.p[k + 1];
    out[2] += wt * f.p[k + 2];
  };
  add(i, j, (1 - u) * (1 - v));
  add(i + 1, j, u * (1 - v));
  add(i, j + 1, (1 - u) * v);
  add(i + 1, j + 1, u * v);
  // points outside the grid (shouldn't happen): carry the offset rigidly with the nearest cell
  const cx = f.x0 + fi * f.h, cz = f.z0 + fj * f.h;
  out[0] += x - cx;
  out[2] += z - cz;
  return out;
}

/** Banded symmetric positive-definite matrix (lower band), factorised in place as L·Lᵀ. */
class Band {
  a: Float64Array;
  constructor(public n: number, public bw: number) {
    this.a = new Float64Array(n * (bw + 1));
  }
  /** add v at (i, j) and (j, i) — only the lower band is stored */
  add(i: number, j: number, v: number) {
    if (j > i) this.a[j * (this.bw + 1) + (j - i)] += v;
    else this.a[i * (this.bw + 1) + (i - j)] += v;
  }
  get(i: number, j: number) {
    if (j > i) [i, j] = [j, i];
    return i - j > this.bw ? 0 : this.a[i * (this.bw + 1) + (i - j)];
  }
  factor() {
    const { n, bw, a } = this;
    const W = bw + 1;
    for (let i = 0; i < n; i++) {
      const j0 = Math.max(0, i - bw);
      for (let j = j0; j <= i; j++) {
        let sum = a[i * W + (i - j)];
        const k0 = Math.max(j0, j - bw);
        for (let k = k0; k < j; k++) sum -= a[i * W + (i - k)] * a[j * W + (j - k)];
        if (j === i) a[i * W] = Math.sqrt(Math.max(sum, 1e-12));
        else a[i * W + (i - j)] = sum / a[j * W];
      }
    }
  }
  solve(b: Float64Array) {
    const { n, bw, a } = this;
    const W = bw + 1;
    for (let i = 0; i < n; i++) {
      let s = b[i];
      for (let k = Math.max(0, i - bw); k < i; k++) s -= a[i * W + (i - k)] * b[k];
      b[i] = s / a[i * W];
    }
    for (let i = n - 1; i >= 0; i--) {
      let s = b[i];
      for (let k = i + 1; k <= Math.min(n - 1, i + bw); k++) s -= a[k * W + (k - i)] * b[k];
      b[i] = s / a[i * W];
    }
  }
}

/**
 * Static equilibrium by Newton's method on the sheet's energy
 *   E = Σ edges ks/2 (|e| − L)²  +  Σ bends 1/2α |p0 + p2 − 2p1|²  +  Σ ties T(d)  (+ a faint anchor when nothing holds it)
 * with T the force-limited strap (spring k up to `maxForce`, constant force beyond). The Hessian is banded (node-major
 * xyz on a grid), factorised directly; a backtracking line search keeps every step downhill.
 */
function solveLevel(sys: System, _input: BendInput, ties: BendTie[], iters: number, tol: number) {
  const { p, edges, rest, bends, bendAlpha, g, n } = sys;
  const fixed = new Uint8Array(n);
  for (let k = 0; k < n; k++) if (!g.active[k]) fixed[k] = 1;
  for (const pin of sys.pins) {
    fixed[pin.k] = 1;
    p[3 * pin.k] = pin.to[0];
    p[3 * pin.k + 1] = pin.to[1];
    p[3 * pin.k + 2] = pin.to[2];
  }
  const tw = ties.map((t) => patch(g, t.x, t.z));
  let wbMax = 0;
  for (let q = 0; q < bendAlpha.length; q++) wbMax = Math.max(wbMax, 1 / bendAlpha[q]);
  const kt = ties.reduce((m, t) => Math.max(m, t.stiffness), 0);
  const ks = 200 * Math.max(wbMax, kt, 1e-3); // edges: effectively inextensible
  const anchor = !sys.pins.length;
  const wa = anchor ? Math.max(wbMax, kt, 1e-3) * 1e-4 : 0;
  const anchorPos = Float64Array.from(p);
  // (nodes numbered across the sheet's short side: the matrix band — and the factorisation's cost — is set by it)
  const N = 3 * n;
  const across = g.nx > g.nz;
  const bw = 3 * (2 * (across ? g.nz : g.nx) + 2) + 2;
  const P = new Int32Array(N);
  for (let k = 0; k < n; k++) {
    const o = across ? (k % g.nx) * g.nz + Math.floor(k / g.nx) : k;
    for (let d = 0; d < 3; d++) P[3 * k + d] = 3 * o + d;
  }
  // contact with other parts: a stiff one-sided spring on each node's height (the sheet rests on what's under it)
  const { lo, hi } = sys;
  const kc = 100 * Math.max(wbMax, kt, 1e-3);

  const tieTerm = (ti: number, q: Float64Array) => {
    const t = ties[ti], { k, b } = tw[ti];
    const c = [0, 0, 0];
    for (let r = 0; r < k.length; r++) for (let d = 0; d < 3; d++) c[d] += b[r] * q[3 * k[r] + d];
    const dv = [c[0] - t.to[0], c[1] - t.to[1], c[2] - t.to[2]];
    const dist = Math.hypot(dv[0], dv[1], dv[2]) || 1e-12;
    const x = dist - t.gap, xm = t.maxForce / t.stiffness;
    const E = x <= 0 ? 0 : x < xm ? (t.stiffness * x * x) / 2 : t.maxForce * x - (t.maxForce * xm) / 2;
    const f = x <= 0 ? 0 : x < xm ? t.stiffness * x : t.maxForce; // dE/d dist
    return { E, f, dist, u: [dv[0] / dist, dv[1] / dist, dv[2] / dist], x, xm };
  };
  const energy = (q: Float64Array) => {
    let E = 0;
    for (let e = 0; e < rest.length; e++) {
      const a = edges[2 * e], b = edges[2 * e + 1];
      const L = Math.hypot(q[3 * b] - q[3 * a], q[3 * b + 1] - q[3 * a + 1], q[3 * b + 2] - q[3 * a + 2]);
      E += (ks / 2) * (L - rest[e]) ** 2;
    }
    for (let m = 0; m < bendAlpha.length; m++) {
      const a = bends[3 * m], c = bends[3 * m + 1], b = bends[3 * m + 2];
      let C2 = 0;
      for (let d = 0; d < 3; d++) C2 += (q[3 * a + d] + q[3 * b + d] - 2 * q[3 * c + d]) ** 2;
      E += C2 / (2 * bendAlpha[m]);
    }
    for (let ti = 0; ti < ties.length; ti++) E += tieTerm(ti, q).E;
    if (anchor) for (let i = 0; i < N; i++) E += (wa / 2) * (q[i] - anchorPos[i]) ** 2;
    if (lo && hi)
      for (let k = 0; k < n; k++) {
        if (fixed[k]) continue;
        const y = q[3 * k + 1];
        if (y < lo[k]) E += (kc / 2) * (lo[k] - y) ** 2;
        else if (y > hi[k]) E += (kc / 2) * (y - hi[k]) ** 2;
      }
    return E;
  };

  const grad = new Float64Array(N);
  let it = 0;
  let E0 = energy(p);
  for (; it < iters; it++) {
    grad.fill(0);
    const H = new Band(N, bw);
    const Hadd = (i: number, j: number, v: number) => H.add(P[i], P[j], v);
    // edges
    for (let e = 0; e < rest.length; e++) {
      const a = edges[2 * e], b = edges[2 * e + 1];
      const dv = [p[3 * b] - p[3 * a], p[3 * b + 1] - p[3 * a + 1], p[3 * b + 2] - p[3 * a + 2]];
      const L = Math.hypot(dv[0], dv[1], dv[2]) || 1e-12;
      const u = [dv[0] / L, dv[1] / L, dv[2] / L];
      const f = ks * (L - rest[e]);
      for (let d = 0; d < 3; d++) {
        grad[3 * b + d] += f * u[d];
        grad[3 * a + d] -= f * u[d];
      }
      const s = ks * Math.max(0, 1 - rest[e] / L);
      for (let d = 0; d < 3; d++)
        for (let d2 = 0; d2 <= d; d2++) {
          const h = ks * u[d] * u[d2] + (d === d2 ? s : 0) - s * u[d] * u[d2];
          Hadd(3 * a + d, 3 * a + d2, h);
          Hadd(3 * b + d, 3 * b + d2, h);
          Hadd(3 * a + d, 3 * b + d2, -h);
          if (d !== d2) Hadd(3 * a + d2, 3 * b + d, -h);
        }
    }
    // bends (quadratic: constant Hessian)
    for (let m = 0; m < bendAlpha.length; m++) {
      const id = [bends[3 * m], bends[3 * m + 1], bends[3 * m + 2]], c = [1, -2, 1], wb = 1 / bendAlpha[m];
      for (let d = 0; d < 3; d++) {
        const C = p[3 * id[0] + d] + p[3 * id[2] + d] - 2 * p[3 * id[1] + d];
        for (let r = 0; r < 3; r++) grad[3 * id[r] + d] += wb * c[r] * C;
        for (let r = 0; r < 3; r++) for (let r2 = 0; r2 <= r; r2++) Hadd(3 * id[r] + d, 3 * id[r2] + d, wb * c[r] * c[r2] * (r === r2 ? 1 : 1));
      }
    }
    // ties
    for (let ti = 0; ti < ties.length; ti++) {
      const { k, b } = tw[ti];
      const T = tieTerm(ti, p);
      if (T.x <= 0) continue;
      for (let r = 0; r < k.length; r++) for (let d = 0; d < 3; d++) grad[3 * k[r] + d] += T.f * b[r] * T.u[d];
      // d²E/dc²: spring: k uuᵀ + (f/d)(I − uuᵀ); constant force: (f/d)(I − uuᵀ)
      const kk = T.x < T.xm ? ties[ti].stiffness : 0, s = T.f / T.dist;
      for (let r = 0; r < k.length; r++)
        for (let r2 = 0; r2 < k.length; r2++)
          for (let d = 0; d < 3; d++)
            for (let d2 = 0; d2 < 3; d2++) {
              const i = 3 * k[r] + d, j = 3 * k[r2] + d2;
              if (j > i) continue; // lower triangle once
              const h = b[r] * b[r2] * (kk * T.u[d] * T.u[d2] + (d === d2 ? s : 0) - s * T.u[d] * T.u[d2]);
              Hadd(i, j, h);
            }
    }
    if (anchor) for (let i = 0; i < N; i++) grad[i] += wa * (p[i] - anchorPos[i]);
    if (lo && hi)
      for (let k = 0; k < n; k++) {
        if (fixed[k]) continue;
        const y = p[3 * k + 1];
        const d = y < lo[k] ? y - lo[k] : y > hi[k] ? y - hi[k] : 0;
        if (!d) continue;
        grad[3 * k + 1] += kc * d;
        Hadd(3 * k + 1, 3 * k + 1, kc);
      }
    // fixed DOFs: identity rows, zero gradient
    let gmax = 0;
    const scaleDiag = ks * 1e-9 + 1e-9; // tiny regularisation
    for (let k = 0; k < n; k++)
      for (let d = 0; d < 3; d++) {
        const i = 3 * k + d;
        const pi = P[i];
        if (fixed[k]) {
          grad[i] = 0;
          for (let j = Math.max(0, pi - bw); j <= Math.min(N - 1, pi + bw); j++) if (j !== pi) H.a[Math.max(pi, j) * (bw + 1) + Math.abs(pi - j)] = 0;
          H.a[pi * (bw + 1)] = 1;
        } else {
          H.a[pi * (bw + 1)] += scaleDiag + wa;
          gmax = Math.max(gmax, Math.abs(grad[i]));
        }
      }
    if (gmax < tol) break;
    H.factor();
    const rhs = new Float64Array(N);
    for (let i = 0; i < N; i++) rhs[P[i]] = -grad[i];
    H.solve(rhs);
    const step = new Float64Array(N);
    for (let i = 0; i < N; i++) step[i] = rhs[P[i]];
    // backtracking line search
    let alpha = 1;
    const trial = new Float64Array(N);
    let E1 = E0;
    for (let ls = 0; ls < 30; ls++) {
      for (let i = 0; i < N; i++) trial[i] = p[i] + alpha * step[i];
      E1 = energy(trial);
      if (E1 <= E0 + 1e-12 * Math.abs(E0)) break;
      alpha *= 0.5;
    }
    if (E1 > E0) break; // no progress possible
    p.set(trial);
    const dE = E0 - E1;
    E0 = E1;
    if (dE < 1e-9 * Math.max(1, Math.abs(E0)) && alpha === 1) break;
  }
  // what's left of a contact spring's give (a fraction of a mm): the sheet sits on the part, not in it
  if (lo && hi)
    for (let k = 0; k < n; k++) {
      if (fixed[k]) continue;
      if (p[3 * k + 1] < lo[k]) p[3 * k + 1] = lo[k];
      else if (p[3 * k + 1] > hi[k]) p[3 * k + 1] = hi[k];
    }
  const tieF = Float64Array.from(ties, (_t, ti) => -tieTerm(ti, p).f);
  return { it, tieLam: tieF };
}

/** Fill nodes off the sheet with their neighbours' displacement (so any point on the sheet samples cleanly). */
function extrapolate(sys: System, rest: Float64Array) {
  const { g, p } = sys;
  const known = Uint8Array.from(g.active);
  for (let pass = 0; pass < g.nx + g.nz; pass++) {
    let changed = false;
    const add: [number, number[]][] = [];
    for (let j = 0; j < g.nz; j++)
      for (let i = 0; i < g.nx; i++) {
        const k = j * g.nx + i;
        if (known[k]) continue;
        const d = [0, 0, 0];
        let c = 0;
        for (const [di, dj] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ]) {
          const ii = i + di, jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= g.nx || jj >= g.nz) continue;
          const kk = jj * g.nx + ii;
          if (!known[kk]) continue;
          // neighbour's position + this node's rest offset from it, rotated like the neighbour's row (approx: carried)
          for (let a = 0; a < 3; a++) d[a] += p[3 * kk + a] - rest[3 * kk + a];
          c++;
        }
        if (c) add.push([k, d.map((x) => x / c)]);
      }
    for (const [k, d] of add) {
      for (let a = 0; a < 3; a++) p[3 * k + a] = rest[3 * k + a] + d[a];
      known[k] = 1;
      changed = true;
    }
    if (!changed) break;
  }
}

function sampleInto(sys: System, f: BendField) {
  for (let k = 0; k < sys.n; k++) {
    const x = sys.g.x0 + (k % sys.g.nx) * sys.g.h, z = sys.g.z0 + Math.floor(k / sys.g.nx) * sys.g.h;
    const q = fieldPoint(f, x, z);
    sys.p[3 * k] = q[0];
    sys.p[3 * k + 1] = q[1];
    sys.p[3 * k + 2] = q[2];
  }
}

const toField = (sys: System, t: number, tieInfo: { gap: number; force: number }[], iterations: number): BendField => {
  let maxK = 0;
  const { bends, p } = sys;
  for (let q = 0; q < bends.length / 3; q++) {
    const a = bends[3 * q], m = bends[3 * q + 1], b = bends[3 * q + 2];
    const L2 = (p[3 * a] - p[3 * b]) ** 2 + (p[3 * a + 1] - p[3 * b + 1]) ** 2 + (p[3 * a + 2] - p[3 * b + 2]) ** 2;
    const c = Math.hypot(p[3 * a] + p[3 * b] - 2 * p[3 * m], p[3 * a + 1] + p[3 * b + 1] - 2 * p[3 * m + 1], p[3 * a + 2] + p[3 * b + 2] - 2 * p[3 * m + 2]);
    maxK = Math.max(maxK, (4 * c) / Math.max(1e-9, L2));
  }
  return { x0: sys.g.x0, z0: sys.g.z0, h: sys.g.h, nx: sys.g.nx, nz: sys.g.nz, p: Float32Array.from(sys.p), t, ties: tieInfo, maxCurvature: maxK, iterations, flat: maxK < 1e-5 };
};

/** Default finest node spacing: ~30 nodes along the longer side, 4–20 mm. */
export function defaultSpacing(regions: PlateRegion[]) {
  const xs = regions.flatMap((r) => r.outer.map((p) => p[0])), ys = regions.flatMap((r) => r.outer.map((p) => p[1]));
  const L = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  return Math.min(25, Math.max(4, L / 20));
}

/** The flat sheet (no constraints). */
export function flatField(regions: PlateRegion[], t: number, h = defaultSpacing(regions)): BendField {
  const reg = regionsPlate(regions);
  const g = makeGrid(reg, h);
  const sys = build(reg, g, 1, t);
  return toField(sys, t, [], 0);
}

export function solveBend(input: BendInput): BendField {
  const reg = regionsPlate(input.regions);
  const hFine = input.h ?? defaultSpacing(input.regions);
  if (!input.clamps.length && !input.ties.length) return flatField(input.regions, input.t, hFine);
  // coarse → fine
  const xs = reg.flatMap((r) => r.outer.map((p) => p[0])), zs = reg.flatMap((r) => r.outer.map((p) => p[1]));
  const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs));
  const warmOk = !!input.warm && Math.abs(input.warm.h - hFine) < 1e-9;
  const levels = warmOk ? [hFine] : [hFine * 4, hFine * 2, hFine].filter((h, i, a) => i === a.length - 1 || span / h >= 4);
  let prev: BendField | null = warmOk ? input.warm! : null;
  let total = 0;
  let last: { sys: System; lam: Float64Array } | null = null;
  for (let li = 0; li < levels.length; li++) {
    const h = levels[li];
    const g = makeGrid(reg, h);
    const sys = build(reg, g, input.D, input.t);
    const rest = Float64Array.from(sys.p);
    if (prev) sampleInto(sys, prev);
    for (let k = 0; k < sys.n; k++) {
      if (!g.active[k]) continue;
      for (const c of input.clamps) {
        const to = c.target(rest[3 * k], rest[3 * k + 2]);
        if (to) {
          sys.pins.push({ k, to });
          break;
        }
      }
    }
    if (input.contact) {
      sys.lo = new Float64Array(sys.n).fill(-Infinity);
      sys.hi = new Float64Array(sys.n).fill(Infinity);
      for (let k = 0; k < sys.n; k++) {
        if (!g.active[k]) continue;
        const [a, b] = input.contact(rest[3 * k], rest[3 * k + 2], h);
        // (squeezed between two parts: stay where it is)
        if (a > b) continue;
        sys.lo[k] = a;
        sys.hi[k] = b;
      }
    }
    const fine = li === levels.length - 1;
    const r = solveLevel(sys, input, input.ties, fine ? 60 : 30, fine ? 1e-4 : 1e-2);
    total += r.it;
    extrapolate(sys, rest);
    prev = toField(sys, input.t, [], total);
    last = { sys, lam: r.tieLam };
  }
  // report each tie: how far from closed, and how hard it pulls
  const f = prev!;
  f.ties = input.ties.map((t, i) => {
    const q = fieldPoint(f, t.x, t.z);
    const d = Math.hypot(q[0] - t.to[0], q[1] - t.to[1], q[2] - t.to[2]);
    return { gap: Math.max(0, d - t.gap), force: -(last?.lam[i] ?? 0) };
  });
  f.iterations = total;
  return f;
}

// ---------------------------------------------------------------- reading the bent sheet

/** Per-node tangents and normals (central differences), cached on the field: blended between nodes they give a
 * smooth normal, so the sheet's faces (offset ±t/2 along it) never fold at grid-cell boundaries. */
const nodeFrames = new WeakMap<BendField, Float32Array>();
function frames(f: BendField) {
  let fr = nodeFrames.get(f);
  if (fr) return fr;
  fr = new Float32Array(f.nx * f.nz * 9);
  const P = (i: number, j: number) => {
    i = Math.max(0, Math.min(f.nx - 1, i));
    j = Math.max(0, Math.min(f.nz - 1, j));
    const k = 3 * (j * f.nx + i);
    return [f.p[k], f.p[k + 1], f.p[k + 2]];
  };
  for (let j = 0; j < f.nz; j++)
    for (let i = 0; i < f.nx; i++) {
      const a = P(i + 1, j), b = P(i - 1, j), c = P(i, j + 1), d = P(i, j - 1);
      const tx = norm([a[0] - b[0], a[1] - b[1], a[2] - b[2]]);
      const tz = norm([c[0] - d[0], c[1] - d[1], c[2] - d[2]]);
      const n = norm([tz[1] * tx[2] - tz[2] * tx[1], tz[2] * tx[0] - tz[0] * tx[2], tz[0] * tx[1] - tz[1] * tx[0]]);
      fr.set([...tx, ...tz, ...n], 9 * (j * f.nx + i));
    }
  nodeFrames.set(f, fr);
  return fr;
}

/** Mid-surface frame at rest point (x, z): position, and tangents along x / z and the normal (unit). */
export function fieldFrame(f: BendField, x: number, z: number) {
  const p = fieldPoint(f, x, z);
  const fr = frames(f);
  const fi = Math.min(f.nx - 1.000001, Math.max(0, (x - f.x0) / f.h)), fj = Math.min(f.nz - 1.000001, Math.max(0, (z - f.z0) / f.h));
  const i = Math.floor(fi), j = Math.floor(fj);
  const u = fi - i, v = fj - j;
  const acc = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const [ci, cj, w] of [
    [i, j, (1 - u) * (1 - v)],
    [i + 1, j, u * (1 - v)],
    [i, j + 1, (1 - u) * v],
    [i + 1, j + 1, u * v],
  ]) {
    const k = 9 * (cj * f.nx + ci);
    for (let q = 0; q < 9; q++) acc[q] += w * fr[k + q];
  }
  return { p, tx: norm(acc.slice(0, 3)), tz: norm(acc.slice(3, 6)), n: norm(acc.slice(6, 9)) };
}
const norm = (v: number[]): [number, number, number] => {
  const L = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / L, v[1] / L, v[2] / L];
};

/** Where a point of the flat plate (plate frame, y between 0 and t) is on the bent sheet. */
export function bendPoint(f: BendField, x: number, y: number, z: number): [number, number, number] {
  const { p, n } = fieldFrame(f, x, z);
  const off = y - f.t / 2;
  return [p[0] + n[0] * off, p[1] + n[1] * off, p[2] + n[2] * off];
}
