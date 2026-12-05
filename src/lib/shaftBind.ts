// Shaft tool: a part bound to a shaft rides with it (move / turn the shaft and the part follows) and can only slide
// along it (or turn about it); where it sits on the shaft is saved with the build. Live Test locks it to the shaft.
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { CatalogPart, PlacedInstance, Quat, Vec3 } from '../types/cad';
import { instanceMatrix, q4, toQuat, toVec3, v3 } from './snap';

type Pose = { position: Vec3; quaternion: Quat };
const Y = new Vector3(0, 1, 0);
// bore-like snaps that sit on a shaft (hole types a shaft passes through)
const ON_SHAFT = /rex|d_6|bearing|bore|14mm|hub|8mm|6mm/i;

/** Shafts are drawn along their local Y: the usable span (mm) along it. */
export function shaftSpan(part: CatalogPart | undefined): [number, number] {
  const b = part?.bounds;
  return b ? [b[0][1], b[1][1]] : [-50, 50];
}

const decompose = (m: Matrix4): Pose => {
  const p = new Vector3(), q = new Quaternion(), s = new Vector3();
  m.decompose(p, q, s);
  return { position: toVec3(p), quaternion: toQuat(q.normalize()) };
};
const compose = (p: Vec3, q: Quat) => new Matrix4().compose(v3(p), q4(q), new Vector3(1, 1, 1));

/**
 * Put `item` on `shaft`: centred on the shaft line through its bore (when it has one parallel to the shaft), its spot
 * along the shaft kept. Returns the item with its new pose + binding.
 */
export function bindToShaft(item: PlacedInstance, itemPart: CatalogPart | undefined, shaft: PlacedInstance, shaftPart: CatalogPart | undefined): PlacedInstance {
  const Ms = instanceMatrix(shaft);
  const o = v3(shaft.position), d = Y.clone().applyQuaternion(q4(shaft.quaternion)).normalize();
  let pos = v3(item.position);
  if (itemPart) {
    const Mi = instanceMatrix(item), qi = q4(item.quaternion);
    let best: Vector3 | null = null, bd = 25;
    for (const s of itemPart.snapPoints) {
      if (s.type === 'm4_hole' || !ON_SHAFT.test(s.type)) continue;
      const n = v3(s.normal).applyQuaternion(qi);
      if (Math.abs(n.dot(d)) < 0.99) continue;
      const w = v3(s.position).applyMatrix4(Mi);
      const off = w.clone().sub(o);
      const radial = off.clone().addScaledVector(d, -off.dot(d));
      if (radial.length() < bd) (bd = radial.length()), (best = radial);
    }
    if (best) pos = pos.sub(best);
  }
  // keep it within the shaft's length
  const [lo, hi] = shaftSpan(shaftPart);
  const local = pos.clone().applyMatrix4(Ms.clone().invert());
  local.y = Math.min(hi, Math.max(lo, local.y));
  const placed = { ...item, position: toVec3(local.applyMatrix4(Ms)) };
  const rel = decompose(Ms.clone().invert().multiply(instanceMatrix(placed)));
  return { ...placed, bound: { shaft: shaft.instanceId, p: rel.position, q: rel.quaternion } };
}

/** mm along the shaft (its local Y) where a bound part sits. */
export const boundAlong = (i: PlacedInstance) => i.bound?.p[1] ?? 0;

/**
 * Apply the shaft rules to a set of moves: a bound part moved on its own only slides along / turns about its shaft
 * (sideways moves are dropped, it stays within the shaft's length); parts bound to a shaft that moves follow it.
 */
export function constrainMoves(instances: PlacedInstance[], catalog: Record<string, CatalogPart>, map: Record<string, Pose>): Record<string, Pose> {
  const byId = new Map(instances.map((i) => [i.instanceId, i]));
  const out: Record<string, Pose> = { ...map };
  const poseOf = (id: string) => out[id] ?? byId.get(id);
  for (const [id, t] of Object.entries(map)) {
    const i = byId.get(id);
    const s = i?.bound && byId.get(i.bound.shaft);
    if (!i?.bound || !s || map[s.instanceId]) continue;
    const Ms = instanceMatrix(s);
    const loc = decompose(Ms.clone().invert().multiply(compose(t.position, t.quaternion)));
    const [lo, hi] = shaftSpan(catalog[s.sku]);
    const y = Math.min(hi, Math.max(lo, loc.position[1]));
    // turning is allowed about the shaft only (an off-centre part swings round it)
    const dq = q4(loc.quaternion).multiply(q4(i.bound.q).invert());
    const aboutShaft = Y.clone().applyQuaternion(dq).dot(Y) > 0.999;
    const radial = new Vector3(i.bound.p[0], 0, i.bound.p[2]);
    if (aboutShaft) radial.applyQuaternion(dq);
    const q = aboutShaft ? loc.quaternion : i.bound.q;
    const rp: Vec3 = [radial.x, y, radial.z];
    out[id] = decompose(Ms.clone().multiply(compose(rp, q)));
  }
  // followers (a few passes: a part bound to a shaft that is itself bound to another shaft)
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (const i of instances) {
      if (!i.bound || (map[i.instanceId] && !map[i.bound.shaft])) continue;
      const s = poseOf(i.bound.shaft);
      if (!s || !out[i.bound.shaft]) continue;
      const next = decompose(compose(s.position, s.quaternion).multiply(compose(i.bound.p, i.bound.q)));
      const prev = out[i.instanceId];
      if (!prev || prev.position.some((x, k) => Math.abs(x - next.position[k]) > 1e-6) || prev.quaternion.some((x, k) => Math.abs(x - next.quaternion[k]) > 1e-7)) {
        out[i.instanceId] = next;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return out;
}

/** After moves are applied: re-store each moved bound part's spot on its shaft. */
export function refreshBindings(instances: PlacedInstance[], moved: Set<string>): PlacedInstance[] {
  const byId = new Map(instances.map((i) => [i.instanceId, i]));
  return instances.map((i) => {
    if (!i.bound || !moved.has(i.instanceId)) return i;
    const s = byId.get(i.bound.shaft);
    if (!s) return { ...i, bound: undefined };
    const rel = decompose(instanceMatrix(s).invert().multiply(instanceMatrix(i)));
    return { ...i, bound: { ...i.bound, p: rel.position, q: rel.quaternion } };
  });
}

/** Drop bindings to shafts that are gone. */
export function pruneBindings(instances: PlacedInstance[]): PlacedInstance[] {
  const ids = new Set(instances.map((i) => i.instanceId));
  return instances.some((i) => i.bound && !ids.has(i.bound.shaft)) ? instances.map((i) => (i.bound && !ids.has(i.bound.shaft) ? { ...i, bound: undefined } : i)) : instances;
}

/** Set a bound part's spot along its shaft (mm along the shaft's Y). */
export function slideTo(instances: PlacedInstance[], catalog: Record<string, CatalogPart>, id: string, along: number): Record<string, Pose> | null {
  const i = instances.find((x) => x.instanceId === id);
  const s = i?.bound && instances.find((x) => x.instanceId === i.bound!.shaft);
  if (!i?.bound || !s) return null;
  const [lo, hi] = shaftSpan(catalog[s.sku]);
  const p: Vec3 = [i.bound.p[0], Math.min(hi, Math.max(lo, along)), i.bound.p[2]];
  return { [id]: decompose(instanceMatrix(s).multiply(compose(p, i.bound.q))) };
}
