// Shapes of the plates in a scene: what holds each one (solid parts screwed to it lie flat on it, zip ties pull it,
// other plates screwed to it pull like stiff ties) and the solved bent sheet. Only plates whose inputs changed are
// solved again (warm-started from their last shape).
import { Box3, Matrix4, Quaternion, Vector3 } from 'three';
import type { CatalogPart, PlacedInstance, SnapPoint, Vec3 } from '../../types/cad';
import { instanceMatrix, q4, v3, worldSnaps, type WorldSnap } from '../snap';
import { instanceWorldBox } from '../metrics';
import { bendPoint, fieldFrame, flatField, solveBend, type BendClamp, type BendField, type BendTie } from './bend';
import { plateRigidity } from './spec';
import { plateShape, setPlateShape } from './registry';
import { isChainSku } from '../chain';
import { isGameElement } from '../gameElements';

/** zip tie: strap stiffness (N/mm), the most a hand-cinched tie pulls (N), the gap left at the hole (mm) */
export const TIE = { stiffness: 20, maxForce: 60, gap: 1 };
/** a screw between two plates: much stronger than a tie */
const SCREW = { stiffness: 400, maxForce: 2000, gap: 0 };

const isHardware = (sku: string) => /^28(00|02|10|11|12)-/.test(sku) || sku.startsWith('LOCKNUT');
export const isTieSku = (sku: string) => sku.startsWith('ZT-');

/** Does this part bend (polyurethane plate)? */
export const isPlate = (part: CatalogPart | undefined) => !!part?.plate;

interface Ctx {
  inst: PlacedInstance;
  part: CatalogPart;
  /** plate frame <- world */
  inv: Matrix4;
  invQ: Quaternion;
  prev: BendField;
}

const toLocal = (c: Ctx, p: Vector3) => p.clone().applyMatrix4(c.inv);
const dirLocal = (c: Ctx, d: Vector3) => d.clone().applyQuaternion(c.invQ).normalize();

/** World snaps of a plate on its current (or flat) shape. */
function plateSnapsWorld(inst: PlacedInstance, part: CatalogPart) {
  return worldSnaps(inst, part).filter((s) => !s.snap.male);
}

/** A clamp: the plate lies flat on solid part R, whose hole `r` lines up with the plate's hole `s`. */
function clampFor(c: Ctx, s: WorldSnap, r: WorldSnap, R: PlacedInstance, Rpart: CatalogPart): BendClamp {
  const rest = c.part.snapPoints.find((x) => x.id === s.snap.id)!;
  const sp = v3(rest.position), sn = v3(rest.normal).normalize();
  const rq = toLocal(c, r.pos), rm = dirLocal(c, r.normal);
  // rotation: the plate's face normal onto −(R's hole normal), keeping the sheet's current direction in that plane
  const R1 = new Quaternion().setFromUnitVectors(sn, rm.clone().negate());
  const fr = fieldFrame(c.prev, sp.x, sp.z);
  const want = new Vector3(...fr.tx);
  const n = rm.clone().negate();
  want.addScaledVector(n, -want.dot(n));
  const have = new Vector3(1, 0, 0).applyQuaternion(R1);
  have.addScaledVector(n, -have.dot(n));
  let rot = R1;
  if (want.lengthSq() > 1e-8 && have.lengthSq() > 1e-8) {
    want.normalize();
    have.normalize();
    const ang = Math.atan2(have.clone().cross(want).dot(n), have.dot(want));
    rot = new Quaternion().setFromAxisAngle(n, ang).multiply(R1);
  }
  // R's box in R's frame, and plate frame -> R frame
  // (its exact part-frame box when known: a placeholder model's box can be off-centre from the real part)
  const box = Rpart.bounds ? new Box3(v3(Rpart.bounds[0]), v3(Rpart.bounds[1])) : instanceWorldBox({ ...R, position: [0, 0, 0], quaternion: [0, 0, 0, 1] }, Rpart);
  const toR = instanceMatrix(R).invert().multiply(instanceMatrix(c.inst));
  const tmp = new Vector3();
  const t = c.part.plate!.spec.t;
  return {
    target(x, z) {
      // that node's spot on R's face
      tmp.set(x - sp.x, sp.y - sp.y, z - sp.z).applyQuaternion(rot).add(rq);
      const near = Math.hypot(x - sp.x, z - sp.z) <= 5.5; // under the screw head / nut at least
      if (!near) {
        if (!box) return null;
        const pr = tmp.clone().applyMatrix4(toR);
        // (one grid cell past its edge too: the sheet is pressed flat right up to the edge — with the edge between two
        // nodes it would otherwise start bending a few mm before it, into the part)
        const e = 0.8 + c.prev.h;
        if (pr.x < box.min.x - e || pr.x > box.max.x + e || pr.y < box.min.y - e || pr.y > box.max.y + e || pr.z < box.min.z - e || pr.z > box.max.z + e) return null;
      }
      const mid = new Vector3(x - sp.x, t / 2 - sp.y, z - sp.z).applyQuaternion(rot).add(rq);
      return [mid.x, mid.y, mid.z];
    },
  };
}

export interface PlateConstraints {
  clamps: { by: string; hole: string }[];
  ties: { by: string; hole: string; kind: 'tie' | 'plate' }[];
}

/**
 * What holds each plate. `ties` are the zip tie instances. Returns, per plate, the solver input and a description.
 */
function gather(c: Ctx, instances: PlacedInstance[], catalog: Record<string, CatalogPart>, byId: Map<string, PlacedInstance>) {
  const clamps: BendClamp[] = [];
  const ties: BendTie[] = [];
  const info: PlateConstraints = { clamps: [], ties: [] };
  const keyParts: string[] = [];
  const mine = plateSnapsWorld(c.inst, c.part);
  const box = instanceWorldBox(c.inst, c.part).expandByScalar(60);
  const clampedBy = new Set<string>();
  for (const o of instances) {
    if (o === c.inst || o.hidden || isHardware(o.sku) || isChainSku(o.sku) || isTieSku(o.sku) || isGameElement(o.sku)) continue;
    const op = catalog[o.sku];
    if (!op || !box.containsPoint(v3(o.position)) && !instanceWorldBox(o, op).intersectsBox(box)) continue;
    const theirs = worldSnaps(o, op).filter((s) => !s.snap.male);
    if (!theirs.length) continue;
    for (const s of mine) {
      for (const r of theirs) {
        if (s.pos.distanceToSquared(r.pos) > 1.44 || s.normal.dot(r.normal) > -0.9) continue;
        if (op.plate) {
          // plate on plate: a screw pulls the two sheets together
          const rest = c.part.snapPoints.find((x) => x.id === s.snap.id)!;
          const to = toLocal(c, r.pos);
          ties.push({ x: rest.position[0], z: rest.position[2], to: [to.x, to.y, to.z], stiffness: SCREW.stiffness, maxForce: SCREW.maxForce, gap: c.part.plate!.spec.t / 2 });
          info.ties.push({ by: o.instanceId, hole: s.snap.id, kind: 'plate' });
        } else if (!clampedBy.has(o.instanceId)) {
          clampedBy.add(o.instanceId);
          clamps.push(clampFor(c, s, r, o, op));
          info.clamps.push({ by: o.instanceId, hole: s.snap.id });
        }
        keyParts.push(`${o.instanceId}:${o.position.join(',')}:${o.quaternion.map((x) => x.toFixed(6)).join(',')}`);
        break;
      }
    }
  }
  // zip ties through this plate's holes
  for (const z of instances) {
    if (!z.tie || z.hidden) continue;
    const ends = [z.tie.a, z.tie.b];
    for (let e = 0; e < 2; e++) {
      const [id, snap] = ends[e];
      if (id !== c.inst.instanceId) continue;
      const [oid, osnap] = ends[1 - e];
      const o = byId.get(oid);
      const op = o && catalog[o.sku];
      const rest = c.part.snapPoints.find((x) => x.id === snap);
      if (!o || !op || !rest) continue;
      const other = worldSnaps(o, op).find((s) => s.snap.id === osnap);
      if (!other) continue;
      const to = toLocal(c, other.pos);
      ties.push({ x: rest.position[0], z: rest.position[2], to: [to.x, to.y, to.z], gap: TIE.gap + c.part.plate!.spec.t / 2, stiffness: TIE.stiffness, maxForce: TIE.maxForce });
      info.ties.push({ by: z.instanceId, hole: snap, kind: 'tie' });
      keyParts.push(`${z.instanceId}:${oid}:${o.position.join(',')}:${o.quaternion.map((x) => x.toFixed(6)).join(',')}:${osnap}`);
    }
  }
  return { clamps, ties, info, keyParts };
}

const lastInfo = new Map<string, PlateConstraints>();
/** What holds a plate (for the Inspector). */
export const plateConstraints = (id: string) => lastInfo.get(id);

/** Snap points of a plate on a bent sheet (plate frame). */
export function bentSnaps(part: CatalogPart, f: BendField): SnapPoint[] {
  return part.snapPoints.map((s) => {
    const fr = fieldFrame(f, s.position[0], s.position[2]);
    const sign = s.normal[1] >= 0 ? 1 : -1;
    const p = bendPoint(f, s.position[0], s.position[1], s.position[2]);
    const r = (x: number) => Math.round(x * 1e4) / 1e4;
    return { ...s, position: [r(p[0]), r(p[1]), r(p[2])] as Vec3, normal: [r(fr.n[0] * sign), r(fr.n[1] * sign), r(fr.n[2] * sign)] as Vec3, upVector: [r(fr.tx[0]), r(fr.tx[1]), r(fr.tx[2])] as Vec3 };
  });
}

/**
 * Solve every plate in the scene whose inputs changed. Plates are solved in turn, twice when plates hold plates
 * (each sees the other's newest shape). Returns true when any shape changed.
 */
export function updatePlates(instances: PlacedInstance[], catalog: Record<string, CatalogPart>): boolean {
  const plates = instances.filter((i) => catalog[i.sku]?.plate);
  let changed = false;
  const byId = new Map(instances.map((i) => [i.instanceId, i]));
  const live = new Set(plates.map((p) => p.instanceId));
  for (const id of lastInfo.keys()) if (!live.has(id)) lastInfo.delete(id);
  const rounds = plates.length > 1 ? 2 : 1;
  for (let round = 0; round < rounds; round++)
    for (const inst of plates) {
      const part = catalog[inst.sku]!;
      const plate = part.plate!;
      const old = plateShape(inst.instanceId);
      const flat = old?.field ?? flatField(plate.regions, plate.spec.t);
      const m = instanceMatrix(inst);
      const c: Ctx = { inst, part, inv: m.clone().invert(), invQ: q4(inst.quaternion).invert(), prev: flat };
      // clamps are found against the sheet's current shape; a new shape can line up other holes: settle (≤3 passes)
      let field = old?.field ?? null;
      let key = '';
      for (let pass = 0; pass < 3; pass++) {
        const g = gather(c, instances, catalog, byId);
        key = `${inst.sku}|${inst.position.join(',')}|${inst.quaternion.map((x) => x.toFixed(6)).join(',')}|${g.keyParts.sort().join(';')}`;
        if (pass === 0 && old && old.key === key) {
          field = old.field;
          lastInfo.set(inst.instanceId, g.info);
          break;
        }
        lastInfo.set(inst.instanceId, g.info);
        field = solveBend({ regions: plate.regions, t: plate.spec.t, D: plateRigidity(plate.spec), clamps: g.clamps, ties: g.ties, warm: field });
        setPlateShape(inst.instanceId, { key, field, snaps: field.flat ? part.snapPoints : bentSnaps(part, field) });
        changed = true;
        c.prev = field;
        // do the holes that line up still match? (stop when the set of clamps / ties is stable)
        const again = gather(c, instances, catalog, byId);
        if (again.info.clamps.length === g.info.clamps.length && again.info.ties.length === g.info.ties.length) break;
      }
      if (!plateShape(inst.instanceId) && field) setPlateShape(inst.instanceId, { key, field, snaps: part.snapPoints });
    }
  // plates that are gone
  return changed;
}

/** Drop shapes of plates no longer in the scene. */
export function prunePlates(instances: PlacedInstance[], ids: string[], setNull: (id: string) => void) {
  const live = new Set(instances.map((i) => i.instanceId));
  for (const id of ids) if (!live.has(id)) setNull(id);
}

void Vector3;
