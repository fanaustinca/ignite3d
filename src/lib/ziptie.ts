// Zip ties: tie any two holes together (Ziptie tool). The part of the first hole is pulled toward the second:
//   • a loose part moves (and turns, when it is tied in two or more places) so its holes come up to the others —
//     tie a channel in two places and it sits slanted between them
//   • a part screwed on through one hole (or several on one axis) can only swing about that screw
//   • a part screwed on in two or more places stays put: a zip tie is never stronger than screws — it just runs taut
//   • a polyurethane plate bends instead (the plate solver pulls its hole with the strap's limited force)
//   • it never pushes a part into another: the move stops where they would touch
import { CatmullRomCurve3, Quaternion, TubeGeometry, Vector3 } from 'three';
import type { CatalogPart, PlacedInstance, Quat, Vec3 } from '../types/cad';
import { q4, toQuat, toVec3, v3, worldSnaps, type WorldSnap } from './snap';
import { isChainSku } from './chain';
import { isGameElement } from './gameElements';

export const ZIPTIE_SKU = 'ZT-100';
/** what the last tie's settling did (Robot Check / tests read it) */
export const lastTieDebug: Record<string, unknown> = {};
/** longest hole-to-hole span one 100 mm tie can close around (mm) */
export const TIE_REACH = 28;

export const ZIPTIE_PART: CatalogPart = {
  sku: ZIPTIE_SKU,
  name: 'Zip Tie (100 mm, 2.5 mm wide, black nylon 66, 18 lb)',
  category: 'Fasteners & Spacers',
  series: 'Zip Ties',
  massGrams: 0.25,
  priceUsd: 0.04,
  pack: 100,
  snapPoints: [],
  dimensions: [2.5, 1.1, 30],
  procedural: {
    solids: [
      {
        outline: { kind: 'poly', pts: [[-1.25, -15], [1.25, -15], [1.25, 15], [-1.25, 15]] },
        frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, -1] },
        depth: 1.1,
        color: '#1b1c1f',
      },
      {
        outline: { kind: 'poly', pts: [[-2.5, 13], [2.5, 13], [2.5, 19], [-2.5, 19]] },
        frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, -1] },
        depth: 4,
        color: '#1b1c1f',
      },
    ],
  },
  ziptie: true,
  tags: ['zip tie', 'ziptie', 'cable tie', 'tie wrap'],
};

const isHardware = (sku: string) => /^28(00|02|10|11|12)-/.test(sku) || sku.startsWith('LOCKNUT');
const solidPart = (sku: string) => !isHardware(sku) && !isChainSku(sku) && !sku.startsWith('ZT-') && !isGameElement(sku);

export type HoleRef = [string, string];

/** Both faces of a hole (the clicked face first). */
export function holeFaces(inst: PlacedInstance, part: CatalogPart, snapId: string): WorldSnap[] {
  const all = worldSnaps(inst, part);
  const s = all.find((x) => x.snap.id === snapId);
  if (!s) return [];
  const other = s.snap.holeId ? all.filter((x) => x.snap.holeId === s.snap.holeId && x.snap.id !== snapId) : [];
  return [s, ...other];
}

/** The face of each hole that ends up against the other (most opposed normals, then the closest). */
export function facingPair(A: WorldSnap[], B: WorldSnap[]) {
  let best: { a: WorldSnap; b: WorldSnap; score: number } | null = null;
  for (const a of A)
    for (const b of B) {
      const score = a.normal.dot(b.normal) * 1000 + a.pos.distanceTo(b.pos);
      if (!best || score < best.score) best = { a, b, score };
    }
  return best;
}

export interface TiePlan {
  ok: boolean;
  reason?: string;
  /** new poses of the parts that move */
  moves: Record<string, { position: Vec3; quaternion: Quat }>;
  /** how the part could move: 'free' | 'hinge' (about one screw axis) | 'fixed' (screwed down) | 'bends' (plate) */
  mode: 'free' | 'hinge' | 'fixed' | 'bends';
  /** the move stopped short where parts would collide (0 … 1 of the way) */
  stoppedAt: number;
  /** remaining distance across each tie (mm), new tie last */
  gaps: number[];
}

/** Parts that move with `id`: its group, and screws / nuts that ride only on those parts. */
export function movingBody(instances: PlacedInstance[], catalog: Record<string, CatalogPart>, id: string): Set<string> {
  const me = instances.find((i) => i.instanceId === id);
  if (!me) return new Set();
  const body = new Set(instances.filter((i) => i.instanceId === id || (me.groupId && i.groupId === me.groupId)).map((i) => i.instanceId));
  // hardware through those parts' holes and nothing else's
  const solidSnaps = (pred: (i: PlacedInstance) => boolean) => instances.filter((i) => pred(i) && solidPart(i.sku) && catalog[i.sku]).flatMap((i) => worldSnaps(i, catalog[i.sku]));
  const inBody = solidSnaps((i) => body.has(i.instanceId));
  const outBody = solidSnaps((i) => !body.has(i.instanceId));
  for (const h of instances) {
    if (!isHardware(h.sku) || body.has(h.instanceId)) continue;
    const o = v3(h.position), d = new Vector3(0, 1, 0).applyQuaternion(q4(h.quaternion)).normalize();
    const onAxis = (s: WorldSnap) => Math.abs(s.normal.dot(d)) > 0.98 && s.pos.clone().sub(o).cross(d).length() < 1 && Math.abs(s.pos.clone().sub(o).dot(d)) < 60;
    if (inBody.some(onAxis) && !outBody.some(onAxis)) body.add(h.instanceId);
  }
  return body;
}

/**
 * Screw axes joining the body to the rest: hole faces that meet (coincident, opposed) with a screw or nut on that
 * axis. Holes that merely line up hold nothing; plates bend, so they don't hold either.
 */
export function anchorAxes(instances: PlacedInstance[], catalog: Record<string, CatalogPart>, body: Set<string>) {
  const hw = instances.filter((i) => isHardware(i.sku) && !i.hidden).map((i) => ({ o: v3(i.position), d: new Vector3(0, 1, 0).applyQuaternion(q4(i.quaternion)).normalize() }));
  const screwed = (p: Vector3, n: Vector3) => hw.some((h) => Math.abs(h.d.dot(n)) > 0.98 && p.clone().sub(h.o).cross(h.d).length() < 1 && Math.abs(p.clone().sub(h.o).dot(h.d)) < 80);
  const inBody = instances.filter((i) => body.has(i.instanceId) && solidPart(i.sku) && catalog[i.sku]).flatMap((i) => worldSnaps(i, catalog[i.sku]).filter((s) => !s.snap.male));
  const out = instances.filter((i) => !body.has(i.instanceId) && !i.hidden && solidPart(i.sku) && catalog[i.sku] && !catalog[i.sku].plate).flatMap((i) => worldSnaps(i, catalog[i.sku]).filter((s) => !s.snap.male));
  const axes: { o: Vector3; d: Vector3 }[] = [];
  for (const a of inBody)
    for (const b of out) {
      if (a.pos.distanceToSquared(b.pos) > 1 || a.normal.dot(b.normal) > -0.98 || !screwed(a.pos, a.normal)) continue;
      if (!axes.some((x) => Math.abs(x.d.dot(a.normal)) > 0.99 && a.pos.clone().sub(x.o).cross(x.d).length() < 1)) axes.push({ o: a.pos.clone(), d: a.normal.clone() });
    }
  return axes;
}

/** Rigid fit: rotation + translation taking points a onto b (Horn's quaternion method). */
export function rigidFit(a: Vector3[], b: Vector3[]): { q: Quaternion; t: Vector3 } {
  const n = a.length;
  const ca = a.reduce((s, p) => s.add(p), new Vector3()).multiplyScalar(1 / n);
  const cb = b.reduce((s, p) => s.add(p), new Vector3()).multiplyScalar(1 / n);
  if (n === 1) return { q: new Quaternion(), t: cb.clone().sub(ca) };
  if (n === 2) {
    const da = a[1].clone().sub(a[0]), db = b[1].clone().sub(b[0]);
    const q = da.lengthSq() > 1e-9 && db.lengthSq() > 1e-9 ? new Quaternion().setFromUnitVectors(da.normalize(), db.normalize()) : new Quaternion();
    return { q, t: cb.clone().sub(ca.clone().applyQuaternion(q)) };
  }
  const S = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let k = 0; k < n; k++) {
    const p = a[k].clone().sub(ca), r = b[k].clone().sub(cb);
    const P = [p.x, p.y, p.z], R = [r.x, r.y, r.z];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) S[i * 3 + j] += P[i] * R[j];
  }
  const [Sxx, Sxy, Sxz, Syx, Syy, Syz, Szx, Szy, Szz] = S;
  const N = [
    [Sxx + Syy + Szz, Syz - Szy, Szx - Sxz, Sxy - Syx],
    [Syz - Szy, Sxx - Syy - Szz, Sxy + Syx, Szx + Sxz],
    [Szx - Sxz, Sxy + Syx, -Sxx + Syy - Szz, Syz + Szy],
    [Sxy - Syx, Szx + Sxz, Syz + Szy, -Sxx - Syy + Szz],
  ];
  // largest eigenvector by power iteration on N + cI (shifted positive)
  const c = Math.abs(Sxx) + Math.abs(Syy) + Math.abs(Szz) + Math.abs(Sxy) + Math.abs(Sxz) + Math.abs(Syx) + Math.abs(Syz) + Math.abs(Szx) + Math.abs(Szy) + 1e-9;
  let v = [1, 0, 0, 0];
  for (let it = 0; it < 200; it++) {
    const w = N.map((row, i) => row.reduce((s, x, j) => s + x * v[j], 0) + c * v[i]);
    const L = Math.hypot(...w) || 1;
    v = w.map((x) => x / L);
  }
  const q = new Quaternion(v[1], v[2], v[3], v[0]).normalize();
  return { q, t: cb.clone().sub(ca.clone().applyQuaternion(q)) };
}

/** Best angle about an axis (through o, along d) taking points a toward b. */
export function hingeFit(a: Vector3[], b: Vector3[], o: Vector3, d: Vector3) {
  let s = 0, c = 0;
  for (let k = 0; k < a.length; k++) {
    const p = a[k].clone().sub(o), r = b[k].clone().sub(o);
    p.addScaledVector(d, -p.dot(d));
    r.addScaledVector(d, -r.dot(d));
    s += d.dot(p.clone().cross(r));
    c += p.dot(r);
  }
  return Math.atan2(s, c);
}

/**
 * Plan a zip tie from hole `a` (its part is pulled) to hole `b`. `collides(moves)` says whether the moved parts would
 * hit something they don't already touch.
 */
export function planZiptie(
  instances: PlacedInstance[],
  catalog: Record<string, CatalogPart>,
  a: HoleRef,
  b: HoleRef,
  collides?: ((moves: Record<string, { position: Vec3; quaternion: Quat }>) => boolean | { point?: Vector3 } | null) & { exact?: (moves: Record<string, { position: Vec3; quaternion: Quat }>) => boolean },
): TiePlan {
  const none = (reason: string): TiePlan => ({ ok: false, reason, moves: {}, mode: 'fixed', stoppedAt: 0, gaps: [] });
  const byId = new Map(instances.map((i) => [i.instanceId, i]));
  const A = byId.get(a[0]), B = byId.get(b[0]);
  const pa = A && catalog[A.sku], pb = B && catalog[B.sku];
  if (!A || !B || !pa || !pb) return none('Pick two holes.');
  if (a[0] === b[0] && a[1] === b[1]) return none('Pick a second, different hole.');
  const fa = holeFaces(A, pa, a[1]), fb = holeFaces(B, pb, b[1]);
  if (!fa.length || !fb.length) return none('Pick two holes.');
  if (a[0] === b[0]) {
    if (!pa.plate) return none('Both holes are on the same part — tie it to another part.');
    // a plate tied to itself (rolled into a loop): the plate bends
    return { ok: true, moves: {}, mode: 'bends', stoppedAt: 1, gaps: [facingPair(fa, fb)!.a.pos.distanceTo(facingPair(fa, fb)!.b.pos)] };
  }
  const body = movingBody(instances, catalog, A.instanceId);
  if (body.has(B.instanceId)) return none('Both holes are on parts that move together (same group) — pick a hole on another part.');
  // every tie between the body and the rest (existing + the new one)
  const pairs: { a: Vector3; b: Vector3 }[] = [];
  for (const z of instances) {
    if (!z.tie) continue;
    for (const [m, o] of [
      [z.tie.a, z.tie.b],
      [z.tie.b, z.tie.a],
    ] as const) {
      if (!body.has(m[0]) || body.has(o[0])) continue;
      const mi = byId.get(m[0]), oi = byId.get(o[0]);
      const mp = mi && catalog[mi.sku], op = oi && catalog[oi.sku];
      if (!mi || !oi || !mp || !op) continue;
      const f = facingPair(holeFaces(mi, mp, m[1]), holeFaces(oi, op, o[1]));
      if (f) pairs.push({ a: f.a.pos, b: f.b.pos.clone().addScaledVector(f.b.normal, 0.2) });
    }
  }
  const fp = facingPair(fa, fb)!;
  pairs.push({ a: fp.a.pos, b: fp.b.pos.clone().addScaledVector(fp.b.normal, 0.2) });
  const gaps0 = pairs.map((p) => p.a.distanceTo(p.b));
  const axes = anchorAxes(instances, catalog, body);
  // a plate held by anything bends toward the tie; a loose one is moved first like any part
  if (pa.plate && axes.length) return { ok: true, moves: {}, mode: 'bends', stoppedAt: 1, gaps: gaps0 };
  let mode: TiePlan['mode'] = 'free';
  if (axes.length === 1) mode = 'hinge';
  else if (axes.length > 1) mode = 'fixed';
  if (mode === 'fixed') return { ok: true, moves: {}, mode, stoppedAt: 0, gaps: gaps0 };

  // ---- settle: pulled by the ties, blocked by whatever it would hit (moves in collision-checked steps; when a step is
  // blocked it swings about the contact or about a tie that's already closed, like a real part does)
  type Pose = { q: Quaternion; t: Vector3 };
  const apply = (P: Pose, x: Vector3) => x.clone().applyQuaternion(P.q).add(P.t);
  const err = (P: Pose) => pairs.reduce((e, p) => e + apply(P, p.a).distanceToSquared(p.b), 0);
  const centroid = pairs.reduce((acc, p) => acc.add(p.a), new Vector3()).multiplyScalar(1 / pairs.length);
  const movesOf = (P: Pose) => {
    const out: Record<string, { position: Vec3; quaternion: Quat }> = {};
    for (const id of body) {
      const i = byId.get(id)!;
      out[id] = { position: toVec3(apply(P, v3(i.position))), quaternion: toQuat(P.q.clone().multiply(q4(i.quaternion)).normalize()) };
    }
    return out;
  };
  // where it touched, in the part's own frame (so it follows the part as it moves)
  let contacts: Vector3[] = [];
  const hits = (P: Pose) => {
    if (!collides) return false;
    const r = collides(movesOf(P));
    if (r && typeof r === 'object' && r.point) {
      const local = r.point.clone().sub(P.t).applyQuaternion(P.q.clone().invert());
      contacts = [local, ...contacts.filter((c) => c.distanceTo(local) > 2)].slice(0, 3);
    }
    return !!r;
  };
  /** body sample points (its parts' origins + tie points) to measure how far a step moves it */
  const corners = (id: string) => {
    const i = byId.get(id)!;
    const pp = catalog[i.sku];
    const b = pp?.bounds ?? (pp?.dimensions ? [pp.dimensions.map((d) => -d / 2), pp.dimensions.map((d) => d / 2)] : null);
    if (!b) return [];
    const out: Vector3[] = [];
    for (const x of [b[0][0], b[1][0]]) for (const y of [b[0][1], b[1][1]]) for (const z of [b[0][2], b[1][2]]) out.push(new Vector3(x, y, z).applyQuaternion(q4(i.quaternion)).add(v3(i.position)));
    return out;
  };
  // (the parts' far corners too: a turn moves the ends of a long channel much more than its middle)
  const probes = [...[...body].flatMap((id) => [v3(byId.get(id)!.position), ...(isHardware(byId.get(id)!.sku) ? [] : corners(id))]), ...pairs.map((p) => p.a)];
  const lerpPose = (A: Pose, B: Pose, f: number): Pose => {
    const q = A.q.clone().slerp(B.q, f);
    const c = apply(A, centroid).lerp(apply(B, centroid), f);
    return { q, t: c.sub(centroid.clone().applyQuaternion(q)) };
  };
  /** is the whole way from A to B clear? (checked every 2 mm: a flange is 2.5 mm thick, and a bigger step could jump
   * right through it) */
  const clear = (A: Pose, B: Pose) => {
    const d = Math.max(...probes.map((x) => apply(A, x).distanceTo(apply(B, x))));
    const n = Math.min(60, Math.max(1, Math.ceil(d / 2)));
    for (let k = 1; k <= n; k++) if (hits(n === 1 ? B : lerpPose(A, B, k / n))) return false;
    return true;
  };
  const about = (P: Pose, o: Vector3, axis: Vector3, ang: number): Pose => {
    const r = new Quaternion().setFromAxisAngle(axis, ang);
    // x' = r (P(x) − o) + o
    return { q: r.clone().multiply(P.q).normalize(), t: P.t.clone().sub(o).applyQuaternion(r).add(o) };
  };

  for (const k of Object.keys(lastTieDebug)) delete lastTieDebug[k];
  let cur: Pose = { q: new Quaternion(), t: new Vector3() };
  const path: Pose[] = [cur];
  const e0 = err(cur);
  let goal: Pose;
  if (mode === 'free') {
    const f = rigidFit(
      pairs.map((p) => p.a),
      pairs.map((p) => p.b),
    );
    goal = { q: f.q, t: f.t };
  } else {
    const ax = axes[0];
    const ang = hingeFit(
      pairs.map((p) => p.a),
      pairs.map((p) => p.b),
      ax.o,
      ax.d,
    );
    goal = about(cur, ax.o, ax.d.clone().normalize(), ang);
  }
  const eGoal = err(goal);
  // (time-boxed: it settles in well under a second; whatever it reached by then is kept — every step was checked)
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const late = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0 > 2500;
  if (!collides || clear(cur, goal)) cur = goal;
  else
    for (let it = 0, step = 8; it < 200 && !late(); it++) {
      const e = err(cur);
      if (e - eGoal < 0.05 * pairs.length) break;
      const cands: Pose[] = [];
      for (const f of [0.5, 0.15]) cands.push(lerpPose(cur, goal, f));
      if (mode === 'free') {
        // local search: small slides along X / Y / Z and small turns about X / Y / Z, through the ties' middle, where it
        // touches, and about ties already closed — it slides along and tips over whatever it rests on, like a real part
        const piv: Vector3[] = [pairs.reduce((acc, p) => acc.add(apply(cur, p.a)), new Vector3()).multiplyScalar(1 / pairs.length)];
        for (const c of contacts) piv.push(apply(cur, c));
        for (const p of pairs) if (apply(cur, p.a).distanceTo(p.b) < 3) piv.push(p.b.clone());
        const axes3 = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)];
        for (const ax of axes3) for (const sg of [1, -1]) cands.push({ q: cur.q.clone(), t: cur.t.clone().addScaledVector(ax, sg * step) });
        for (const o of piv) {
          const R = Math.max(10, ...probes.map((x) => apply(cur, x).distanceTo(o)));
          for (const ax of axes3) for (const sg of [1, -1]) cands.push(about(cur, o, ax, (sg * step) / R));
        }
      } else {
        const ax = axes[0];
        const ang = hingeFit(pairs.map((x) => apply(cur, x.a)), pairs.map((x) => x.b), ax.o, ax.d.clone().normalize());
        cands.length = 0;
        for (const k of [1, 0.5, 0.25, 0.1, 0.03, 0.01]) cands.push(about(cur, ax.o, ax.d.clone().normalize(), ang * k));
      }
      // best first
      cands.sort((x, y) => err(x) - err(y));
      let next: Pose | null = null;
      for (const c of cands) {
        if (late()) break;
        if (err(c) >= e - 1e-3) continue;
        if (clear(cur, c)) {
          next = c;
          break;
        }
      }
      if (!next) {
        // nothing helps at this step size: finer
        if (mode === 'free' && step > 0.3) {
          step /= 2;
          continue;
        }
        lastTieDebug.stuck = { it, e: err(cur), contacts: contacts.length, step };
        break;
      }
      cur = next;
      path.push(cur);
    }
  if (cur === goal) path.push(goal);
  // the quick test can miss a shallow overlap: check where it ended exactly, and back off along the way if needed
  if (collides?.exact && path.length > 1) {
    let k = path.length - 1;
    while (k > 0 && collides.exact(movesOf(path[k]))) k--;
    lastTieDebug.backoff = path.length - 1 - k;
    if (k < path.length - 1 && k >= 0) {
      // (between the last clear pose and the first that overlaps: the closest clear one)
      let lo = path[k], hi = path[k + 1];
      for (let i = 0; i < 6; i++) {
        const mid = lerpPose(lo, hi, 0.5);
        if (collides.exact(movesOf(mid))) hi = mid;
        else lo = mid;
      }
      cur = lo;
    }
  }
  const eEnd = err(cur);
  Object.assign(lastTieDebug, { mode, e0, eGoal, eEnd, steps: path.length, ms: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0 });
  const moved = Math.max(...probes.map((x) => apply(cur, x).distanceTo(x))) > 1e-3 || cur.q.angleTo(new Quaternion()) > 1e-6;
  const stoppedAt = e0 - eGoal < 1e-9 ? 1 : Math.max(0, Math.min(1, (e0 - eEnd) / (e0 - eGoal)));
  return { ok: true, moves: moved ? movesOf(cur) : {}, mode, stoppedAt: eEnd - eGoal < 0.05 * pairs.length ? 1 : stoppedAt, gaps: pairs.map((p) => apply(cur, p.a).distanceTo(p.b)) };
}

/** A new zip tie instance between two holes. */
export function tieInstance(instanceId: string, a: HoleRef, b: HoleRef, at: Vector3): PlacedInstance {
  return { instanceId, sku: ZIPTIE_SKU, position: toVec3(at), quaternion: [0, 0, 0, 1], hidden: false, ghosted: false, tie: { a, b } };
}

/** Where a tie runs right now: both holes (both faces of each), or null when a part / hole is gone. */
export function tiePath(tie: PlacedInstance, byId: Map<string, PlacedInstance>, catalog: Record<string, CatalogPart>) {
  if (!tie.tie) return null;
  const ends = [tie.tie.a, tie.tie.b].map(([id, snap]) => {
    const i = byId.get(id);
    const p = i && catalog[i.sku];
    return i && p ? holeFaces(i, p, snap) : [];
  });
  if (!ends[0].length || !ends[1].length) return null;
  const f = facingPair(ends[0], ends[1])!;
  const far = (faces: WorldSnap[], near: WorldSnap) => faces.find((x) => x !== near) ?? null;
  return { a: f.a, b: f.b, aFar: far(ends[0], f.a), bFar: far(ends[1], f.b), span: f.a.pos.distanceTo(f.b.pos) };
}

/** Ties that lost a part: drop them (when parts are deleted). */
export function pruneTies(instances: PlacedInstance[]) {
  const ids = new Set(instances.map((i) => i.instanceId));
  return instances.some((i) => i.tie && (!ids.has(i.tie.a[0]) || !ids.has(i.tie.b[0]))) ? instances.filter((i) => !i.tie || (ids.has(i.tie.a[0]) && ids.has(i.tie.b[0]))) : instances;
}

/** Copies of ties whose both parts were copied (idMap old -> new); ties to parts that weren't copied are left out. */
export function remapTies(copies: PlacedInstance[], idMap: Map<string, string>) {
  return copies.flatMap((c) => {
    if (!c.tie) return [c];
    const a = idMap.get(c.tie.a[0]), b = idMap.get(c.tie.b[0]);
    if (!a || !b) return [];
    return [{ ...c, tie: { a: [a, c.tie.a[1]] as HoleRef, b: [b, c.tie.b[1]] as HoleRef } }];
  });
}

// ---------------------------------------------------------------- collisions (set by services/robotCheck: meshes)

type Collider = (instances: PlacedInstance[], catalog: Record<string, CatalogPart>) => (((moves: Record<string, { position: Vec3; quaternion: Quat }>) => boolean | { point?: Vector3 } | null) & { exact?: (moves: Record<string, { position: Vec3; quaternion: Quat }>) => boolean }) | undefined;
let colliderFactory: Collider | null = null;
export function setTieColliderFactory(f: Collider) {
  colliderFactory = f;
}
/** "Would these moves make parts collide that don't now?" for the scene, when meshes are available. */
export const tieCollider: Collider = (instances, catalog) => colliderFactory?.(instances, catalog);

/** The strap: looped through both holes (along each hole's axis), bulging out between them (world mm). */
export function tieGeometry(path: NonNullable<ReturnType<typeof tiePath>>) {
  const { a, b, aFar, bFar } = path;
  const thru = (near: WorldSnap, far: WorldSnap | null) => {
    const n = near.normal.clone();
    const farPos = far ? far.pos.clone() : near.pos.clone().addScaledVector(n, -3);
    return { inP: near.pos.clone().addScaledVector(n, 1.2), outP: farPos.addScaledVector(n, -1.2) };
  };
  const A = thru(a, aFar), B = thru(b, bFar);
  const span = A.inP.distanceTo(B.inP);
  const mid = A.inP.clone().add(B.inP).multiplyScalar(0.5);
  const side = a.normal.clone().sub(b.normal).normalize();
  const bulge = side.lengthSq() > 0.1 ? side : new Vector3(0, 1, 0);
  const back = A.outP.clone().add(B.outP).multiplyScalar(0.5).addScaledVector(bulge, -Math.max(3, span * 0.18));
  const curve = new CatmullRomCurve3([A.outP, A.inP, mid.clone().addScaledVector(bulge, Math.max(1.5, span * 0.12)), B.inP, B.outP, back], true, 'centripetal');
  return new TubeGeometry(curve, Math.max(24, Math.round(span * 1.5)), 0.75, 6, true);
}
