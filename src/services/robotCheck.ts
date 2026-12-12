// Robot Check: collision detection (live, incremental) + structure & stability report.
import { create } from 'zustand';
import { Vector3 } from 'three';
import type { CatalogPart, PlacedInstance, Quat, Vec3 } from '../types/cad';
import { useCadStore } from '../store/useCadStore';
import { fetchGlbVisual, peekVisual, rigVisual, visualTriangles, type PartVisual } from './assetLoader';
import { ensureAllSnaps } from './visuals';
import { findCollisions, type Collision } from '../lib/analysis/collide';
import { analyzeStructure, type StrengthReport } from '../lib/analysis/strength';
import { setToothPlaneSource, toothPlaneFromMesh } from '../lib/chain';
import { spinCentreLocal } from '../lib/drive/partInfo';
import { plateShape } from '../lib/plate/registry';
import { plateMesh } from '../lib/plate/mesh';
import type { BendField } from '../lib/plate/bend';
import { buildCollider, checkPair, quickOverlap } from '../lib/analysis/collide';
import { setTieColliderFactory } from '../lib/ziptie';
import { setPlateTriangleSource } from '../lib/plate/state';
import { isChainSku } from '../lib/chain';

export interface CheckState {
  open: boolean;
  /** Collision detection on (checked live while building). Off = no collision checks, highlights or toasts. */
  live: boolean;
  /** Tip-over stability check + floor overlay on. */
  stability: boolean;
  running: boolean;
  progress: number;
  collisions: Collision[];
  /** Collisions are from the current build (live check ran after the last edit). */
  collisionsFresh: boolean;
  report: StrengthReport | null;
  reportStale: boolean;
  /** Issue / collision the user is pointing at (ids highlighted in the viewport). */
  focus: string[] | null;
  set: (p: Partial<CheckState>) => void;
}

const LIVE_KEY = 'ignite3d-live-collisions';
const STAB_KEY = 'ignite3d-stability-check';
const flag = (k: string) => {
  try {
    return localStorage.getItem(k) !== '0';
  } catch {
    return true;
  }
};
const liveDefault = flag(LIVE_KEY);
const save = (k: string, on: boolean) => {
  try {
    localStorage.setItem(k, on ? '1' : '0');
  } catch {
    /* ignore */
  }
};

export const useCheckStore = create<CheckState>()((set) => ({
  open: false,
  live: liveDefault,
  stability: flag(STAB_KEY),
  running: false,
  progress: 0,
  collisions: [],
  collisionsFresh: true,
  report: null,
  reportStale: true,
  focus: null,
  set: (p) => {
    if (p.live !== undefined) save(LIVE_KEY, p.live);
    if (p.stability !== undefined) save(STAB_KEY, p.stability);
    set(p);
  },
}));

// ---------------------------------------------------------------- meshes

const tris = new WeakMap<PartVisual, Float32Array>();
/** Best mesh available right now: the real goBILDA mesh when loaded, else the procedural model. */
// chains run on the sprocket's teeth, found from its mesh (real meshes only: the procedural stand-in is symmetric)
setToothPlaneSource((part, axis) => {
  const v = peekVisual(part.sku);
  if (!v || v.source === 'procedural') return null;
  return toothPlaneFromMesh(meshOf(part).triangles, axis, spinCentreLocal(part, axis));
});

const bentTris = new WeakMap<BendField, Float32Array>();
/** Best mesh available right now (a bent plate: its mesh as bent for that copy). */
export function meshOf(part: CatalogPart, inst?: Pick<PlacedInstance, 'instanceId'>) {
  if (part.plate && inst) {
    const sh = plateShape(inst.instanceId);
    if (sh && !sh.field.flat) {
      let t = bentTris.get(sh.field);
      if (!t) {
        t = plateMesh(part, sh.field).position;
        bentTris.set(sh.field, t);
      }
      return { triangles: t };
    }
  }
  const v = rigVisual(part);
  let t = tris.get(v);
  if (!t) {
    t = visualTriangles(v);
    tris.set(v, t);
  }
  return { triangles: t };
}

/**
 * The catalogue with every uploaded part's true extent taken from its mesh. A custom part only records its size, so
 * it was taken to be centred on its origin; an STL drawn from a corner then sat somewhere else entirely in Live Test
 * (left out as "not touching the robot", or welded to the wrong part), and balls went straight through it.
 */
export function withMeshBounds(catalog: Record<string, CatalogPart>): Record<string, CatalogPart> {
  let out = catalog;
  for (const [sku, p] of Object.entries(catalog)) {
    if (!p.isCustom) continue;
    const v = peekVisual(sku);
    if (!v || v.source === 'procedural' || !v.bounds || v.bounds.isEmpty()) continue;
    const b: [Vec3, Vec3] = [v.bounds.min.toArray() as Vec3, v.bounds.max.toArray() as Vec3];
    if (p.bounds && p.bounds.every((c, i) => c.every((x, k) => Math.abs(x - b[i][k]) < 0.01))) continue;
    if (out === catalog) out = { ...catalog };
    out[sku] = { ...p, bounds: b };
  }
  return out;
}

const meshTried = new Set<string>();
/** Load real meshes + snaps for every SKU in the build (each SKU is tried once; procedural fallback otherwise). */
export async function ensureMeshes(skus: string[]) {
  const st = useCadStore.getState();
  const uniq = [...new Set(skus)];
  await ensureAllSnaps(uniq);
  const todo = uniq.filter((s) => {
    const v = peekVisual(s);
    // custom parts too: their mesh comes from this browser's cache (never the network)
    return st.catalog[s] && (!v || v.source === 'procedural') && !meshTried.has(s);
  });
  for (const s of todo) meshTried.add(s);
  let i = 0;
  let loaded = 0;
  const worker = async () => {
    while (i < todo.length) {
      const sku = todo[i++];
      const v = await fetchGlbVisual(useCadStore.getState().catalog[sku], st.assetConfig);
      if (v) {
        loaded++;
        useCadStore.getState().setAssetStatus(sku, v.source);
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (loaded) useCadStore.getState().bumpVisuals();
}

// ---------------------------------------------------------------- full check

let runId = 0;
export async function runRobotCheck() {
  const id = ++runId;
  const cs = useCheckStore.getState();
  cs.set({ running: true, progress: 0 });
  try {
    const st0 = useCadStore.getState();
    await ensureMeshes(st0.instances.map((i) => i.sku));
    const st = useCadStore.getState();
    const instances = st.instances;
    const col = useCheckStore.getState().live
      ? await findCollisions(instances, withMeshBounds(st.catalog), meshOf, {
          onProgress: (d, t) => id === runId && useCheckStore.getState().set({ progress: t ? d / t : 1 }),
        })
      : { collisions: [], ms: 0, pairsChecked: 0 };
    if (id !== runId) return;
    const report = analyzeStructure(instances, withMeshBounds(st.catalog), meshOf);
    const fresh = useCadStore.getState().instances === instances;
    useCheckStore.getState().set({ collisions: col.collisions, collisionsFresh: fresh, report, reportStale: !fresh, running: false, progress: 1 });
    lastChecked = new Map(instances.map((i) => [i.instanceId, poseOf(i)]));
    return { collisions: col.collisions, report, ms: col.ms, pairs: col.pairsChecked };
  } finally {
    if (id === runId) useCheckStore.getState().set({ running: false });
  }
}

// ---------------------------------------------------------------- live collision check

const poseOf = (i: PlacedInstance) => `${i.sku}|${i.hidden}|${i.position.join(',')}|${i.quaternion.join(',')}|${plateShape(i.instanceId)?.version ?? ''}`;
let lastChecked = new Map<string, string>();
let liveTimer: ReturnType<typeof setTimeout> | undefined;
let liveBusy = false;
let liveAgain = false;
const announced = new Set<string>();
const pairKey = (c: Collision) => [c.a, c.b].sort().join('|');

async function liveCheck() {
  if (liveBusy) {
    liveAgain = true;
    return;
  }
  liveBusy = true;
  try {
    const st = useCadStore.getState();
    const instances = st.instances;
    const ids = new Set(instances.map((i) => i.instanceId));
    const changed = new Set<string>();
    for (const i of instances) if (lastChecked.get(i.instanceId) !== poseOf(i)) changed.add(i.instanceId);
    const cs = useCheckStore.getState();
    let kept = cs.collisions.filter((c) => ids.has(c.a) && ids.has(c.b) && !changed.has(c.a) && !changed.has(c.b));
    if (changed.size && instances.length) {
      await ensureMeshes(instances.filter((i) => changed.has(i.instanceId)).map((i) => i.sku));
      const st2 = useCadStore.getState();
      if (st2.instances !== instances) {
        liveAgain = true;
        return;
      }
      const res = await findCollisions(instances, withMeshBounds(st2.catalog), meshOf, { only: changed });
      if (useCadStore.getState().instances !== instances) {
        liveAgain = true;
        return;
      }
      kept = kept.concat(res.collisions);
      const fresh = res.collisions.filter((c) => !announced.has(pairKey(c)));
      // one toast per new collision caused by a placement / move (not for whole loaded builds)
      if (fresh.length && fresh.length <= 3 && changed.size <= 8) {
        const c = fresh[0];
        const n = (sku: string) => st2.catalog[sku]?.name ?? sku;
        st2.toast(`Collision: ${n(c.skuA)} hits ${n(c.skuB)} (${c.depth.toFixed(1)} mm)`, 'warn');
      }
      for (const c of res.collisions) announced.add(pairKey(c));
    }
    lastChecked = new Map(instances.map((i) => [i.instanceId, poseOf(i)]));
    kept.sort((x, y) => y.depth * y.samples - x.depth * x.samples);
    useCheckStore.getState().set({ collisions: kept, collisionsFresh: true });
  } finally {
    liveBusy = false;
    if (liveAgain) {
      liveAgain = false;
      schedule(200);
    }
  }
}

function schedule(ms: number) {
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => {
    const cs = useCheckStore.getState();
    if (cs.live) void liveCheck();
    if (cs.open && cs.reportStale) refreshReport();
  }, ms);
}

/** Structure report is cheap: recompute whenever the panel is open and the build changed. */
function refreshReport() {
  const st = useCadStore.getState();
  useCheckStore.getState().set({ report: analyzeStructure(st.instances, withMeshBounds(st.catalog), meshOf), reportStale: false });
}

let started = false;
export function startRobotCheck() {
  if (started) return;
  started = true;
  useCadStore.subscribe((s, p) => {
    if (s.instances === p.instances && s.visualVersion === p.visualVersion && s.catalog === p.catalog) return;
    if (s.instances !== p.instances) {
      useCheckStore.getState().set({ collisionsFresh: false, reportStale: true });
      if (!s.instances.length) {
        lastChecked.clear();
        announced.clear();
        useCheckStore.getState().set({ collisions: [], collisionsFresh: true });
      }
    }
    if (s.visualVersion !== p.visualVersion) lastChecked.clear(); // real meshes arrived: re-test with them
    schedule(450);
  });
  useCheckStore.subscribe((s, p) => {
    if (s.live && !p.live) schedule(0);
    if (!s.live && p.live) useCheckStore.getState().set({ collisions: [], collisionsFresh: true });
    if (s.open && !p.open) {
      useCheckStore.getState().set({ reportStale: true });
      schedule(0);
    }
  });
  schedule(800);
}

// Ziptie tool: "would this move make parts collide that don't already?" (on the meshes loaded now)
// a bending plate rests on the parts around it (their collision meshes)
setPlateTriangleSource((part, inst) => meshOf(part, inst).triangles);

setTieColliderFactory((instances, catalog) => {
  const solid = (i: PlacedInstance) => !i.hidden && !i.tie && !isChainSku(i.sku) && catalog[i.sku] && !/^28(00|02|10|11|12)-/.test(i.sku);
  const list = instances.filter(solid);
  const cols = new Map<string, ReturnType<typeof buildCollider>>();
  const col = (i: PlacedInstance) => {
    let c = cols.get(i.instanceId);
    if (!c) cols.set(i.instanceId, (c = buildCollider(meshOf(catalog[i.sku], i).triangles)));
    return c;
  };
  /** overlaps of the moved parts with the rest; `stop`: return at the first new one (a pose being tried) */
  const hits = (moved: Map<string, PlacedInstance>, stop?: Map<string, { point: Vector3; depth: number }>) => {
    const out = new Map<string, { point: Vector3; depth: number }>();
    for (const [id, a] of moved)
      for (const b of list) {
        if (moved.has(b.instanceId)) continue;
        const k = `${id}|${b.instanceId}`;
        // (the quick test: settling a tie checks hundreds of positions. A pair that didn't touch at the start: any
        // overlap is new, so the first sure sign will do)
        const fresh = !!stop && !stop.has(k);
        const c = quickOverlap(a, col(a), b, col(b), 0.3, stop ? 120 : 240, fresh);
        if (c) {
          out.set(k, c);
          if (fresh) return out;
        }
      }
    return out;
  };
  let before: Map<string, { point: Vector3; depth: number }> | null = null;
  // the exact check (Robot Check's) for the final position
  let beforeExact: Map<string, number> | null = null;
  const exactHits = (moved: Map<string, PlacedInstance>) => {
    const out = new Map<string, number>();
    for (const [id, a] of moved)
      for (const b of list) {
        if (moved.has(b.instanceId)) continue;
        const c = checkPair(a, catalog[a.sku], col(a), b, catalog[b.sku], col(b));
        if (c) out.set(`${id}|${b.instanceId}`, c.depth);
      }
    return out;
  };
  const exact = (moves: Record<string, { position: Vec3; quaternion: Quat }>) => {
    const ids = Object.keys(moves).filter((id) => list.some((i) => i.instanceId === id));
    if (!ids.length) return false;
    beforeExact ??= exactHits(new Map(ids.map((id) => [id, list.find((i) => i.instanceId === id)!])));
    const now = exactHits(new Map(ids.map((id) => [id, { ...list.find((i) => i.instanceId === id)!, ...moves[id] }])));
    for (const [k, d] of now) if (!beforeExact.has(k) || d > beforeExact.get(k)! + 0.3) return true;
    return false;
  };
  const quick = (moves: Record<string, { position: Vec3; quaternion: Quat }>) => {
    const ids = Object.keys(moves).filter((id) => list.some((i) => i.instanceId === id));
    if (!ids.length) return false;
    // (collisions it already had where it started don't count — only new ones)
    before ??= hits(new Map(ids.map((id) => [id, list.find((i) => i.instanceId === id)!])));
    const now = hits(new Map(ids.map((id) => [id, { ...list.find((i) => i.instanceId === id)!, ...moves[id] }])), before);
    // (where it hits: the part can swing about that contact)
    // (an overlap it started with only counts if it gets deeper)
    for (const [k, p] of now) if (!before.has(k) || p.depth > before.get(k)!.depth + 0.3) return { point: p.point };
    return null;
  };
  return Object.assign(quick, { exact });
});
