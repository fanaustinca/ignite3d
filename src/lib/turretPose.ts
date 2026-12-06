// Turn a goBILDA gear-driven turret in the CAD: everything that rides on its turntable (found the way Live Test finds it)
// turns about the turret's axis. "Fit" searches for the turret angle that gets the robot inside the 18" cube.
import { Quaternion, Vector3 } from 'three';
import type { CatalogPart, PlacedInstance, Quat, Vec3 } from '../types/cad';
import { buildRig } from './drive/rig';
import { isTurret, turretGeom } from './drive/turret';
import { instanceMatrix, q4, toQuat, toVec3, v3 } from './snap';
import { robotBounds, sizeCheck } from './metrics';

export const turretInstances = (instances: PlacedInstance[], catalog: Record<string, CatalogPart>) => instances.filter((i) => catalog[i.sku] && isTurret(catalog[i.sku]));

/** The turret's axis (world) and the instances riding on its turntable. */
export function turretRiders(instances: PlacedInstance[], catalog: Record<string, CatalogPart>, turretId: string) {
  const t = instances.find((i) => i.instanceId === turretId);
  const part = t && catalog[t.sku];
  if (!t || !part || !isTurret(part)) return null;
  const rig = buildRig(instances, catalog, { keepDetached: true });
  const ring = rig.bodies.find((b) => b.parts.some((p) => p.instanceId === `${turretId}#ring`));
  if (!ring) return null;
  const under = (id: number) => {
    for (let c: number | null = id; c !== null; c = rig.bodies[c].parent) if (c === ring.id) return true;
    return false;
  };
  const ids = new Set<string>();
  for (const b of rig.bodies) if (under(b.id)) for (const p of b.parts) if (!p.instanceId.includes('#')) ids.add(p.instanceId);
  // screws / nuts that hold riders ride too (the rig puts hardware with the part it holds)
  const centre = turretGeom(part).ring.clone().applyMatrix4(instanceMatrix(t));
  const axis = new Vector3(0, 1, 0).applyQuaternion(q4(t.quaternion)).normalize();
  return { ids, centre, axis };
}

/** New transforms for the riders turned `deg` about the turret axis. */
export function turnTurretMap(instances: PlacedInstance[], riders: { ids: Set<string>; centre: Vector3; axis: Vector3 }, deg: number) {
  const q = new Quaternion().setFromAxisAngle(riders.axis, (deg * Math.PI) / 180);
  const map: Record<string, { position: Vec3; quaternion: Quat }> = {};
  for (const i of instances) {
    if (!riders.ids.has(i.instanceId)) continue;
    map[i.instanceId] = { position: toVec3(v3(i.position).sub(riders.centre).applyQuaternion(q).add(riders.centre)), quaternion: toQuat(q.clone().multiply(q4(i.quaternion)).normalize()) };
  }
  return map;
}

/** The turret angle (from the current pose, 5° steps) that makes the robot smallest — inside 18" if it can be. */
export function fitTurret(instances: PlacedInstance[], catalog: Record<string, CatalogPart>, riders: { ids: Set<string>; centre: Vector3; axis: Vector3 }) {
  let best = { deg: 0, over: Infinity, size: Infinity };
  for (let deg = 0; deg < 360; deg += 5) {
    const map = turnTurretMap(instances, riders, deg);
    const moved = instances.map((i) => (map[i.instanceId] ? { ...i, ...map[i.instanceId] } : i));
    const chk = sizeCheck(robotBounds(moved, catalog));
    const over = Math.max(0, chk.size.x - 457.2) + Math.max(0, chk.size.y - 457.2) + Math.max(0, chk.size.z - 457.2);
    const size = Math.max(chk.size.x, chk.size.z);
    if (over < best.over - 1e-6 || (Math.abs(over - best.over) < 1e-6 && size < best.size - 0.5)) best = { deg, over, size };
  }
  return best;
}
