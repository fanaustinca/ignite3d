// Assembly library: ready-made goBILDA mechanisms, built with the same snap + Smart Fasten logic as the example
// drivetrains (every hole lines up, every screw is real). Each one is stored relative to its first part (the base):
// placing an assembly is placing that base part like any other part (it snaps hole to hole), and the rest follows.
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { CatalogPart, PlacedInstance, Vec3 } from '../types/cad';
import { bestMate, buildExampleRobot, EXAMPLE_KINDS, exampleSkus, mk, mountWheel, type ExampleKind } from './example';
import { instanceMatrix, toQuat, toVec3, worldSnaps } from './snap';
import { STARTERBOT_SKUS } from './starterBot';
import { planJointFasteners, uid } from '../store/useCadStore';

type Cat = Record<string, CatalogPart>;

export interface AssemblyDef {
  id: string;
  name: string;
  blurb: string;
  group: 'Drivetrains' | 'Mechanisms';
  /** parts whose snap points must be loaded before building */
  skus: string[];
  build: (cat: Cat) => PlacedInstance[];
}

const rx = (deg: number) => new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), (deg * Math.PI) / 180);
const MODULE_CHANNEL = '1120-0005-0144';

/**
 * A 5-hole U-channel with a motor inside at its middle bore, a hub on the shaft and `part` bolted to the hub
 * (a wheel, a flywheel, an arm). The channel is the base: drop it onto holes like a channel.
 */
function motorModule(cat: Cat, motor: string, part: string, hubOut: number, opts: Parameters<typeof mountWheel>[5] = {}) {
  const S = { ...exampleSkus(cat), MOTOR: motor };
  for (const s of [MODULE_CHANNEL, motor, S.HUB, part]) if (!cat[s]?.snapPoints.length) throw new Error(`needs ${s} with snap points`);
  // web facing −Z, open toward +Z (the motor sits inside, its shaft out through the web)
  const C = mk(MODULE_CHANNEL, new Vector3(0, 0, 0), rx(90));
  const cs = worldSnaps(C, cat[MODULE_CHANNEL]);
  const inward = new Vector3(0, 0, 1);
  const bore = cs.find((s) => s.snap.type === 'bearing_14mm' && s.normal.dot(inward) > 0.99 && Math.abs(s.pos.x) < 1e-3 && Math.abs(s.pos.y) < 1e-3);
  if (!bore) throw new Error('channel bore not found');
  const face = cs.filter((s) => s.snap.type === 'm4_hole' && s.normal.dot(inward) > 0.99 && s.pos.distanceTo(bore.pos) < 13);
  const out: PlacedInstance[] = [C];
  mountWheel(cat, S, { bore, face, all: cs, inward, wheelSku: part }, out, hubOut, opts);
  if (out.length < 4) throw new Error(`could not mount ${part}`);
  out.push(...planJointFasteners(out, cat, null, 4).added);
  return out;
}

/** goBILDA gear-driven turret with its motor on the pinion: the motor face bolted under the base, shaft up into
 * the pinion (which sits on the turret's origin axis). */
function turretModule(cat: Cat) {
  const T = '3208-0004-0001', M = '5203-2402-0019';
  for (const s of [T, M]) if (!cat[s]?.snapPoints.length) throw new Error(`needs ${s} with snap points`);
  const turret = mk(T, new Vector3(0, 0, 0), new Quaternion());
  const ts = worldSnaps(turret, cat[T]);
  // holes on the underside of the base round the pinion axis
  const under = ts.filter((s) => s.snap.type === 'm4_hole' && s.normal.y < -0.99 && Math.hypot(s.pos.x, s.pos.z) < 13);
  const lowest = Math.min(...under.map((s) => s.pos.y));
  const face = under.filter((s) => Math.abs(s.pos.y - lowest) < 0.5);
  const onAxis = (c: PlacedInstance) => {
    const sh = worldSnaps(c, cat[M]).find((s) => s.snap.male && s.snap.type === 'rex_8mm');
    return sh && Math.hypot(sh.pos.x, sh.pos.z) < 1e-3 && sh.normal.y > 0.99 ? 1000 : 0;
  };
  const motor = bestMate(cat, M, (s) => !s.male && s.type === 'm4_hole' && Math.abs(s.position[1]) < 0.05 && s.normal[1] > 0.99, face, ts, onAxis);
  if (!motor || !onAxis(motor)) throw new Error('motor does not line up with the pinion');
  const out = [turret, motor];
  out.push(...planJointFasteners(out, cat, null, 4).added);
  return out;
}

export const ASSEMBLIES: AssemblyDef[] = [
  ...EXAMPLE_KINDS.map(
    (k): AssemblyDef => ({
      id: `drive-${k.kind}`,
      name: k.kind === 'starterbot' ? 'goBILDA StarterBot (mecanum)' : `${k.name} drivetrain`,
      blurb: k.blurb,
      group: 'Drivetrains',
      skus: k.kind === 'starterbot' ? Object.values(STARTERBOT_SKUS) : [...Object.values(exampleSkus({})), '2812-0004-0007'],
      build: (cat) => buildExampleRobot(cat, k.kind as ExampleKind),
    }),
  ),
  {
    id: 'intake-gecko',
    name: 'Intake wheel (72 mm Gecko)',
    blurb: '312 RPM motor in a 5-hole channel, Sonic Hub, 72 mm GripForce Gecko wheel (30A) — a floor intake roller',
    group: 'Mechanisms',
    skus: [MODULE_CHANNEL, '5203-2402-0019', '1309-0016-4008', '3613-0014-0072', '2812-0004-0007'],
    build: (cat) => motorModule(cat, '5203-2402-0019', '3613-0014-0072', 0),
  },
  {
    id: 'flywheel',
    name: 'Flywheel shooter (60 mm steel)',
    blurb: '6000 RPM 1:1 motor in a 5-hole channel, Sonic Hub, 60 mm steel flywheel (551 g·cm²)',
    group: 'Mechanisms',
    skus: [MODULE_CHANNEL, '5203-2402-0001', '1309-0016-4008', '3628-0014-0060', '2812-0004-0007'],
    build: (cat) => motorModule(cat, '5203-2402-0001', '3628-0014-0060', 0),
  },
  {
    id: 'arm',
    name: 'Motor arm (240 mm channel)',
    blurb: '50.9:1 (117 RPM) motor in a 5-hole channel, Sonic Hub, a 9-hole U-channel arm bolted on by its end',
    group: 'Mechanisms',
    skus: [MODULE_CHANNEL, '5203-2402-0051', '1309-0016-4008', '1120-0009-0240', '2812-0004-0007'],
    build: (cat) => {
      const arm = cat['1120-0009-0240'];
      // the end bore of the arm's web on the axle, the arm reaching out sideways (upward at rest)
      const end = arm?.snapPoints.filter((s) => s.type === 'bearing_14mm' && Math.abs(s.normal[1]) > 0.99).sort((a, b) => b.position[0] - a.position[0])[0];
      return motorModule(cat, '5203-2402-0051', '1120-0009-0240', 0, {
        centre: end ? new Vector3(end.position[0], 0, end.position[2]) : undefined,
        prefer: (c) => {
          // arm pointing up (+Y) from the hub
          const mid = new Vector3().applyMatrix4(instanceMatrix(c));
          return mid.y > 50 ? 300 : 0;
        },
      });
    },
  },
  {
    id: 'turret',
    name: 'Gear-driven turret + motor',
    blurb: 'goBILDA 3208 gear-driven turret (360°) with a 312 RPM motor on its pinion — set it to Turret in Live Test',
    group: 'Mechanisms',
    skus: ['3208-0004-0001', '5203-2402-0019', '2812-0004-0007'],
    build: turretModule,
  },
];

/** An assembly's parts relative to its base (parts[0] at the origin, unrotated), grouped under its name. */
export function assemblyParts(def: AssemblyDef, cat: Cat): PlacedInstance[] {
  const list = def.build(cat);
  if (!list.length) return [];
  const inv = instanceMatrix(list[0]).invert();
  const groupId = uid();
  const m = new Matrix4(), p = new Vector3(), q = new Quaternion(), sc = new Vector3();
  return list.map((i) => {
    m.multiplyMatrices(inv, instanceMatrix(i)).decompose(p, q, sc);
    return { ...i, position: toVec3(p), quaternion: toQuat(q), groupId, groupName: def.name, snapAxis: undefined, snapPivot: undefined };
  });
}

/** The assembly's parts placed with its base at `position` / `quaternion` (fresh ids and group). */
export function placeAssembly(parts: PlacedInstance[], position: Vec3, quaternion: [number, number, number, number], name: string): PlacedInstance[] {
  const B = new Matrix4().compose(new Vector3(...position), new Quaternion(...quaternion), new Vector3(1, 1, 1));
  const groupId = uid();
  const m = new Matrix4(), p = new Vector3(), q = new Quaternion(), sc = new Vector3();
  const idMap = new Map(parts.map((i) => [i.instanceId, uid()]));
  return parts.map((i) => {
    m.multiplyMatrices(B, instanceMatrix(i)).decompose(p, q, sc);
    return {
      ...i,
      instanceId: idMap.get(i.instanceId)!,
      position: toVec3(p),
      quaternion: toQuat(q),
      groupId,
      groupName: name,
      bound: i.bound ? { ...i.bound, shaft: idMap.get(i.bound.shaft) ?? i.bound.shaft } : undefined,
    };
  });
}
