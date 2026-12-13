// "Strafer-style" example drivetrain built only with the real snap + fasten logic, so loading it is
// also an end-to-end check that holes line up. Works with the real goBILDA catalogue (snap ids come from
// the STEP files, so everything is chosen by geometry) and with the procedural fallback catalogue.
import { Quaternion, Vector3 } from 'three';
import type { CatalogPart, PlacedInstance, SnapPoint } from '../types/cad';
import { anyPerp, compatible, instanceMatrix, mateTransform, toQuat, toVec3, v3, worldSnaps, type WorldSnap } from './snap';
import { chainInstance, checkChain, sprocketOf, TREAD_KINDS, treadOut } from './chain';
import { planJointFasteners, uid } from '../store/useCadStore';
import { buildStarterBot } from './starterBot';

type Cat = Record<string, CatalogPart>;
const pick = (cat: Cat, ...skus: string[]) => skus.find((s) => cat[s]) ?? skus[0];

export type ExampleKind = 'tank' | 'mecanum' | 'xdrive' | 'tread' | 'starterbot';
export const EXAMPLE_KINDS: { kind: ExampleKind; name: string; blurb: string }[] = [
  { kind: 'mecanum', name: 'Mecanum', blurb: '4 × 104 mm GripForce mecanum (40A rollers) — drives, strafes, turns' },
  { kind: 'tank', name: 'Tank', blurb: '4 × 96 mm Rhino traction wheels — pushes hard, can’t strafe' },
  { kind: 'xdrive', name: 'X-drive', blurb: '4 × 96 mm omni wheels on 45° corner channels — fast, strafes' },
  { kind: 'tread', name: 'Tank treads', blurb: '24 mm pitch track sprockets + 48 mm Badlands tracks' },
  { kind: 'starterbot', name: 'StarterBot (mecanum)', blurb: 'goBILDA’s 2026-27 FTC StarterBot on mecanum: miter-gear drive, 7-Gecko intake, servo funnel wheels' },
];

export function exampleSkus(cat: Cat) {
  return {
    OMNI: '3624-0014-0096',
    MEC_L: '3625-0202-0104',
    MEC_R: '3625-0202-0104-R',
    TRACK_SPROCKET: '2401-0014-0012',
    CORNER: '1120-0005-0144',
    /** X-drive: a smaller square (the corner modules stick out) */
    RAIL_X: '1120-0011-0288',
    RAIL: '1120-0013-0336',
    // 13 holes = 336 mm: the end bores land on both rails and the ends finish flush with the rails' outer webs
    // (a longer channel would hang out over the wheels)
    CROSS: '1120-0013-0336',
    MOTOR: '5203-2402-0019',
    HUB: pick(cat, '1309-0016-4008', '1309-0016-0008'),
    WHEEL_L: pick(cat, '3614-0014-0096', '3601-0014-0096', '3625-0001-0096'),
    WHEEL_R: pick(cat, '3614-0014-0096', '3601-0014-0096', '3625-0002-0096'),
  };
}

export const mk = (sku: string, p: Vector3, q: Quaternion, extra: Partial<PlacedInstance> = {}): PlacedInstance => ({
  instanceId: uid(),
  sku,
  position: toVec3(p),
  quaternion: toQuat(q),
  hidden: false,
  ghosted: false,
  ...extra,
});

const key = (p: Vector3) => `${Math.round(p.x * 20)},${Math.round(p.y * 20)},${Math.round(p.z * 20)}`;

/** Count ghost hole faces that land exactly on (opposed) hole faces of the target parts. */
export function coincident(cand: PlacedInstance, part: CatalogPart, against: WorldSnap[]) {
  const set = new Map<string, WorldSnap[]>();
  for (const t of against) (set.get(key(t.pos)) ?? set.set(key(t.pos), []).get(key(t.pos))!).push(t);
  let n = 0;
  for (const s of worldSnaps(cand, part)) if ((set.get(key(s.pos)) ?? []).some((t) => t.normal.dot(s.normal) < -0.999)) n++;
  return n;
}

/** Try every (ghost snap × target snap × quarter turn) and keep the highest-scoring placement. */
export function bestMate(cat: Cat, sku: string, ghostFilter: (s: SnapPoint) => boolean, targets: WorldSnap[], against: WorldSnap[], score: (c: PlacedInstance) => number = () => 0, turns = 4) {
  const part = cat[sku];
  let best: PlacedInstance | null = null;
  let bestScore = -Infinity;
  for (const t of targets)
    for (const g of part.snapPoints.filter((s) => ghostFilter(s) && compatible(s, t.snap)))
      for (let k = 0; k < turns; k++) {
        const m = mateTransform(g, t, (k * 2 * Math.PI) / turns);
        const cand = mk(sku, m.position, m.quaternion, { snapAxis: toVec3(t.normal), snapPivot: toVec3(t.pos) });
        const sc = coincident(cand, part, against) + score(cand);
        if (sc > bestScore) {
          bestScore = sc;
          best = cand;
        }
      }
  return best;
}

/** Where a wheel's motor goes: a bore in a channel web, the face the motor sits on (pointing into the channel). */
export interface MotorSpot {
  bore: WorldSnap;
  face: WorldSnap[];
  /** all snaps of that channel (screw holes the motor face may cover) */
  all: WorldSnap[];
  inward: Vector3;
  wheelSku: string;
}

/** Motor on the face (shaft out through the bore), hub on the shaft, wheel / sprocket bolted to the hub. */
/** `opts.centre`: the point of the part (its frame) that goes on the axle (default: its bore, else its origin);
 * `opts.prefer` adds to the score of each way it could go on the hub. Returns the motor, hub and part placed. */
export function mountWheel(cat: Cat, S: ReturnType<typeof exampleSkus>, spot: MotorSpot, out: PlacedInstance[], hubOut = 0, opts: { centre?: Vector3; prefer?: (c: PlacedInstance) => number } = {}) {
  const prefer = opts.prefer ?? (() => 0);
  const shaftThroughBore = (c: PlacedInstance) => {
    const sh = worldSnaps(c, cat[S.MOTOR]).find((s) => s.snap.male && (s.snap.type === 'rex_8mm' || s.snap.type === 'd_6mm'));
    return sh && sh.pos.distanceTo(spot.bore.pos) < 1e-3 && sh.normal.dot(spot.inward) < -0.99 ? 1000 : 0;
  };
  const motor = bestMate(cat, S.MOTOR, (s) => !s.male && s.type === 'm4_hole' && Math.abs(s.position[1]) < 0.05 && s.normal[1] > 0.99, spot.face, spot.all, shaftThroughBore);
  if (!motor) return;
  out.push(motor);
  const shaft = worldSnaps(motor, cat[S.MOTOR]).find((s) => s.snap.male && (s.snap.type === 'rex_8mm' || s.snap.type === 'd_6mm'))!;
  const d = shaft.normal.clone(); // points outward, along the shaft
  // hub clears the web AND the motor screw heads on its outer face (M4 socket head = 4 mm)
  const webT = 2.5;
  const headH = 4;
  const hubTarget = { pos: shaft.pos.clone().addScaledVector(d, webT + headH + 1 + hubOut), normal: d.clone(), up: anyPerp(d) };
  const hub = cat[S.HUB];
  let bestHub: PlacedInstance | null = null;
  let bestOut = -Infinity;
  for (const g of hub.snapPoints.filter((s) => !s.male && s.type === cat[S.MOTOR].snapPoints.find((m) => m.male)?.type)) {
    const m = mateTransform(g, hubTarget, 0);
    const cand = mk(S.HUB, m.position, m.quaternion, { snapAxis: toVec3(d), snapPivot: toVec3(hubTarget.pos) });
    // prefer the orientation whose pattern face is the outermost face along the shaft
    const pat = worldSnaps(cand, hub).filter((s) => s.snap.type === 'hub_pattern_16mm' && s.normal.dot(d) > 0.99);
    const outMost = pat.length ? Math.max(...pat.map((s) => s.pos.dot(d))) : -1e9;
    if (outMost > bestOut) {
      bestOut = outMost;
      bestHub = cand;
    }
  }
  if (!bestHub) return;
  out.push(bestHub);
  const hubSnaps = worldSnaps(bestHub, hub);
  const face = hubSnaps.filter((s) => s.snap.type === 'hub_pattern_16mm' && s.normal.dot(d) > 0.99);
  const wheelSku = spot.wheelSku;
  if (!cat[wheelSku]?.snapPoints.length) return;
  const onAxis = (p: Vector3) => p.clone().sub(hubTarget.pos).cross(d).length() < 1e-3;
  const axisLine = (c: PlacedInstance) => {
    // the wheel's 14 mm bore / REX bore (a track sprocket: its middle) must sit on the shaft axis
    const bores = worldSnaps(c, cat[wheelSku]).filter((s) => s.snap.type === 'bearing_14mm' || s.snap.type === 'rex_8mm');
    if (!bores.length) return onAxis(v3(c.position)) ? 500 : 0;
    return bores.some((b) => onAxis(b.pos)) ? 500 : 0;
  };
  // any hub orientation: each (hub hole, wheel hole) pair, turned about the hole so the wheel's centre lands on the axle
  const wp = cat[wheelSku];
  const centreLocal = opts.centre?.clone() ?? (() => {
    const b = wp.snapPoints.find((x) => x.type === 'bearing_14mm' || x.type === 'rex_8mm');
    return b ? v3(b.position) : new Vector3();
  })();
  /** corners of a part's bounds box, placed */
  const corners = (part: CatalogPart, inst: PlacedInstance) => {
    const b = part.bounds!;
    const M = instanceMatrix(inst);
    const out: Vector3[] = [];
    for (const x of [b[0][0], b[1][0]]) for (const y of [b[0][1], b[1][1]]) for (const z of [b[0][2], b[1][2]]) out.push(new Vector3(x, y, z).applyMatrix4(M));
    return out;
  };
  // the hub's outer face, along the axle from where it sits
  const hubFace = hub.bounds ? Math.max(...corners(hub, bestHub).map((p) => p.sub(hubTarget.pos).dot(d))) : 0;
  /** how deep the part's box runs back into the hub along the axle (penalty) */
  const hasBore = wp.snapPoints.some((x) => x.type === 'bearing_14mm' || x.type === 'rex_8mm');
  const hubOverlap = (c: PlacedInstance) => {
    // (a wheel with a bore wraps round its hub; only a bore-less part like a flywheel disc must sit clear of it)
    if (!wp.bounds || hasBore) return 0;
    const lo = Math.min(...corners(wp, c).map((p) => p.sub(hubTarget.pos).dot(d)));
    return lo < hubFace - 0.5 ? (hubFace - lo) * 20 : 0;
  };
  let wheel: PlacedInstance | null = null;
  let wScore = -Infinity;
  for (const t of face)
    for (const g of wp.snapPoints.filter((x) => !x.male && x.type === 'm4_hole' && compatible(x, t.snap))) {
      const m = mateTransform(g, t, 0);
      const c0 = centreLocal.clone().applyQuaternion(m.quaternion).add(m.position).sub(t.pos);
      const foot = hubTarget.pos.clone().sub(t.pos);
      foot.addScaledVector(d, -foot.dot(d) + c0.dot(d));
      const a0 = c0.clone().addScaledVector(d, -c0.dot(d)), a1 = foot.clone().addScaledVector(d, -foot.dot(d));
      if (Math.abs(a0.length() - a1.length()) > 0.05) continue;
      const th = Math.atan2(a0.clone().cross(a1).dot(d), a0.dot(a1));
      const R = new Quaternion().setFromAxisAngle(d, th);
      const pos = m.position.clone().sub(t.pos).applyQuaternion(R).add(t.pos);
      const cand = mk(wheelSku, pos, R.multiply(m.quaternion), { snapAxis: toVec3(d), snapPivot: toVec3(t.pos) });
      // (outside the hub, not through it: a part bolted by holes on one face sits on that face)
      const sc = coincident(cand, wp, hubSnaps) + axisLine(cand) + prefer(cand) - hubOverlap(cand);
      if (sc > wScore) {
        wScore = sc;
        wheel = cand;
      }
    }
  if (wheel) out.push(wheel);
}

/**
 * Example drivetrains, built only from goBILDA parts with the real snap + fasten logic:
 * - tank: 2 rails, 2 cross members, a motor + hub + 96 mm Rhino wheel at each corner
 * - mecanum: the same with 104 mm GripForce mecanum wheels (Left front-left + back-right: an X seen from above)
 * - xdrive: the frame up on the rails, a short channel under each corner turned 45° (the goBILDA pattern repeats every
 *   45° round a bore), a motor + 96 mm omni wheel in it, axle pointing out along the diagonal
 * - tread: 12T track sprockets on the motors, a 48 mm Badlands track round each side (drawn with the Tread tool)
 */
export function buildExampleRobot(cat: Cat, kind: ExampleKind = 'tank'): PlacedInstance[] {
  if (kind === 'starterbot') return buildStarterBot(cat);
  const S = exampleSkus(cat);
  const RAIL = kind === 'xdrive' ? S.RAIL_X : S.RAIL;
  const CROSS = kind === 'xdrive' ? S.RAIL_X : S.CROSS;
  const railZ = kind === 'xdrive' ? 120 : 144;
  const crossX = kind === 'xdrive' ? 96 : 120;
  const cornerX = kind === 'xdrive' ? 120 : 144;
  for (const s of [RAIL, CROSS, S.MOTOR, S.HUB]) if (!cat[s]?.snapPoints.length) throw new Error(`example needs ${s} with snap points`);
  const out: PlacedInstance[] = [];
  const rx = (deg: number) => new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), (deg * Math.PI) / 180);
  const near = (a: Vector3, b: Vector3, tol = 1e-3) => a.distanceTo(b) < tol;
  const radius = (sku: string) => {
    const b = cat[sku]?.bounds;
    return b ? Math.max(b[1][1] - b[0][1], b[1][2] - b[0][2]) / 2 : 48;
  };
  const wheelL = kind === 'mecanum' ? S.MEC_L : kind === 'xdrive' ? S.OMNI : kind === 'tread' ? S.TRACK_SPROCKET : S.WHEEL_L;
  const wheelR = kind === 'mecanum' ? S.MEC_R : kind === 'xdrive' ? S.OMNI : kind === 'tread' ? S.TRACK_SPROCKET : S.WHEEL_R;
  for (const s of [wheelL, wheelR]) if (!cat[s]) throw new Error(`example needs ${s}`);
  // axle height: the wheel radius (a track sprocket: its pitch radius + how far the track sits outside it)
  const treadSku = TREAD_KINDS.find((k) => k.sku === '2400-0048-0001')!;
  const axleH = kind === 'tread' ? Math.round(24 / (2 * Math.sin(Math.PI / 12)) + treadOut(treadSku) + 0.5) : Math.round(radius(wheelL));
  // X-drive: the rails sit a channel higher, the corner channels (axle height) hang under them
  const railH = kind === 'xdrive' ? axleH + 48 : axleH;

  // side rails: web faces outward (±Z), flanges horizontal, bores at axle height
  const R1 = mk(RAIL, new Vector3(0, railH, -railZ), rx(90));
  const R2 = mk(RAIL, new Vector3(0, railH, railZ), rx(-90));
  out.push(R1, R2);
  const r1 = worldSnaps(R1, cat[RAIL]);
  const r2 = worldSnaps(R2, cat[RAIL]);

  // cross members on the rails' top flanges, bore on bore, spanning to the far rail
  for (const x of [-crossX, crossX]) {
    const t = r1.filter((s) => s.snap.type === 'bearing_14mm' && s.normal.y > 0.99 && Math.abs(s.pos.x - x) < 1e-3 && s.pos.y > railH + 20);
    const reachesR2 = (c: PlacedInstance) =>
      worldSnaps(c, cat[CROSS]).some((s) => s.snap.type === 'bearing_14mm' && r2.some((q) => q.snap.type === 'bearing_14mm' && near(q.pos, s.pos))) ? 1000 : 0;
    const cross = bestMate(cat, CROSS, (s) => s.type === 'bearing_14mm' && s.normal[1] < -0.99, t, [...r1, ...r2], reachesR2);
    if (cross) out.push(cross);
  }

  const spots: MotorSpot[] = [];
  if (kind !== 'xdrive') {
    // motors inside the rails, face on the web's inner face, shaft out through the 14 mm bore
    for (const [rs, side] of [[r1, -1], [r2, 1]] as const)
      for (const x of [-144, 144]) {
        const inward = new Vector3(0, 0, -side);
        const bore = rs.find((s) => s.snap.type === 'bearing_14mm' && s.normal.dot(inward) > 0.99 && Math.abs(s.pos.x - x) < 1e-3 && Math.abs(s.pos.y - axleH) < 1e-3);
        if (!bore) continue;
        const face = rs.filter((s) => s.snap.type === 'm4_hole' && s.normal.dot(inward) > 0.99 && s.pos.distanceTo(bore.pos) < 13);
        // mecanum: Left wheels front-left + back-right (x · z < 0), rollers forming an X seen from above
        const left = kind === 'mecanum' ? x * side < 0 : x * side > 0;
        spots.push({ bore, face, all: rs, inward, wheelSku: left ? wheelL : wheelR });
      }
  } else {
    const corner = cat[S.CORNER];
    if (!corner?.snapPoints.length) throw new Error(`example needs ${S.CORNER} with snap points`);
    for (const [rs, side] of [[r1, -1], [r2, 1]] as const)
      for (const x of [-cornerX, cornerX]) {
        // the rail's bottom-flange bore near its end
        const under = rs.filter((s) => s.snap.type === 'bearing_14mm' && s.normal.y < -0.99 && Math.abs(s.pos.x - x) < 1e-3).sort((a, b) => a.pos.y - b.pos.y)[0];
        if (!under) continue;
        // out along the diagonal: the corner channel's web faces that way, its middle top-flange bore on the rail's
        const diag = new Vector3(Math.sign(x), 0, side).normalize();
        let best: PlacedInstance | null = null;
        let bestSc = -Infinity;
        for (const g of corner.snapPoints.filter((s) => s.type === 'bearing_14mm' && Math.abs(s.position[0]) < 1e-3))
          for (let k = 0; k < 8; k++) {
            const m = mateTransform(g, { pos: under.pos, normal: under.normal, up: new Vector3(1, 0, 0) }, (k * Math.PI) / 4);
            const cand = mk(S.CORNER, m.position, m.quaternion, { snapAxis: toVec3(under.normal), snapPivot: toVec3(under.pos) });
            const ws = worldSnaps(cand, corner);
            // its web bores (horizontal normals) at axle height, facing along the diagonal, the channel below the rail
            const web = ws.filter((s) => s.snap.type === 'bearing_14mm' && Math.abs(s.normal.y) < 0.01 && s.normal.dot(diag) > 0.99 && Math.abs(s.pos.y - axleH) < 1);
            // the web on the OUTSIDE (the channel opens toward the robot's middle): the motor sits inside, its shaft out
            const outside = web.some((s) => s.pos.clone().sub(m.position).dot(diag) > 10) ? 2000 : 0;
            // …and open toward the middle (flanges level, like the rails): the motor runs out of the open side, not
            // through a far wall
            const opensIn = new Vector3(0, 1, 0).applyQuaternion(m.quaternion).dot(diag) < -0.9 ? 3000 : 0;
            const sc = (web.length ? 1000 : 0) + outside + opensIn - Math.abs(m.position.y - axleH) + coincident(cand, corner, rs);
            if (sc > bestSc) {
              bestSc = sc;
              best = cand;
            }
          }
        if (!best) continue;
        out.push(best);
        const cs = worldSnaps(best, corner);
        const inward = diag.clone().negate();
        // the motor on the OUTER wall, at the channel's end bore (48 mm along it, the same way round at every corner):
        // clear of the screws that hold the channel to the rail, and its wheel clear of the rail
        const along = new Vector3(diag.z, 0, -diag.x);
        const bore = cs
          .filter((s) => s.snap.type === 'bearing_14mm' && s.normal.dot(inward) > 0.99 && Math.abs(s.pos.y - axleH) < 1)
          .sort((a, b) => Math.abs(a.pos.clone().sub(under.pos).dot(along) - 48) - Math.abs(b.pos.clone().sub(under.pos).dot(along) - 48) || b.pos.dot(diag) - a.pos.dot(diag))[0];
        if (!bore) continue;
        const face = cs.filter((s) => s.snap.type === 'm4_hole' && s.normal.dot(inward) > 0.99 && s.pos.distanceTo(bore.pos) < 13);
        spots.push({ bore, face, all: cs, inward, wheelSku: S.OMNI });
      }
  }
  // (a track sprocket rides 6 mm further out on the shaft, so the 48 mm track clears the rail; the 104 mm mecanum
  // wheels are wider than the Rhinos and the X-drive's omni wheels sit right by the rail ends: out a little too)
  for (const spot of spots) mountWheel(cat, S, spot, out, kind === 'tread' ? 6 : kind === 'mecanum' || kind === 'xdrive' ? 4 : 0);

  out.push(...planJointFasteners(out, cat, null, 4).added);
  if (kind === 'tread') {
    // a track round the two sprockets on each side
    for (const side of [-1, 1]) {
      const sp = out.filter((i) => i.sku === S.TRACK_SPROCKET && Math.sign(i.position[2]) === side).map((i) => sprocketOf(i, cat[i.sku])!).filter(Boolean);
      if (sp.length === 2) {
        const [a, b] = sp.sort((p, q) => p.c.x - q.c.x);
        if (checkChain(a, b).ok) out.push(chainInstance(a, b, treadSku.sku, uid()));
      }
    }
  }
  return out;
}
