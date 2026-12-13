// goBILDA FTC StarterBot (2026-2027 preseason), mecanum version: "StarterBot Base with Mecanum Wheels", built from
// the FTC Starter Kit (3200-4008-2627) + Strafer chassis (3209-0001-0007) + 2 Flat Pattern Mounts, laid out from
// goBILDA's assembly instructions (part positions measured off its drawings).
//
// Frame: X forward, Y up, Z to the robot's right (like the example drivetrains). The two 15-hole rails run front to
// back with their webs up; each wheel turns on a hub-shaft through both rail flanges, driven through a pair of miter
// gears inside the rail: the back motors stand on the rails, the front ones lie inside them. Up front: a passive
// 16-roller bar between the rails and a gecko-wheel intake (50.9:1 motor, 100T -> 20T up to the 7-wheel roller), with
// a servo-spun 72 mm Gecko funnel wheel at each front corner.
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { CatalogPart, PlacedInstance } from '../types/cad';
import { mk } from './example';
import { planJointFasteners } from '../store/useCadStore';

type Cat = Record<string, CatalogPart>;

export const STARTERBOT_SKUS = {
  RAIL: '1120-0015-0384',
  LOW10: '1121-0010-0264',
  CH8: '1120-0008-0216',
  LOW1: '1121-0001-0048',
  MINI3: '1143-0003-0096',
  HUBSHAFT: '2110-0608-0002',
  MITER: '2320-4008-0024',
  MOTOR: '5203-2402-0019',
  MOTOR51: '5203-2402-0051',
  FLATMOUNT: '1222-0001-0001',
  QUAD: '1201-0043-0002',
  BATTERY: '1209-0001-0001',
  SHAFT264: '2106-4008-2640',
  SHAFT240: '2106-4008-2400',
  ROLLER: '3618-4008-0016',
  GECKO48: '3613-4008-0048',
  GECKO72: '3613-0014-0072',
  GEAR100: '2302-0014-0100',
  GEAR20: '2303-4008-0020',
  HUB: '1309-0016-4008',
  BEARING: '1611-0514-0008',
  COLLAR: '2920-0001-4008',
  SPACER12: '1522-0010-0120',
  SERVOBLOCK: '3217-0001-2501',
  SERVO: '2000-0025-0003',
  MEC_L: '3625-0202-0104',
  MEC_R: '3625-0202-0104-R',
  NUT: '2812-0004-0007',
};
const S = STARTERBOT_SKUS;

const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
/** rotation taking the part's local x, y, z axes onto these world directions */
const basis = (x: Vector3, y: Vector3, z: Vector3) => new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z));
const neg = (v: Vector3) => v.clone().negate();

/** the part with its local point `local` at world `at` */
function put(out: PlacedInstance[], sku: string, q: Quaternion, at: [number, number, number], local: [number, number, number] = [0, 0, 0]) {
  const p = new Vector3(...at).sub(new Vector3(...local).applyQuaternion(q));
  const inst = mk(sku, p, q);
  out.push(inst);
  return inst;
}

export function buildStarterBot(cat: Cat): PlacedInstance[] {
  for (const s of [S.RAIL, S.HUBSHAFT, S.MOTOR, S.MEC_L]) if (!cat[s]) throw new Error(`StarterBot needs ${s}`);
  const out: PlacedInstance[] = [];
  const AXLE = 52; // 104 mm mecanum: axle at its radius
  const RAIL_Z = 156; // rail centre lines: 264 mm between their inner faces (the 10-hole low channels fit between)
  const TOP = AXLE + 24; // top of the rails (web up)
  const BACK_AXLE = -120, FRONT_AXLE = 144; // 72 mm from the back end, 48 mm from the front end

  // ---- frame: rails (web up, open side down), the back cross member standing, the middle one lying flat
  for (const side of [-1, 1]) put(out, S.RAIL, basis(X, neg(Y), neg(Z)), [0, AXLE, side * RAIL_Z]);
  put(out, S.LOW10, basis(Z, X, Y), [-192 + 6, AXLE, 0]); // web at the very back, flanges pointing forward
  put(out, S.LOW10, basis(Z, neg(Y), X), [-88, TOP - 6, 0]); // web flush with the rail tops

  // ---- drive corners
  for (const side of [-1, 1])
    for (const ax of [BACK_AXLE, FRONT_AXLE]) {
      const out1 = new Vector3(0, 0, side); // outward along the axle
      const qShaft = basis(X, out1, X.clone().cross(out1)); // hub-shaft: local +Y (towards its hub) outward
      // the shoulder on the outer bearing (flange 1 mm proud of the rail's outer face)
      put(out, S.HUBSHAFT, qShaft, [ax, AXLE, side * (RAIL_Z + 24 + 1)]);
      for (const z of [RAIL_Z + 24, RAIL_Z - 24]) {
        // flanged bearings, flange on the outside of each wall
        const n = z > RAIL_Z ? out1 : neg(out1);
        put(out, S.BEARING, basis(X, n, X.clone().cross(n)), [ax, AXLE, side * z]);
      }
      // miter gear on the hub-shaft (inner half of the rail) meshing with one on the motor (axes meet at the rail's middle)
      put(out, S.MITER, qShaft, [ax, AXLE, side * (RAIL_Z - 13)]);
      if (ax === BACK_AXLE) {
        // motor standing on a flat pattern mount on the rail, shaft down through the web
        put(out, S.FLATMOUNT, new Quaternion(), [ax, TOP, side * RAIL_Z]);
        put(out, S.MOTOR, basis(X, neg(Y), neg(Z)), [ax, TOP + 6, side * RAIL_Z]);
        put(out, S.MITER, new Quaternion(), [ax, AXLE + 13, side * RAIL_Z]);
      } else {
        // motor lying inside the rail, shaft forward through a quad block mount
        const qm = basis(neg(Y), X, Z);
        put(out, S.QUAD, qm, [ax - 38, AXLE, side * RAIL_Z]);
        put(out, S.MOTOR, qm, [ax - 38, AXLE, side * RAIL_Z]);
        put(out, S.MITER, qm, [ax - 13, AXLE, side * RAIL_Z]);
      }
      // mecanum on the hub (from its shallow side): Left wheels front-left + back-right, rollers forming an X
      const left = ax * side < 0;
      put(out, left ? S.MEC_L : S.MEC_R, basis(out1, Y, out1.clone().cross(Y)), [ax, AXLE, side * (RAIL_Z + 25 + 20)], [-5.85, 0, 0]);
    }

  // ---- battery in its mount on top of the left rail
  put(out, S.BATTERY, basis(Z, neg(Y), X), [-24, TOP, -RAIL_Z], [0, 20, 0]);

  // ---- passive roller bar between the rails, low at the front
  put(out, S.SHAFT264, basis(X, Z, neg(Y)), [126, 40, 0]);
  for (let i = 0; i < 16; i++) put(out, S.ROLLER, basis(Z, Y, neg(X)), [126, 40, -120 + i * 16]);

  // ---- gecko intake: 8-hole channel (web up) with the 50.9:1 motor inside, a 3-hole mini channel as each end
  // plate, 7 × 48 mm Geckos on a 240 mm shaft below; outside the right plate a Sonic Hub + 100T on the motor drives a
  // 20T on the roller shaft (MOD 0.8: 48 mm apart, 5:1 up)
  const IX = 193, IY = AXLE + 24; // channel centre / motor axis
  const GY = IY - 48; // roller shaft
  put(out, S.CH8, basis(Z, neg(Y), X), [IX, IY, 0]);
  put(out, S.MOTOR51, basis(X, Z, neg(Y)), [IX, IY, 108]);
  for (const side of [-1, 1]) {
    const o = new Vector3(0, 0, side);
    put(out, S.MINI3, basis(Y, o, Y.clone().cross(o)), [IX, AXLE, side * (108 + 6)]);
  }
  put(out, S.SHAFT240, basis(X, neg(Z), Y), [IX, GY, 11]); // (E-clip end on the left)
  for (let i = 0; i < 7; i++) put(out, S.GECKO48, basis(Z, Y, neg(X)), [IX, GY, -84 + i * 28]);
  for (let i = 0; i < 6; i++) put(out, S.SPACER12, basis(X, Z, neg(Y)), [IX, GY, -70 + i * 28]);
  for (const side of [-1, 1]) put(out, S.COLLAR, basis(X, Z, neg(Y)), [IX, GY, side * 100]);
  put(out, S.HUB, basis(X, Z, neg(Y)), [IX, IY, 117]);
  put(out, S.GEAR100, basis(X, Z, neg(Y)), [IX, IY, 125.5]);
  put(out, S.GEAR20, basis(X, Z, neg(Y)), [IX, GY, 124.5]);

  // ---- funnel wheels: a 1-hole low channel on each rail's front end, a Compact ServoBlock hanging under it upside
  // down (its servo's body poking up out of it), a 72 mm Gecko spinning flat under the block's hub
  for (const side of [-1, 1]) {
    const PX = 220, PZ = side * 165, BT = 59.7; // block top (its local y = 0 face, upside down)
    // (web down on the rail, its end holes on the rail's last bore)
    put(out, S.LOW1, basis(X, Y, Z), [176, TOP + 6, side * RAIL_Z]);
    const qb = side > 0 ? basis(X, neg(Y), neg(Z)) : basis(neg(X), neg(Y), Z);
    const at = (l: [number, number, number]) => new Vector3(...l).applyQuaternion(qb).add(new Vector3(PX, BT, PZ));
    put(out, S.SERVOBLOCK, qb, [PX, BT, PZ]);
    // servo tabs on the block's servo-mount holes (48 mm apart along the block), spline under the hub at z −12
    const qs = qb.clone().multiply(basis(Z, Y, neg(X)));
    const so = at([0, 6.3, -12]);
    put(out, S.SERVO, qs, [so.x, so.y, so.z]);
    const hub = at([0, 30.65, -12]);
    put(out, S.GECKO72, basis(Y, Z, X), [hub.x, 15, hub.z]);
  }

  // screws where structural parts overlap hole on hole (motors, gears and shafts are held by their own hardware)
  const STRUCT = new Set([S.RAIL, S.LOW10, S.CH8, S.MINI3, S.LOW1, S.BATTERY, S.SERVOBLOCK]);
  const bolted = planJointFasteners(out.filter((i) => STRUCT.has(i.sku)), cat, null, 4).added;
  out.push(...bolted);
  return out;
}
