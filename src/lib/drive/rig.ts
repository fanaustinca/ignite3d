// Live Test (beta): turn a CAD build into a "rig" a physics sim can drive.
//
// Parts are merged into rigid bodies (bolted joints, bearings in their seats, hubs locked on shafts, anything
// touching), then bodies are linked by revolute joints (shaft in a bearing / 14 mm bore, motor output, servo
// spline). Gears in mesh and chains/belts between coplanar sprockets/pulleys couple joint speeds. Motors and
// servos drive what they turn; wheels touching the floor become the drivetrain.
//
// Everything is tolerant: aligned holes count as joined even without screws, parts that are not attached to
// anything ride along with whatever they touch (or the chassis), and anything that can't be understood is held
// fixed and listed in `notes` instead of failing.
import { Box3, Matrix4, Quaternion, Vector3 } from 'three';
import type { CatalogPart, PlacedInstance } from '../../types/cad';
import { distToLine, instanceMatrix, q4, v3, worldSnaps, type WorldSnap } from '../snap';
import { plausibleMesh, spinAxisLocal, spinCentreLocal, toothCentreLocal, toothInfo, type ToothInfo } from './partInfo';
import { chainKind, isChainSku, isTreadSku, resolveChains, treadOut, type ResolvedChain } from '../chain';
import { isGameElement } from '../gameElements';
import { holderDims } from '../tubing';
import { isTurret, splitTurret, turretGeom } from './turret';

// ------------------------------------------------------------------ part classes
const pre = (sku: string, l: string[]) => l.some((p) => sku.startsWith(p));
export const isScrew = (p: CatalogPart) => pre(p.sku, ['2800-', '2802-', '2804-', '2813-', '2822-']) || (/screw/i.test(p.name) && p.category === 'Fasteners & Spacers' && !/lead screw/i.test(p.name));
export const isNut = (p: CatalogPart) => /lock ?nut|\bnut\b/i.test(p.name) && !/lead screw|gorail|hurricane/i.test(p.name);
// (a "REX Shaft with E-Clip" is a shaft, not an e-clip)
export const isHardware = (p: CatalogPart) => isScrew(p) || isNut(p) || (/washer|set screw|shim|e-clip|retaining ring/i.test(p.name) && !/shaft|standoff|spacer/i.test(p.name));
export const isShaft = (p: CatalogPart) => pre(p.sku, ['2100-', '2101-', '2102-', '2105-', '2106-', '2109-', '2110-', '3501-', '1910-', '1911-', '1922-', '1923-']) || /\bshaft\b/i.test(p.name) && !/motor|coupler|collar|hub(?! shaft)|bearing|spacer/i.test(p.name);
// goBILDA's 96 / 140 mm mecanum wheels have "Bearing Supported Rollers" in their name: they are wheels, not bearings
const NOT_A_BEARING = /bearing supported|mount for/i;
export const isBearing = (p: CatalogPart) => /^16\d\d-/.test(p.sku) || (/bearing|pillow/i.test(p.name) && !NOT_A_BEARING.test(p.name));
export const isMotor = (p: CatalogPart) => p.category === 'Motors & Servos' && /motor/i.test(p.name) && !/mount|bracket|horn|arm|clamp|cable|encoder only/i.test(p.name);
export const isServo = (p: CatalogPart) => p.category === 'Motors & Servos' && /servo\b/i.test(p.name) && !/plate|frame|bracket|arm|hub|shaft|horn|spline|block|mount|extension|cable|programmer|tester/i.test(p.name);
/** goBILDA ServoBlocks hold the servo (and carry its output on bearings): part of the frame, not the output */
export const isServoBlock = (p: CatalogPart) => /servo\s*block/i.test(p.name);
/** goBILDA 1504 pattern spacers: rings that lift a motor / plate off its mount (bolted, never turning on a shaft). */
export const isPatternSpacer = (p: CatalogPart) => /pattern spacer/i.test(p.name);
// "…For Standard Size H25T Spline Servo" names the servo a block / plate fits, not a spline part
const isSpline = (p: CatalogPart) => /spline/i.test(p.name) && !isServoBlock(p) && !/for .*spline servo/i.test(p.name);
const isSlide = (p: CatalogPart) => /viper|linear slide|slide kit|slide rail|drawer slide/i.test(p.name);

/** Free speed (RPM at 12 V) and stall torque (N·m) of a goBILDA-style planetary motor, from its name. */
export function motorSpec(p: CatalogPart) {
  const rpm = Number(/([\d.]+)\s*RPM/i.exec(p.name)?.[1]) || 312;
  // 5203/5202 Yellow Jacket: stall ≈ 0.155 N·m at the 6000 RPM motor, × gear ratio, ~85 % gearbox efficiency
  const ratio = 6000 / rpm;
  return { rpm, freeRadS: (rpm * 2 * Math.PI) / 60, stallNm: 0.155 * ratio * 0.85 };
}
export function servoSpec(p: CatalogPart) {
  const n = p.name;
  const range = /5-Turn/i.test(n) ? 1800 : /180°/.test(n) ? 180 : /Axon/i.test(n) ? 355 : 300;
  const degPerS = /Super Speed/i.test(n) ? 1100 : /Speed/i.test(n) ? 600 : 290;
  return { rangeDeg: range, degPerS, continuous: false };
}

export interface WheelInfo {
  radius: number; // mm
  width: number; // mm
  mecanum: 0 | 1 | -1; // hand: +1 = Left (FL/BR), -1 = Right
  omni: boolean;
  /** Squish (mm) of the tread: gecko / soft intake wheels give a lot. */
  squish: number;
  /** Friction coefficient of the tread on a game element: soft silicone / rubber (gecko, intake rollers, Vector
   * intake wheels, surgical tubing) is very grippy. */
  grip: number;
}
export function wheelInfo(p: CatalogPart): WheelInfo | null {
  if (p.category !== 'Wheels' && !/wheel|roller/i.test(p.name)) return null;
  // a part named after the wheel it goes with — a wheel fender / guard / cover / mount, a roller bracket — is not a wheel
  if (p.category !== 'Wheels' && /fender|guard|cover|mount|bracket|cradle|shield|housing|plate|frame|arm\b/i.test(p.name)) return null;
  const b = p.bounds ?? [[-10, -10, -10], [10, 10, 10]];
  const radius = Math.max(b[1][1] - b[0][1], b[1][2] - b[0][2]) / 2;
  const width = b[1][0] - b[0][0];
  const n = p.name;
  const mec = /mecanum/i.test(n);
  // drive mecanum: Left/Right by the FTC convention (Left = front-left & back-right).
  // Vector intake wheels: their little rollers are soft and barely turn — they grip like a solid tread
  const hand: 0 | 1 | -1 = !mec || /intake/i.test(n) ? 0 : /\bRight\b/i.test(n) ? -1 : 1;
  const duro = Number(/(\d+)A Durometer/i.exec(n)?.[1]) || (/gecko|compliant|intake/i.test(n) ? 30 : 70);
  const softness = duro <= 20 ? 0.22 : duro <= 35 ? 0.16 : duro <= 50 ? 0.08 : 0.03;
  const grip = duro <= 20 ? 2.2 : duro <= 35 ? 1.9 : duro <= 50 ? 1.5 : 1.0;
  // surgical tubing: the flaps fold right back, only the printed holder is hard
  if (p.tubing) return { radius, width, mecanum: 0, omni: false, squish: Math.min(40, holderDims(p.tubing).out * (duro <= 40 ? 1 : 0.8)), grip: p.tubing.duro >= 45 ? 1.7 : 2.0 };
  return { radius, width, mecanum: hand, omni: /omni/i.test(n), squish: Math.min(8, radius * softness), grip };
}

// ------------------------------------------------------------------ rig types
export interface RigPart {
  instanceId: string;
  sku: string;
  part: CatalogPart;
  inst: PlacedInstance;
}
export interface RigBody {
  id: number;
  parts: RigPart[];
  mass: number; // g
  /** Parent body (null = chassis). */
  parent: number | null;
  /** Revolute joint to the parent, in CAD world coordinates at rest (mm). */
  axis?: Vector3;
  pivot?: Vector3;
  /** What drives this joint. */
  drive?: { actuator: number; ratio: number };
  /** Everything on it is round about the joint axis (wheels, rollers, gears, hubs): it spins, never "moves". */
  round: boolean;
  /** Drive wheels on this body (touching the floor). */
  wheels: RigWheel[];
  /** Intake-style rollers (wheels not on the floor) that grab game elements. */
  rollers: RigRoller[];
  label: string;
  /** A joint with no motor whose parts hang off to one side (a dropped intake, a flip-out arm): it swings under
   * gravity in the sim and rests on its stops / the floor. */
  passive?: boolean;
}
export interface RigWheel {
  instanceId: string;
  info: WheelInfo;
  /** Wheel centre and axle in CAD world (mm, at rest). */
  centre: Vector3;
  axle: Vector3;
  /** Roller direction at the floor for mecanum (world, at rest), unit, in the ground plane. */
  roller?: Vector3;
  /** a contact patch of a tread (track / belt) drawn with the Tread tool: that tread's instance id */
  tread?: string;
  /** swerve: the body that steers this wheel (turned about a vertical axis by its own motor / servo) */
  steer?: number;
}
export interface RigRoller {
  instanceId: string;
  centre: Vector3;
  axle: Vector3;
  radius: number;
  width: number;
  squish: number;
  grip: number;
}
export interface Actuator {
  id: number;
  kind: 'motor' | 'servo';
  instanceId: string;
  name: string;
  /** body that the motor output / servo spline turns (null: nothing attached) */
  body: number | null;
  /** turret: a turntable turned to any angle (360°, aims itself); steer: turns a swerve module's wheel */
  role: 'drive' | 'spinner' | 'arm' | 'turret' | 'steer' | 'idle';
  label: string;
  freeRadS: number;
  stallNm: number;
  rangeDeg?: number;
  degPerS?: number;
  /** servo set to (or guessed as) continuous rotation: turns at a set speed, no end stops */
  continuous?: boolean;
}
export interface Coupling {
  a: number;
  b: number;
  /** ω_b = ratio · ω_a (relative to their parents) */
  ratio: number;
  kind: 'gear' | 'chain' | 'belt' | 'miter';
}
export interface Rig {
  bodies: RigBody[];
  actuators: Actuator[];
  couplings: Coupling[];
  /** Lowest point of the robot (mm, CAD world Y). */
  groundY: number;
  /** Robot mass (g) and centre of gravity (CAD world mm). */
  mass: number;
  cog: Vector3;
  drive: { kind: DriveKind; wheels: number; motors: number };
  /** Chains drawn with the Chain tool, with the bodies of their two sprockets. */
  chains: { rc: ResolvedChain; a: number; b: number }[];
  notes: string[];
  /** Parts left out because they don't touch the robot (an assembly placed in the air, not attached yet). */
  detached: string[];
}

export type DriveKind = 'mecanum' | 'tank' | '6wd' | 'tread' | 'omni' | 'x-drive' | 'swerve' | 'none';
export const DRIVE_LABEL: Record<DriveKind, string> = {
  mecanum: 'Mecanum',
  tank: 'Tank / differential',
  '6wd': '6-wheel tank (6WD)',
  tread: 'Tank treads',
  omni: 'Omni (H / + drive)',
  'x-drive': 'X-drive',
  swerve: 'Swerve',
  none: 'No drivetrain found',
};
export type RoleOverride = 'spinner' | 'arm' | 'drive' | 'turret';
/** an arm-like actuator: turned to a position (arm, turret, swerve steering), not spun */
export const armLike = (a: { role: string }) => a.role === 'arm' || a.role === 'turret' || a.role === 'steer';
/** A servo runs as continuous rotation (speed / direction) or as a normal position servo (an angle). */
export type ServoMode = 'cr' | 'position';
export interface RigOptions {
  /** Per servo instance id: continuous rotation or position (beats the guess from its name). */
  servoModes?: Record<string, ServoMode>;
  /** Per motor / servo instance id: what the user says it is (beats the guess). */
  roles?: Record<string, RoleOverride>;
  /** Keep assemblies that don't touch the robot (tests build mechanisms in the air next to a drivetrain). */
  keepDetached?: boolean;
}

class DSU {
  p: number[];
  constructor(n: number) {
    this.p = Array.from({ length: n }, (_, i) => i);
  }
  find(x: number): number {
    while (this.p[x] !== x) x = this.p[x] = this.p[this.p[x]];
    return x;
  }
  /** the joins that actually merged two groups, with why: Live Test explains a wheel that doesn't turn from these */
  edges: { a: number; b: number; why: string }[] = [];
  union(a: number, b: number, why = '') {
    if ((globalThis as { __rigDebug?: (a: number, b: number, why: string) => void }).__rigDebug) (globalThis as unknown as { __rigDebug: (a: number, b: number, why: string) => void }).__rigDebug(a, b, why);
    const ra = this.find(a), rb = this.find(b);
    if (ra !== rb) {
      this.p[ra] = rb;
      this.edges.push({ a, b, why });
    }
  }
}

const BOLT = new Set(['m4_hole', 'hub_pattern_16mm']);
const BORE = new Set(['rex_8mm', 'd_6mm']);

interface Node {
  rp: RigPart;
  snaps: WorldSnap[];
  box: Box3;
  m: Matrix4;
  q: Quaternion;
}

/** Shaft axis of a shaft-like part: its Y axis (shafts / standoffs are canonical along Y). */
function shaftAxis(n: Node) {
  const b = n.rp.part.bounds;
  const d = new Vector3(0, 1, 0).applyQuaternion(n.q).normalize();
  return { o: v3(n.rp.inst.position), d, lo: b ? b[0][1] : -20, hi: b ? b[1][1] : 20 };
}

export function buildRig(instances: PlacedInstance[], catalog: Record<string, CatalogPart>, opts: RigOptions = {}): Rig {
  const notes: string[] = [];
  const nodes: Node[] = [];
  for (const inst of instances) {
    // (zip ties aren't bodies: they tie two parts into one — below)
    if (inst.hidden || isChainSku(inst.sku) || isGameElement(inst.sku) || inst.tie) continue;
    const part = catalog[inst.sku];
    if (!part) continue;
    const m = instanceMatrix(inst);
    const pieces = isTurret(part) ? splitTurret(part) : [{ piece: '', part }];
    for (const { piece, part: pp } of pieces) {
      const b = pp.bounds ? new Box3(v3(pp.bounds[0]), v3(pp.bounds[1])) : new Box3().setFromCenterAndSize(new Vector3(), v3(pp.dimensions ?? [10, 10, 10]));
      nodes.push({ rp: { instanceId: piece ? `${inst.instanceId}#${piece}` : inst.instanceId, sku: pp.sku, part: pp, inst }, snaps: worldSnaps(inst, pp), box: b.applyMatrix4(m), m, q: q4(inst.quaternion) });
    }
  }
  const chainLinks = resolveChains(instances, catalog).flatMap(({ resolved }) => (resolved ? [[resolved.a.inst.instanceId, resolved.b.inst.instanceId] as [string, string]] : []));
  // zip-tied parts hang together too
  const tieLinks = instances.filter((i) => i.tie && !i.hidden).map((i) => [i.tie!.a[0], i.tie!.b[0]] as [string, string]);
  chainLinks.push(...tieLinks);
  const detached = opts.keepDetached ? [] : dropDetached(nodes, notes, chainLinks);
  const N = nodes.length;
  // virtual nodes: one "output" per motor/servo (the shaft/spline that turns)
  const outOf = new Map<number, number>();
  const actuatorNodes: number[] = [];
  nodes.forEach((n, i) => {
    if (isMotor(n.rp.part) || isServo(n.rp.part)) {
      outOf.set(i, N + actuatorNodes.length);
      actuatorNodes.push(i);
    }
  });
  const total = N + actuatorNodes.length;
  const rigid = new DSU(total);
  const hw = nodes.map((n) => isHardware(n.rp.part));

  // ---- 1. face contacts on coincident, opposed snaps: bolted / seated / stacked parts are one body
  const cell = (p: Vector3) => `${Math.round(p.x)},${Math.round(p.y)},${Math.round(p.z)}`;
  const grid = new Map<string, { i: number; s: WorldSnap }[]>();
  nodes.forEach((n, i) => {
    if (hw[i]) return;
    for (const s of n.snaps) {
      const k = cell(s.pos);
      (grid.get(k) ?? grid.set(k, []).get(k)!).push({ i, s });
    }
  });
  /** weak: a shaft through a plain 14 mm hole (turns unless something bolted on locks it) */
  const revolute: { a: number; b: number; o: Vector3; d: Vector3; weak?: boolean }[] = [];
  const bearingLike = (i: number) => isBearing(nodes[i].rp.part);
  // a screw through a hole: those two parts really are bolted together
  const screwBoxes = nodes.filter((n) => isScrew(n.rp.part)).map((n) => n.box.clone().expandByScalar(0.4));
  const screwed = (p: Vector3) => screwBoxes.some((b) => b.containsPoint(p));
  // parts that sit on a shaft and can turn (wheels, gears, hubs, spacers, collars…)
  const ROUNDISH = /hub|spacer|collar|coupler|wheel|roller|gear|sprocket|pulley/i;
  // (a 1504 pattern spacer is a flat ring bolted between two faces — under a motor, between plates — not a shaft
  // spacer: it has no bore that the shaft could turn)
  const roundish = (i: number) =>
    !isShaft(nodes[i].rp.part) && !isMotor(nodes[i].rp.part) && !isPatternSpacer(nodes[i].rp.part) && (!!wheelInfo(nodes[i].rp.part) || !!toothInfo(nodes[i].rp.part) || ROUNDISH.test(nodes[i].rp.part.name));
  const axisCache = new Map<number, { c: Vector3; d: Vector3 }>();
  const spinLine = (i: number) => {
    let a = axisCache.get(i);
    if (!a) {
      const part = nodes[i].rp.part;
      const axL = spinAxisLocal(part);
      a = { c: spinCentreLocal(part, axL).applyMatrix4(nodes[i].m), d: axL.applyQuaternion(nodes[i].q).normalize() };
      axisCache.set(i, a);
    }
    return a;
  };
  const boreOn = (j: number, c: Vector3, d: Vector3) => nodes[j].snaps.some((t) => t.snap.type !== 'm4_hole' && !t.snap.male && Math.abs(t.normal.dot(d)) > 0.995 && distToLine(t.pos, c, d) < 1);
  /**
   * i turns against j: i is round, j holds a bearing on i's axis (a hub / wheel / spacer stacked against the
   * plate its shaft runs through spins; it is not bolted to it unless a screw says so).
   */
  const spinsAgainst = (i: number, j: number) => {
    if (!roundish(i) || (roundish(j) && !bearingLike(j))) return false;
    const { c, d } = spinLine(i);
    if (!boreOn(j, c, d)) return false;
    if (bearingLike(j)) return true;
    // a bearing seated in j (its flange on one of j's hole faces) on this axis
    return nodes.some((k, ki) => ki !== j && isBearing(k.rp.part) && boreOn(ki, c, d) && seatedIn(ki, j));
  };
  function seatedIn(k: number, j: number) {
    return nodes[k].snaps.some((f) => f.snap.male && nodes[j].snaps.some((t) => !t.snap.male && t.pos.distanceTo(f.pos) < 0.6 && t.normal.dot(f.normal) < -0.98));
  }
  // A round part (gear / hub / sprocket / wheel) that sits against a plate its axle passes through is usually turning
  // next to its support, but can also be bolted to it (an arm channel on a motor hub). Those contacts are decided
  // after everything else is joined (see `deferred`): they are refused when they would weld a shaft to the plate
  // holding its bearings, or a motor's output to the motor's own mount — otherwise the motor "drives" its frame,
  // and an intake on a swinging frame looks like an arm.
  const motorAx: { ni: number; out: number; o: Vector3; d: Vector3; reach: number }[] = [];
  for (const [ni, out] of outOf) {
    if (!isMotor(nodes[ni].rp.part)) continue;
    const ws = nodes[ni].snaps.find((w) => w.snap.male && BORE.has(w.snap.type));
    const lb = nodes[ni].rp.part.bounds ?? [[0, 0, 0], [0, 40, 0]];
    const ms = nodes[ni].rp.part.snapPoints.find((s) => s.male && BORE.has(s.type));
    if (ws) motorAx.push({ ni, out, o: ws.pos.clone(), d: ws.normal.clone(), reach: Math.max(10, lb[1][1] - (ms?.position[1] ?? 0)) + 2 });
  }
  /** a round part on motor k's shaft, within the shaft's length (+ a hub's thickness) */
  const onMotorShaft = (i: number, k: number) => {
    const ax = motorAx[k];
    if (!onAxis(i, ax)) return false;
    const t = spinLine(i).c.clone().sub(ax.o).dot(ax.d);
    const half = nodes[i].box.getSize(new Vector3()).dot(new Vector3(Math.abs(ax.d.x), Math.abs(ax.d.y), Math.abs(ax.d.z))) / 2;
    return t > -half - 2 && t - half < ax.reach + 14;
  };
  const onAxis = (i: number, ax: { o: Vector3; d: Vector3 }) => {
    if (!roundish(i)) return false;
    const { c, d } = spinLine(i);
    return Math.abs(d.dot(ax.d)) > 0.995 && distToLine(c, ax.o, ax.d) < 1;
  };
  /** a: the round part, b: the plate its axle passes through, k: the motor whose shaft that is (or −1) */
  const deferred: { a: number; b: number; k: number }[] = [];
  /** a round part and the plate its axle passes through, with screws through both (an arm bolted to a motor hub) */
  const screwedAxle: [number, number][] = [];
  const axleContact = (i: number, j: number) => {
    if (!roundish(i) || isShaft(nodes[j].rp.part)) return false;
    const { c, d } = spinLine(i);
    if (roundish(j) && Math.abs(spinLine(j).d.dot(d)) > 0.995 && distToLine(spinLine(j).c, c, d) < 1) return false; // stacked on the same axle
    return boreOn(j, c, d);
  };
  // a ServoBlock's hub turns with the servo inside it: a wheel / hub screwed onto that hub is the servo's output, not
  // bolted to the block (only the block's frame holes, away from the spline, hold things still)
  const servoHubs: { block: number; c: Vector3; d: Vector3 }[] = [];
  nodes.forEach((n, ni) => {
    if (hw[ni] || !isServo(n.rp.part)) return;
    const near = n.box.clone().expandByScalar(3);
    const c = new Vector3().applyMatrix4(n.m);
    const d = new Vector3(0, 1, 0).applyQuaternion(n.q).normalize();
    nodes.forEach((o, oi) => {
      if (oi !== ni && !hw[oi] && isServoBlock(o.rp.part) && o.box.intersectsBox(near)) servoHubs.push({ block: oi, c, d });
    });
  });
  const onServoHub = (i: number, j: number, pos: Vector3) =>
    servoHubs.some((h) => (h.block === i || h.block === j) && distToLine(pos, h.c, h.d) < 16 && pos.clone().sub(h.c).dot(h.d) > 0);
  nodes.forEach((n, i) => {
    if (hw[i]) return;
    for (const s of n.snaps) {
      const [x, y, z] = [Math.round(s.pos.x), Math.round(s.pos.y), Math.round(s.pos.z)];
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (let dz = -1; dz <= 1; dz++)
            for (const t of grid.get(`${x + dx},${y + dy},${z + dz}`) ?? []) {
              // (exactly snapped faces only: a gear on a motor shaft sits ~0.6 mm off the motor face and must not weld to
              // it — parts drawn a hair apart are joined by their screws instead, see 1b)
              if (t.i <= i || t.s.pos.distanceTo(s.pos) > 0.6 || t.s.normal.dot(s.normal) > -0.98) continue;
              // shafts are handled by axis below: a shaft end flush with a plate (an E-clip shoulder on a channel face)
              // turns against it, it is never welded to it
              const shaftish = isShaft(n.rp.part) || isShaft(nodes[t.i].rp.part);
              if (shaftish && !(BOLT.has(s.snap.type) && BOLT.has(t.s.snap.type))) continue;
              // a motor's male output snap touching a bore: that bore turns with the motor output, not the motor body
              const outA = s.snap.male && BORE.has(s.snap.type) && outOf.has(i);
              const outB = t.s.snap.male && BORE.has(t.s.snap.type) && outOf.has(t.i);
              // a motor shaft passing through a clearance / bearing hole doesn't join anything; a REX / D bore locks on
              if (outA && (!BORE.has(t.s.snap.type) || bearingLike(t.i))) continue;
              if (outB && (!BORE.has(s.snap.type) || bearingLike(i))) continue;
              if (outA) rigid.union(outOf.get(i)!, t.i, 'out-contact');
              else if (outB) rigid.union(outOf.get(t.i)!, i, 'out-contact');
              else {
                // a bearing joins things only by its outer flange (seated in a plate / wheel); whatever touches its
                // inner race turns in it
                if ((bearingLike(i) && !s.snap.male) || (bearingLike(t.i) && !t.s.snap.male)) continue;
                if (!screwed(s.pos) && (spinsAgainst(i, t.i) || spinsAgainst(t.i, i))) continue;
                if (onServoHub(i, t.i, s.pos)) continue;
                const ca = axleContact(i, t.i), cb = !ca && axleContact(t.i, i);
                if (ca || cb) {
                  const [a, b] = ca ? [i, t.i] : [t.i, i];
                  const k = motorAx.findIndex((ax) => onAxis(a, ax));
                  // (the motor's own mounting screws pass right there: they don't bolt the gear to the plate)
                  if (!screwed(s.pos) || (k >= 0 && onMotorShaft(a, k))) {
                    deferred.push({ a, b, k });
                    continue;
                  }
                }
                rigid.union(i, t.i, 'contact ' + s.snap.type + '/' + t.s.snap.type);
              }
            }
    }
  });

  // ---- 1b. screws: a screw through holes in two parts bolts them together, even when the parts are drawn a hair off
  // (touching but not exactly snapped). The screw itself rides with the part its head sits on.
  const screwAxis = (n: Node) => {
    const m = /^28(?:00|02|04|13|22)-\d{4}-(\d{4})$/.exec(n.rp.part.sku);
    const b = n.rp.part.bounds;
    const len = m ? Number(m[1]) : b ? b[1][1] - b[0][1] : 0;
    return len > 0 ? { o: v3(n.rp.inst.position), d: new Vector3(0, -1, 0).applyQuaternion(n.q).normalize(), len } : null;
  };
  const screwOf: { i: number; o: Vector3; d: Vector3; len: number }[] = [];
  nodes.forEach((n, i) => {
    if (!isScrew(n.rp.part)) return;
    const ax = screwAxis(n);
    if (!ax) return;
    screwOf.push({ i, ...ax });
    const reach = n.box.clone().expandByScalar(1);
    const through: { j: number; t: number }[] = [];
    nodes.forEach((o, j) => {
      if (hw[j] || !o.box.intersectsBox(reach)) return;
      let t = Infinity;
      for (const sn of o.snaps) {
        if (!BOLT.has(sn.snap.type) || sn.snap.male || Math.abs(sn.normal.dot(ax.d)) < 0.995 || distToLine(sn.pos, ax.o, ax.d) > 0.6) continue;
        const a = sn.pos.clone().sub(ax.o).dot(ax.d);
        if (a > -0.8 && a < ax.len + 0.8) t = Math.min(t, a);
      }
      if (t < Infinity) through.push({ j, t });
    });
    through.sort((a, b) => a.t - b.t);
    // a motor's mounting screws can pass right through a hub-mount gear on that motor's shaft: they hold the motor to
    // its plate, not the gear (it turns with the shaft)
    const motorK = motorAx.findIndex((ax) => through.some((x) => x.j === ax.ni));
    if (motorK >= 0) for (let k = through.length - 1; k >= 0; k--) if (onAxis(through[k].j, motorAx[motorK])) through.splice(k, 1);
    // a screw through a bearing is a pivot (shoulder bolt), not a weld
    if (!through.length) return;
    // a gear / wheel bolted flat on the plate its own axle runs through: that one is decided like a face contact
    // (deferred, below) so screws lined up by chance never weld a turning part to its support
    const axlePair = (a: number, b: number) => axleContact(a, b) || axleContact(b, a);
    let skipped = false, hubbed = false;
    if (!through.some((x) => bearingLike(x.j)))
      for (let a = 0; a < through.length; a++)
        for (let b = a + 1; b < through.length; b++) {
          if (onServoHub(through[a].j, through[b].j, ax.o)) hubbed = true;
          else if (axlePair(through[a].j, through[b].j)) {
            skipped = true;
            screwedAxle.push([through[a].j, through[b].j]);
          }
          else rigid.union(through[a].j, through[b].j, 'screw');
        }
    // the screw rides with the part its head sits on (with the frame when that's a part that may turn past it)
    // (a screw into a ServoBlock's hub turns with the hub: it rides with what it holds on, not the block)
    const home = hubbed ? (through.find((x) => !isServoBlock(nodes[x.j].rp.part)) ?? through[0]) : skipped ? (through.find((x) => !roundish(x.j)) ?? through[0]) : through[0];
    rigid.union(i, home.j, 'screw head');
  });

  // ---- 2. shafts: parts with a REX / D bore on a shaft are locked to it; bearings and plain 14 mm bores let it turn
  nodes.forEach((sh, si) => {
    if (!isShaft(sh.rp.part)) return;
    const ax = shaftAxis(sh);
    const near = sh.box.clone().expandByScalar(2);
    nodes.forEach((o, oi) => {
      if (oi === si || hw[oi] || !o.box.intersectsBox(near)) return;
      let lock = false, spin = false;
      for (const s of o.snaps) {
        // (a bore drawn up to 1.5 mm off the shaft's centre line is still meant to be on it — wheels stacked by hand)
        if (s.snap.male || Math.abs(s.normal.dot(ax.d)) < 0.995 || distToLine(s.pos, ax.o, ax.d) > 1.5) continue;
        const t = s.pos.clone().sub(ax.o).dot(ax.d);
        if (t < ax.lo - 1 || t > ax.hi + 1) continue;
        if (BORE.has(s.snap.type) && !bearingLike(oi)) lock = true;
        else if (s.snap.type === 'bearing_14mm' || bearingLike(oi)) spin = true;
      }
      if (lock) rigid.union(si, oi, 'shaft-lock');
      else if (spin) revolute.push({ a: oi, b: si, o: ax.o.clone(), d: ax.d.clone(), weak: !bearingLike(oi) });
    });
  });
  /** part a touches the hub flange of hub-shaft h (the flange: the part's hub-pattern faces, ±16 mm round the axis) */
  const flangeTouch = (a: number, h: number) => {
    const hp = nodes[h].rp.part.snapPoints.filter((x) => x.type === 'hub_pattern_16mm').map((x) => x.position[1]);
    const lo = Math.min(...hp) - 0.8, hi = Math.max(...hp) + 2.5;
    const fb = new Box3(new Vector3(-16, lo, -16), new Vector3(16, hi, 16)).applyMatrix4(nodes[h].m);
    return nodes[a].box.clone().expandByScalar(0.8).intersectsBox(fb);
  };
  // a 14 mm-bore wheel / gear / sprocket on a shaft, up against a hub that is locked on that shaft: it is bolted to
  // the hub (hub-mount parts), screws drawn or not
  for (const e of revolute) {
    if (!e.weak || !roundish(e.a) || !(wheelInfo(nodes[e.a].rp.part) || toothInfo(nodes[e.a].rp.part))) continue;
    const r = rigid.find(e.b);
    const eb = nodes[e.a].box.clone().expandByScalar(0.8);
    const hub = nodes.findIndex((o, j) => j !== e.a && j !== e.b && !hw[j] && rigid.find(j) === r && roundish(j) && /hub/i.test(o.rp.part.name) && o.box.intersectsBox(eb));
    if (hub >= 0) rigid.union(e.a, hub, 'hub-mount');
    // a hub-shaft (goBILDA 2110: a shaft with its own hub flange): what sits against the flange is bolted to it
    else if (/hub/i.test(nodes[e.b].rp.part.name) && nodes[e.b].rp.part.snapPoints.some((x) => x.type === 'hub_pattern_16mm') && flangeTouch(e.a, e.b)) rigid.union(e.a, e.b, 'hub-shaft mount');
  }

  // turrets: the ring and the pinion each turn on the base (vertical axes in the part frame)
  const turrets: { base: number; ring: number; pinion: number; ratio: number }[] = [];
  nodes.forEach((n, i) => {
    if (n.rp.part.splitOf?.piece !== 'base') return;
    const id = n.rp.inst.instanceId;
    const ring = nodes.findIndex((o) => o.rp.instanceId === `${id}#ring`), pinion = nodes.findIndex((o) => o.rp.instanceId === `${id}#pinion`);
    if (ring < 0 || pinion < 0) return;
    const g = turretGeom(catalog[n.rp.inst.sku]);
    const d = new Vector3(0, 1, 0).applyQuaternion(n.q).normalize();
    revolute.push({ a: ring, b: i, o: g.ring.clone().applyMatrix4(n.m), d: d.clone() });
    revolute.push({ a: pinion, b: i, o: g.pinion.clone().applyMatrix4(n.m), d: d.clone() });
    turrets.push({ base: i, ring, pinion, ratio: g.ratio });
  });

  // ---- 3. motor outputs: bores on the output axis within the shaft's reach
  for (const ni of actuatorNodes) {
    const n = nodes[ni];
    const out = outOf.get(ni)!;
    if (isMotor(n.rp.part)) {
      const ms = n.rp.part.snapPoints.find((s) => s.male && BORE.has(s.type));
      const ws = ms && n.snaps.find((w) => w.snap.id === ms.id && !!w.snap.male);
      if (!ws) continue;
      const lb = n.rp.part.bounds ?? [[0, 0, 0], [0, 40, 0]];
      const reach = Math.max(10, lb[1][1] - (ms?.position[1] ?? 0)) + 2;
      nodes.forEach((o, oi) => {
        if (oi === ni || hw[oi] || o.box.distanceToPoint(ws.pos) > reach + 5) return;
        const on = o.snaps.some((t) => BORE.has(t.snap.type) && !t.snap.male && Math.abs(t.normal.dot(ws.normal)) > 0.995 && distToLine(t.pos, ws.pos, ws.normal) < 0.6 && (() => {
          const a = t.pos.clone().sub(ws.pos).dot(ws.normal);
          return a > -1.5 && a < reach;
        })());
        if (!on) return;
        if (!bearingLike(oi)) rigid.union(out, oi, 'motor-out');
        // the motor shaft turning in a bearing of another part: that part can swing about the motor axis (an intake
        // that pivots on its roller motor's shaft)
        else revolute.push({ a: oi, b: ni, o: ws.pos.clone(), d: ws.normal.clone(), weak: true });
      });
      revolute.push({ a: ni, b: out, o: ws.pos.clone(), d: ws.normal.clone() });
    } else {
      // servo: the spline part (horn / hub / spline shaft) touching it marks the output axis
      const near = n.box.clone().expandByScalar(3);
      const sp = nodes.findIndex((o, oi) => oi !== ni && isSpline(o.rp.part) && o.box.intersectsBox(near));
      if (sp >= 0) {
        const o = nodes[sp];
        const axL = spinAxisLocal(o.rp.part);
        const d = axL.clone().applyQuaternion(o.q).normalize();
        const c = spinCentreLocal(o.rp.part, axL).applyMatrix4(o.m);
        // point the axis away from the servo body
        if (n.box.getCenter(new Vector3()).sub(c).dot(d) > 0) d.negate();
        rigid.union(out, sp, 'servo-out');
        revolute.push({ a: ni, b: out, o: c, d });
        continue;
      }
      // no separate spline part: the servo's own spline (local origin, +Y). A ServoBlock round the servo is its mount
      // (bolted to the frame); what sits on the spline axis just past the servo (the block's hub-shaft, a wheel or hub
      // on it) is the output
      const c = new Vector3().applyMatrix4(n.m);
      const d = new Vector3(0, 1, 0).applyQuaternion(n.q).normalize();
      nodes.forEach((o, oi) => {
        if (oi !== ni && !hw[oi] && isServoBlock(o.rp.part) && o.box.intersectsBox(near)) rigid.union(ni, oi, 'servo block');
      });
      let any = false;
      nodes.forEach((o, oi) => {
        if (oi === ni || hw[oi] || isServoBlock(o.rp.part) || isServo(o.rp.part) || isMotor(o.rp.part) || bearingLike(oi)) return;
        if (o.box.distanceToPoint(c) > 60) return;
        const on = o.snaps.some((t) => t.snap.type !== 'm4_hole' && !t.snap.male && Math.abs(t.normal.dot(d)) > 0.995 && distToLine(t.pos, c, d) < 1 && (() => {
          const a = t.pos.clone().sub(c).dot(d);
          return a > -1 && a < 45;
        })());
        if (!on) return;
        rigid.union(out, oi, 'servo-out');
        any = true;
      });
      if (any) revolute.push({ a: ni, b: out, o: c, d });
    }
  }

  // contacts round an axle: join unless that welds the two sides of a joint (shaft + its bearing plate, motor output + motor)
  const weldsJoint = (a: number, b: number) => {
    const fa = rigid.find(a), fb = rigid.find(b);
    if (fa === fb) return false;
    return revolute.some((e) => {
      if (e.weak) return false;
      const fx = rigid.find(e.a), fy = rigid.find(e.b);
      return fx !== fy && ((fa === fx && fb === fy) || (fa === fy && fb === fx));
    });
  };
  const alone = (ni: number) => {
    const r = rigid.find(ni);
    for (let j = 0; j < N; j++) if (j !== ni && !hw[j] && rigid.find(j) === r) return false;
    return true;
  };
  for (const { a, b, k } of deferred) {
    // a motor bolted to nothing: the plate its shaft runs through is its mount (screws just not drawn)
    if (k >= 0 && alone(motorAx[k].ni) && rigid.find(b) !== rigid.find(motorAx[k].out)) rigid.union(motorAx[k].ni, b, 'motor mount (assumed)');
    // a gear / sprocket / hub on the motor's shaft turns with the motor (a hub-mount gear on a hub), not with the
    // plate it rubs against: power is traced from the motor through its gears
    else if (k >= 0 && !bearingLike(a) && onMotorShaft(a, k)) rigid.union(a, motorAx[k].out, 'on motor shaft');
    else if (!weldsJoint(a, b)) rigid.union(a, b, 'contact (axle)');
  }
  // screws through the round part and the plate its axle runs through: bolted together (an arm on a motor hub), as
  // long as that doesn't lock a motor's output to its own mount or a shaft to its bearing plate
  for (const [a, b] of screwedAxle) if (rigid.find(a) !== rigid.find(b) && !weldsJoint(a, b) && !weldsJoint(b, a)) rigid.union(a, b, 'screwed to hub');

  // ---- 3a. Shaft tool: a part bound to a shaft turns with it (a bearing on a shaft still lets it turn: skip those)
  {
    const nodeOf = new Map<string, number>();
    nodes.forEach((n, i) => nodeOf.set(n.rp.instanceId, i));
    nodes.forEach((n, i) => {
      const b = n.rp.inst.bound;
      const s = b && nodeOf.get(b.shaft);
      if (s === undefined || hw[i] || bearingLike(i) || !isShaft(nodes[s].rp.part)) return;
      if (!weldsJoint(i, s)) rigid.union(i, s, 'bound to shaft');
    });
    // zip ties: the two parts are tied fast (a cinched tie holds them as one piece)
    for (const [a, b] of tieLinks) {
      const na = nodeOf.get(a), nb = nodeOf.get(b);
      if (na === undefined || nb === undefined || na === nb) continue;
      if (!weldsJoint(na, nb) && !weldsJoint(nb, na)) rigid.union(na, nb, 'zip tie');
    }
  }

  // ---- 3b. a printed (custom) part or a turret base drawn flat on another part — a turret top on a turntable, a turret
  // on a block — is held by it even when the holes don't line up (glued, zip-tied, holes still to drill, screws not
  // drawn). Otherwise it is held only by whatever shaft runs through it, and swings off that one joint.
  // Seated = at least 3 hole faces of one lie on the other's face plane (facing each other, ≤ 0.8 mm apart): either its
  // own holes over the other's hole field, or the other's holes under its flat box face. Never across a joint (a pivot
  // plate rubbing on the support its axle turns in).
  {
    const SEAT_GAP = 0.8, SEAT_R = 30;
    const faceSnaps = (i: number) => nodes[i].snaps.filter((s) => BOLT.has(s.snap.type) && !s.snap.male);
    const seats = (i: number, j: number) => {
      const mine = faceSnaps(i), theirs = faceSnaps(j);
      const viaHoles = new Set<string>();
      for (const s of mine)
        for (const t of theirs) {
          if (t.normal.dot(s.normal) > -0.98) continue;
          const off = s.pos.clone().sub(t.pos);
          if (Math.abs(off.dot(t.normal)) > SEAT_GAP) continue;
          if (off.addScaledVector(t.normal, -off.dot(t.normal)).length() > SEAT_R) continue;
          viaHoles.add(cell(s.pos));
          break;
        }
      // the other part's hole faces lying on one of i's own box faces, facing into i, inside that face
      const b = nodes[i].rp.part.bounds;
      const viaFace = new Set<string>();
      if (b) {
        const inv = nodes[i].m.clone().invert();
        const qi = nodes[i].q.clone().invert();
        for (const t of theirs) {
          const p = t.pos.clone().applyMatrix4(inv), nl = t.normal.clone().applyQuaternion(qi);
          const P = [p.x, p.y, p.z], Nl = [nl.x, nl.y, nl.z];
          for (let a = 0; a < 3; a++)
            for (const side of [0, 1] as const) {
              if (Math.abs(P[a] - b[side][a]) > SEAT_GAP || (side === 0 ? Nl[a] < 0.98 : Nl[a] > -0.98)) continue;
              if ([0, 1, 2].every((k) => k === a || (P[k] > b[0][k] + 2 && P[k] < b[1][k] - 2))) viaFace.add(cell(t.pos));
            }
        }
      }
      return { n: Math.max(viaHoles.size, viaFace.size), holes: viaHoles.size };
    };
    // joined to it only through a chain of joints (bar → bearing → pivot shaft → bearing → channel): turning, not held
    const jointLinked = (i: number, j: number) => {
      const goal = rigid.find(j);
      const seen = new Set([rigid.find(i)]);
      const todo = [rigid.find(i)];
      while (todo.length) {
        const g = todo.pop()!;
        for (const e of revolute) {
          const x = rigid.find(e.a), y = rigid.find(e.b);
          const o = x === g ? y : y === g ? x : -1;
          if (o < 0 || seen.has(o)) continue;
          if (o === goal) return true;
          seen.add(o);
          todo.push(o);
        }
      }
      return false;
    };
    nodes.forEach((n, i) => {
      if (hw[i] || !(n.rp.part.isCustom || n.rp.part.splitOf?.piece === 'base')) return;
      const near = n.box.clone().expandByScalar(SEAT_GAP + 0.5);
      let best = -1, bestCount = 0, bestHoles = 0;
      nodes.forEach((o, j) => {
        if (j === i || hw[j] || rigid.find(j) === rigid.find(i) || (roundish(j) && !o.rp.part.splitOf) || isShaft(o.rp.part) || bearingLike(j) || isMotor(o.rp.part) || !o.box.intersectsBox(near)) return;
        const c = seats(i, j);
        if (c.n >= 3 && c.n > bestCount) (bestCount = c.n), (bestHoles = c.holes), (best = j);
      });
      if (best < 0 || weldsJoint(i, best)) return;
      // a printed arm whose own holes don't line up with any screw holes there (only its bearing / pivot holes), lying
      // against the plate its pivot shaft turns in: it rubs on that plate as it swings (a passive intake bar)
      if (bestHoles < 3 && !nodes[best].rp.part.splitOf && jointLinked(i, best)) return;
      rigid.union(i, best, 'sits flat on');
    });
  }

  // ---- 3c. two arms swinging on one pivot line, tied by a cross shaft through both (an intake's two side bars with a
  // bar or roller shaft across their far ends): neither can turn without the other, they are one piece
  {
    const sameLine = (a: { o: Vector3; d: Vector3 }, b: { o: Vector3; d: Vector3 }) => {
      if (Math.abs(a.d.dot(b.d)) < 0.999) return false;
      const off = b.o.clone().sub(a.o);
      return off.addScaledVector(a.d, -off.dot(a.d)).length() < 1;
    };
    for (let pass = 0; pass < 3; pass++) {
      let merged = false;
      // per group: its joints (the group on the other side, and the joint's line)
      const joints = new Map<number, { other: number; o: Vector3; d: Vector3 }[]>();
      for (const e of revolute) {
        const x = rigid.find(e.a), y = rigid.find(e.b);
        if (x === y) continue;
        for (const [g, o] of [[x, y], [y, x]] as const) {
          if (!joints.has(g)) joints.set(g, []);
          joints.get(g)!.push({ other: o, o: e.o, d: e.d });
        }
      }
      const gs = [...joints.keys()];
      for (let u = 0; u < gs.length && !merged; u++)
        for (let v = u + 1; v < gs.length && !merged; v++) {
          const A = joints.get(gs[u])!, B = joints.get(gs[v])!;
          if (A.some((j) => j.other === gs[v])) continue; // jointed to each other directly
          // a shaft both turn on (same line), and a second line, parallel and apart, that both also pivot on
          const tie = A.find((ja) => B.some((jb) => jb.other === ja.other && sameLine(ja, jb)));
          if (!tie) continue;
          const pivot = A.find((ja) => !sameLine(ja, tie) && Math.abs(ja.d.dot(tie.d)) > 0.999 && B.some((jb) => sameLine(ja, jb)));
          if (!pivot) continue;
          rigid.union(gs[u], gs[v], 'tied by a cross shaft');
          merged = true;
        }
      if (!merged) break;
    }
  }

  // ---- 4. tolerance: parts that touch nothing ride along with what their box overlaps most (else the heaviest body)
  const isolated = (i: number) => {
    const r = rigid.find(i);
    for (let j = 0; j < total; j++) if (j !== i && rigid.find(j) === r) return false;
    return !revolute.some((e) => e.a === i || e.b === i);
  };
  let carried = 0;
  const groupMass = (j: number) => {
    const r = rigid.find(j);
    let m = 0;
    for (let k = 0; k < N; k++) if (rigid.find(k) === r) m += nodes[k].rp.part.massGrams;
    return m;
  };
  nodes.forEach((n, i) => {
    if (hw[i] || !isolated(i)) return;
    // round parts (wheels, gears, sprockets) belong to whatever sits on their axis: a hub, a shaft, a motor output
    if (wheelInfo(n.rp.part) || toothInfo(n.rp.part)) {
      const axL = n.rp.part.category === 'Wheels' ? new Vector3(1, 0, 0) : spinAxisLocal(n.rp.part);
      const d = axL.clone().applyQuaternion(n.q).normalize();
      const c = (n.rp.part.category === 'Wheels' ? new Vector3() : spinCentreLocal(n.rp.part, axL)).applyMatrix4(n.m);
      const half = n.box.getSize(new Vector3()).length() / 2 + 10;
      let hit = -1, hd = Infinity;
      nodes.forEach((o, j) => {
        if (j === i || hw[j]) return;
        for (const s of o.snaps) {
          if (s.snap.type === 'm4_hole' || Math.abs(s.normal.dot(d)) < 0.995 || distToLine(s.pos, c, d) > 1.0) continue;
          const t = Math.abs(s.pos.clone().sub(c).dot(d));
          if (t < half && t < hd) (hd = t), (hit = j);
        }
      });
      // a motor's own output on this axis: join the output, not the motor body
      for (const ni of actuatorNodes) {
        const mn = nodes[ni];
        const ms = mn.snaps.find((w) => w.snap.male && BORE.has(w.snap.type));
        if (!ms || Math.abs(ms.normal.dot(d)) < 0.995 || distToLine(ms.pos, c, d) > 1.0) continue;
        const t = Math.abs(ms.pos.clone().sub(c).dot(d));
        if (t < half && t < hd) (hd = t), (hit = -2 - ni);
      }
      if (hit >= 0 && !isMotor(nodes[hit].rp.part)) {
        rigid.union(i, hit, 'carried-axis');
        carried++;
        return;
      }
      if (hit <= -2) {
        rigid.union(i, outOf.get(-2 - hit)!, 'carried-axis');
        carried++;
        return;
      }
    }
    const eb = n.box.clone().expandByScalar(1);
    const cands: { j: number; v: number }[] = [];
    nodes.forEach((o, j) => {
      if (j === i || hw[j] || !eb.intersectsBox(o.box)) return;
      const ov = eb.clone().intersect(o.box).getSize(new Vector3());
      // a loose part (a stopper, a guide) belongs to the frame near it, not to a roller or shaft spinning past it
      const spinning = roundish(j) || isShaft(o.rp.part) || isMotor(o.rp.part);
      cands.push({ j, v: (ov.x + 0.1) * (ov.y + 0.1) * (ov.z + 0.1) * (spinning ? 0.02 : 1) });
    });
    // touching several assemblies (a stopper on the robot that an intake rests on): it belongs to the heaviest one,
    // the robot, never to the intake swinging onto it
    const vmax = Math.max(0, ...cands.map((c) => c.v));
    let best = cands.length === 1 ? cands[0].j : -1, bm = -1;
    if (cands.length > 1) for (const c of cands) {
      if (c.v < vmax * 0.15) continue;
      const m = groupMass(c.j);
      if (m > bm) (bm = m), (best = c.j);
    }
    if (best >= 0) {
      rigid.union(i, best, 'carried');
      carried++;
    }
  });
  // hardware (screws / nuts) joins the body it passes through or sits on
  const groupSize = new Map<number, number>();
  for (let j = 0; j < total; j++) groupSize.set(rigid.find(j), (groupSize.get(rigid.find(j)) ?? 0) + 1);
  nodes.forEach((n, i) => {
    if (!hw[i]) return;
    if ((groupSize.get(rigid.find(i)) ?? 1) > 1) return; // a screw already placed by the holes it passes through
    // a nut on a screw's end: with that screw
    if (isNut(n.rp.part)) {
      const c = n.box.getCenter(new Vector3());
      const sc = screwOf.find((x) => distToLine(c, x.o, x.d) < 1 && c.clone().sub(x.o).dot(x.d) > 0 && c.clone().sub(x.o).dot(x.d) < x.len + 4);
      if (sc) {
        rigid.union(i, sc.i, 'nut');
        return;
      }
    }
    const eb = n.box.clone().expandByScalar(0.5);
    let best = -1, bv = 0;
    nodes.forEach((o, j) => {
      if (j === i || hw[j] || !eb.intersectsBox(o.box)) return;
      const v = eb.clone().intersect(o.box).getSize(new Vector3()).length();
      if (v > bv) (bv = v), (best = j);
    });
    if (best >= 0) rigid.union(i, best, 'hardware');
  });

  // ---- 5. bodies
  const rootOf = new Map<number, number>(); // dsu root -> body id
  const bodies: RigBody[] = [];
  const bodyMoved = new Map<number, number>(); // node -> body, where a later rule moved a part (see 8b)
  const bodyOfNode = (i: number) => bodyMoved.get(i) ?? rootOf.get(rigid.find(i));
  for (let i = 0; i < total; i++) {
    const r = rigid.find(i);
    if (!rootOf.has(r)) {
      rootOf.set(r, bodies.length);
      bodies.push({ id: bodies.length, parts: [], mass: 0, parent: null, round: true, wheels: [], rollers: [], label: '' });
    }
    if (i < N) {
      const b = bodies[rootOf.get(r)!];
      b.parts.push(nodes[i].rp);
      b.mass += nodes[i].rp.part.massGrams;
    }
  }
  // chassis = heaviest body that is not on the far side of a revolute joint from everything else
  let chassis = 0;
  for (const b of bodies) if (b.mass > bodies[chassis].mass) chassis = b.id;

  // ---- 6. joint tree from the chassis (BFS over revolute edges)
  const edges = revolute
    .map((e) => ({ a: bodyOfNode(e.a)!, b: bodyOfNode(e.b)!, o: e.o, d: e.d }))
    .filter((e) => e.a !== undefined && e.b !== undefined && e.a !== e.b);
  const seen = new Set<number>([chassis]);
  const queue = [chassis];
  const bfs = () => {
  while (queue.length) {
    const cur = queue.shift()!;
    for (const e of edges) {
      const other = e.a === cur ? e.b : e.b === cur ? e.a : -1;
      if (other < 0 || seen.has(other)) continue;
      seen.add(other);
      bodies[other].parent = cur;
      bodies[other].axis = e.d.clone().normalize();
      bodies[other].pivot = e.o.clone();
      queue.push(other);
    }
  }
  };
  bfs();
  // loose bodies that hold a joint (an unbolted motor, a bearing block): weld them on and keep walking from them
  let welded = 0;
  // ...to whatever placed body they touch most (a servo assembly against a swinging intake frame rides on that frame),
  // else the chassis
  const nodesOfBody = new Map<number, number[]>();
  for (let i = 0; i < N; i++) {
    if (hw[i]) continue;
    const b = bodyOfNode(i);
    if (b !== undefined) (nodesOfBody.get(b) ?? nodesOfBody.set(b, []).get(b)!).push(i);
  }
  const holderOf = (b: number) => {
    const mine = (nodesOfBody.get(b) ?? []).map((i) => nodes[i].box.clone().expandByScalar(0.8));
    let best = chassis, most = 0;
    for (const [o, list] of nodesOfBody) {
      if (o === b || !seen.has(o)) continue;
      let n = 0;
      for (const i of list) for (const bx of mine) if (bx.intersectsBox(nodes[i].box)) n++;
      // the chassis wins ties: only a clearly better contact moves it onto a mechanism
      if (n > most || (n === most && o === chassis)) (best = o), (most = n);
    }
    return best;
  };
  // a bearing (or pillow block) on its own is the fixed side of its joint: weld those first
  const bearingOnly = (b: number) => bodies[b].parts.length > 0 && bodies[b].parts.every((p) => isBearing(p.part) || isHardware(p.part));
  // (a turret's base is the fixed side of its turntable / pinion joints)
  const fixedFirst = (b: number) => Number(bearingOnly(b)) + Number(bodies[b].parts.some((p) => p.part.splitOf?.piece === 'base'));
  for (const e of [...edges].sort((x, y) => fixedFirst(y.a) + fixedFirst(y.b) - fixedFirst(x.a) - fixedFirst(x.b))) {
    if (!seen.has(e.a) && seen.has(e.b) === false && fixedFirst(e.b) > fixedFirst(e.a) && bodies[e.b].parts.length) {
      bodies[e.b].parent = holderOf(e.b);
      seen.add(e.b);
      welded++;
      queue.push(e.b);
      bfs();
      continue;
    }
    if (seen.has(e.a) || !bodies[e.a].parts.length) continue;
    bodies[e.a].parent = holderOf(e.a);
    seen.add(e.a);
    welded++;
    queue.push(e.a);
    bfs();
  }
  // bodies not reachable through joints: weld to the chassis
  for (const b of bodies) {
    if (seen.has(b.id) || !b.parts.length) continue;
    b.parent = holderOf(b.id);
    welded++;
  }
  // a motor's housing never hangs off its own output (a motor held only by its shaft): it sits on what holds that
  for (const [ni, out] of outOf) {
    const hb = bodyOfNode(ni)!, ob = bodyOfNode(out)!;
    if (hb === ob || bodies[hb].parent !== ob) continue;
    bodies[hb].parent = bodies[ob].parent ?? chassis;
    bodies[hb].axis = bodies[hb].pivot = undefined;
  }
  // body ids that are welded (no axis) are treated as part of their parent when simulating

  // ---- 7. couplings: gears / miter gears in mesh, chains (Chain tool, else assumed between coplanar sprockets), belts
  interface Tooth {
    body: number;
    node: number;
    info: ToothInfo;
    c: Vector3;
    d: Vector3;
  }
  const nodeIndex = new Map(nodes.map((n, i) => [n.rp.instanceId, i]));
  const teeth: Tooth[] = [];
  nodes.forEach((n, i) => {
    const info = toothInfo(n.rp.part);
    if (!info || hw[i]) return;
    const axL = spinAxisLocal(n.rp.part);
    teeth.push({ body: bodyOfNode(i)!, node: i, info, c: toothCentreLocal(n.rp.part, axL).applyMatrix4(n.m), d: axL.applyQuaternion(n.q).normalize() });
  });
  const couplings: Coupling[] = [];
  const linked = new Set<string>();
  const turns = (b: number) => !!bodies[b].axis && b !== chassis;
  // signs: speeds are measured about each body's own joint axis
  const sgn = (b: number, d: Vector3) => (bodies[b].axis ? Math.sign(bodies[b].axis!.dot(d)) || 1 : 1);
  let locked = 0;
  const couple = (A: { body: number; d: Vector3; r: number }, B: { body: number; d: Vector3; r: number }, ratioAbout: number, kind: Coupling['kind']) => {
    if (A.body === B.body) return;
    const k = `${Math.min(A.body, B.body)}-${Math.max(A.body, B.body)}`;
    if (linked.has(k)) return;
    linked.add(k);
    if (!turns(A.body) || !turns(B.body)) {
      // one side is fixed to the frame: the other can't turn either (counts as a note, never breaks the sim)
      if (turns(A.body) || turns(B.body)) locked++;
      return;
    }
    // ratioAbout: ω_B = ratioAbout · ω_A, each about its own tooth axis d
    couplings.push({ a: A.body, b: B.body, ratio: ratioAbout * sgn(A.body, A.d) * sgn(B.body, B.d), kind });
  };

  // chains drawn with the Chain tool
  const chains: Rig['chains'] = [];
  const chained = new Set<number>();
  let dangling = 0;
  for (const { resolved } of resolveChains(instances, catalog)) {
    if (!resolved) {
      dangling++;
      continue;
    }
    const na = nodeIndex.get(resolved.a.inst.instanceId), nb = nodeIndex.get(resolved.b.inst.instanceId);
    if (na === undefined || nb === undefined) continue;
    const A = { body: bodyOfNode(na)!, d: resolved.a.d, r: resolved.a.r };
    const B = { body: bodyOfNode(nb)!, d: resolved.b.d, r: resolved.b.r };
    chained.add(na).add(nb);
    chains.push({ rc: resolved, a: A.body, b: B.body });
    // a chain turns both sprockets the same way: ω_B = (r_A / r_B) ω_A about the shared axis direction
    couple(A, B, (A.r / B.r) * (Math.sign(A.d.dot(B.d)) || 1), 'chain');
  }
  if (dangling) notes.push(`${dangling} chain${dangling > 1 ? 's have' : ' has'} lost a sprocket (moved or deleted) — shown red in the CAD; draw it again with the Chain tool.`);

  // turret: pinion -> ring gear (external mesh: they turn opposite ways)
  for (const t of turrets) {
    const d = new Vector3(0, 1, 0).applyQuaternion(nodes[t.base].q).normalize();
    couple({ body: bodyOfNode(t.pinion)!, d, r: 1 }, { body: bodyOfNode(t.ring)!, d, r: t.ratio }, -1 / t.ratio, 'gear');
  }
  let assumed = 0;
  const loops: { i: number; j: number; dist: number }[] = [];
  for (let i = 0; i < teeth.length; i++)
    for (let j = i + 1; j < teeth.length; j++) {
      const A = teeth[i], B = teeth[j];
      if (A.body === B.body) continue;
      const parallel = Math.abs(A.d.dot(B.d)) > 0.995;
      const off = B.c.clone().sub(A.c);
      const axial = parallel ? off.dot(A.d) : 0;
      const dist = parallel ? off.clone().sub(A.d.clone().multiplyScalar(axial)).length() : off.length();
      const same = Math.sign(A.d.dot(B.d)) || 1;
      const kA = A.info.kind, kB = B.info.kind;
      if (kA === 'gear' && kB === 'gear' && plausibleMesh(A.info, B.info, dist, true) && parallel && Math.abs(axial) < 12) {
        // spur gears turn opposite ways
        couple({ body: A.body, d: A.d, r: A.info.r }, { body: B.body, d: B.d, r: B.info.r }, -(A.info.r / B.info.r) * same, 'gear');
      } else if (kA === 'miter' && kB === 'miter' && !parallel && Math.abs(A.d.dot(B.d)) < 0.2) {
        // miter / bevel gears: axes (nearly) intersect at the apex, teeth meet near it
        const n = A.d.clone().cross(B.d).normalize();
        const gap = Math.abs(off.dot(n));
        if (gap > 3) continue;
        // apex: closest point of the two axis lines
        const w0 = A.c.clone().sub(B.c);
        const b = A.d.dot(B.d), dd = A.d.dot(w0), e = B.d.dot(w0);
        const den = 1 - b * b;
        const tA = (b * e - dd) / den, tB = (e - b * dd) / den;
        const reach = Math.max(A.info.r, B.info.r) * 2.2 + 10;
        if (Math.abs(tA) > reach || Math.abs(tB) > reach) continue;
        // with both axes pointing from the apex out to their gear, the gears turn opposite ways about them
        const oA = A.d.clone().multiplyScalar(Math.sign(-tA) || 1), oB = B.d.clone().multiplyScalar(Math.sign(-tB) || 1);
        couple({ body: A.body, d: oA, r: A.info.r }, { body: B.body, d: oB, r: B.info.r }, -(A.info.r / B.info.r), 'miter');
      } else if (kA === kB && (kA === 'sprocket' || kA === 'pulley') && parallel && Math.abs(axial) < 5 && Math.abs(A.info.pitch - B.info.pitch) < 0.01 && dist > A.info.r + B.info.r + 4 && dist < 900) {
        // no chain drawn: one is assumed between coplanar pairs (belts are never drawn) — matched below
        if (kA === 'sprocket' && (chained.has(A.node) || chained.has(B.node))) continue;
        loops.push({ i, j, dist });
      }
    }
  // each sprocket / pulley carries one assumed loop: pair the nearest first, and where a motor sits in a row of them
  // (wheel · motor · motor · wheel along a rail) prefer motor -> unpowered over motor -> motor
  const powered = new Set([...outOf.values()].map((ni) => bodyOfNode(ni)));
  const oneSide = (l: { i: number; j: number }) => powered.has(teeth[l.i].body) !== powered.has(teeth[l.j].body);
  const used = new Set<number>();
  for (const l of loops.sort((x, y) => x.dist * (oneSide(x) ? 0.85 : 1) - y.dist * (oneSide(y) ? 0.85 : 1))) {
    if (used.has(l.i) || used.has(l.j)) continue;
    const A = teeth[l.i], B = teeth[l.j];
    used.add(l.i).add(l.j);
    const before = couplings.length;
    couple({ body: A.body, d: A.d, r: A.info.r }, { body: B.body, d: B.d, r: B.info.r }, (A.info.r / B.info.r) * (Math.sign(A.d.dot(B.d)) || 1), A.info.kind === 'sprocket' ? 'chain' : 'belt');
    if (A.info.kind === 'sprocket' && couplings.length > before) assumed++;
  }
  if (assumed) notes.push(`Assumed ${assumed} chain${assumed > 1 ? 's' : ''} between sprockets in line — draw ${assumed > 1 ? 'them' : 'it'} with the Chain tool (N) to be sure.`);
  if (locked) notes.push(`${locked} gear / chain link${locked > 1 ? 's go' : ' goes'} to a part fixed on the frame, so ${locked > 1 ? 'those joints are' : 'that joint is'} held still.`);

  // ---- 8. actuators and what they drive
  const actuators: Actuator[] = actuatorNodes.map((ni, k) => {
    const n = nodes[ni];
    const out = bodyOfNode(outOf.get(ni)!)!;
    const motor = isMotor(n.rp.part);
    const has = bodies[out].parts.length > 0;
    const ms = motor ? motorSpec(n.rp.part) : null;
    const ss = motor ? null : servoSpec(n.rp.part);
    return {
      id: k,
      kind: motor ? 'motor' : 'servo',
      instanceId: n.rp.instanceId,
      name: n.rp.part.name,
      body: has ? out : null,
      role: 'idle',
      label: '',
      freeRadS: ms ? ms.freeRadS : ((ss!.degPerS * Math.PI) / 180),
      stallNm: ms ? ms.stallNm : 2.5,
      rangeDeg: ss?.rangeDeg,
      degPerS: ss?.degPerS,
    };
  });
  // each actuator owns its own output body (two motors on one chain / tread / gear train each keep theirs: they
  // drive together, not one doing the work while the other reads "nothing attached")
  for (const a of actuators) if (a.body !== null && !bodies[a.body].drive) bodies[a.body].drive = { actuator: a.id, ratio: 1 };
  // propagate drive through couplings (BFS from each actuator's output body)
  for (const a of actuators) {
    if (a.body === null) continue;
    const q: [number, number][] = [[a.body, 1]];
    const vis = new Set<number>();
    while (q.length) {
      const [b, r] = q.shift()!;
      if (vis.has(b)) continue;
      vis.add(b);
      if (!bodies[b].drive) bodies[b].drive = { actuator: a.id, ratio: r };
      for (const c of couplings) {
        if (c.a === b && !vis.has(c.b)) q.push([c.b, r * c.ratio]);
        else if (c.b === b && !vis.has(c.a)) q.push([c.a, r / c.ratio]);
      }
    }
  }

  // ---- 8b. a wheel sitting on a powered hub / hub-shaft / shaft, on the same axle and touching it, turns with it —
  // however it is bolted (screws not drawn, holes a hair off, a hub pattern the snaps don't know). On a real robot a
  // wheel pressed on a turning hub is bolted to it; nothing else makes sense for a wheel down at the floor.
  {
    let moved = 0;
    nodes.forEach((n, i) => {
      const wi = wheelInfo(n.rp.part);
      if (!wi || n.rp.part.tubing || /gecko|compliant|intake|flex|tubing/i.test(n.rp.part.name)) return;
      const from = bodyOfNode(i);
      if (from === undefined) return;
      const fb = bodies[from];
      if (fb.drive && fb.axis && from !== chassis) return;
      const c = new Vector3().applyMatrix4(n.m);
      const d = new Vector3(1, 0, 0).applyQuaternion(n.q).normalize();
      const near = n.box.clone().expandByScalar(1.5);
      const to = bodies.find((D) => {
        if (!D.drive || !D.axis || D.id === chassis || D.id === from || Math.abs(D.axis.dot(d)) < 0.995 || distToLine(c, D.pivot ?? c, D.axis) > 1.5) return false;
        return D.parts.some((p) => {
          const j = nodeIndex.get(p.instanceId);
          return j !== undefined && !hw[j] && nodes[j].box.intersectsBox(near);
        });
      });
      if (!to) return;
      // take the wheel (and, if it was on its own, everything that came with it) onto the powered body
      const rest = fb.parts.filter((p) => p.instanceId !== n.rp.instanceId);
      const alone = from !== chassis && rest.every((p) => isHardware(p.part));
      const take = alone ? fb.parts.slice() : [n.rp];
      for (const p of take) {
        const j = nodeIndex.get(p.instanceId);
        if (j !== undefined) bodyMoved.set(j, to.id);
        to.parts.push(p);
        to.mass += p.part.massGrams;
        fb.mass -= p.part.massGrams;
      }
      fb.parts = fb.parts.filter((p) => !take.includes(p));
      if (!fb.parts.length) fb.axis = fb.pivot = fb.drive = undefined; // nothing left: no joint to simulate
      moved++;
    });
    if (moved) notes.push(`${moved} wheel${moved > 1 ? 's sit' : ' sits'} on a powered hub / shaft without a bolt Live Test could find — taken to turn with ${moved > 1 ? 'them' : 'it'}.`);
  }

  // ---- 9. ground, wheels, rollers
  // lowest point: a wheel's real bottom is centre − radius (its box grows when it's turned about the axle)
  const bottomOf = (n: Node) => {
    const wi = wheelInfo(n.rp.part);
    if (wi) {
      const axle = new Vector3(1, 0, 0).applyQuaternion(n.q);
      const c = new Vector3().applyMatrix4(n.m);
      const s = Math.sqrt(Math.max(0, 1 - axle.y * axle.y)); // rim reach in Y
      // surgical tubing folds out of the way: only its printed holder can hold the robot up
      const r = n.rp.part.tubing ? holderDims(n.rp.part.tubing).r : wi.radius;
      return Math.max(n.box.min.y, c.y - r * s - (wi.width / 2) * Math.abs(axle.y));
    }
    return n.box.min.y;
  };
  let groundY = Infinity;
  for (const n of nodes) groundY = Math.min(groundY, bottomOf(n));
  // treads (Tread tool) on level axles: the loop's outer face is the lowest thing under its sprockets
  const treadLoops = chains
    .filter((c) => isTreadSku(c.rc.chain.sku) && Math.abs(c.rc.a.d.y) < 0.35)
    .map((c) => {
      const k = chainKind(c.rc.chain.sku);
      const Ra = c.rc.a.r + treadOut(k), Rb = c.rc.b.r + treadOut(k);
      return { c, k, Ra, Rb, bottom: Math.min(c.rc.a.c.y - Ra, c.rc.b.c.y - Rb) };
    });
  for (const t of treadLoops) groundY = Math.min(groundY, t.bottom);
  const driveFloor = new Set<string>(); // powered wheels that together carry the robot
  // the robot stands on its drive wheels: when something hangs lower in the CAD (an intake drawn dropped, a bumper
  // modelled a little low), wheels that a motor turns and that span a footprint are the floor, not that part
  {
    const SOFT = /gecko|compliant|intake|flex|tubing/i;
    const dw: { y: number; c: Vector3; id: string }[] = [];
    nodes.forEach((n, i) => {
      const wi = wheelInfo(n.rp.part);
      if (!wi || n.rp.part.tubing || SOFT.test(n.rp.part.name)) return;
      const bi = bodyOfNode(i);
      const b = bi === undefined ? undefined : bodies[bi];
      if (!b || !b.axis || !b.drive) return;
      const axle = new Vector3(1, 0, 0).applyQuaternion(n.q);
      if (Math.abs(axle.y) > 0.35) return;
      dw.push({ y: bottomOf(n), c: new Vector3().applyMatrix4(n.m), id: n.rp.instanceId });
    });
    const wb = Math.min(...dw.map((w) => w.y));
    // (wheels drawn a little off level — a bent rail, a wheel nudged up — still all stand on the floor)
    const low = dw.filter((w) => w.y < wb + 25);
    const span = (k: 'x' | 'z') => Math.max(...low.map((w) => w.c[k])) - Math.min(...low.map((w) => w.c[k]));
    if (low.length >= 3 && span('x') > 80 && span('z') > 80) {
      for (const w of low) driveFloor.add(w.id);
      const off = Math.max(...low.map((w) => w.y)) - wb;
      if (off > 6) notes.push(`The drive wheels are drawn up to ${Math.round(off)} mm off level — check they all sit at the same height.`);
    }
    if (low.length >= 3 && span('x') > 80 && span('z') > 80 && groundY < wb - 1) {
      // (screw heads a hair under the tread don't count)
      let lowPart = Infinity;
      for (const n of nodes) if (!isHardware(n.rp.part) && !wheelInfo(n.rp.part)) lowPart = Math.min(lowPart, n.box.min.y);
      if (lowPart < wb - 5) notes.push(`Some parts reach ${Math.round(wb - lowPart)} mm below the drive wheels in the CAD — the robot is set on its wheels.`);
      groundY = wb;
    }
  }
  // a body "spins" (intake roller, transfer, flywheel) when everything on it is centred on its axis; an arm has parts
  // sticking out to one side
  const ROUND = /wheel|roller|gear|sprocket|pulley|hub|shaft|spacer|collar|bearing|coupler|clamp|spline|axle/i;
  const centredOn = (p: RigPart, o: Vector3, d: Vector3) => {
    const pb = p.part.bounds ? new Box3(v3(p.part.bounds[0]), v3(p.part.bounds[1])).applyMatrix4(instanceMatrix(p.inst)) : null;
    if (!pb) return ROUND.test(p.part.name);
    const size = pb.getSize(new Vector3());
    return distToLine(pb.getCenter(new Vector3()), o, d) < Math.max(4, 0.06 * size.length());
  };
  // user overrides: a motor the user says is an intake / arm never drives wheels
  const overrideOf = (b: RigBody) => (b.drive ? opts.roles?.[actuators[b.drive.actuator].instanceId] : undefined);
  const INTAKE_WHEEL = /gecko|compliant|intake|flex|tubing/i;
  // bottom of the frame (everything that isn't a wheel): a drive wheel reaches below it, an intake wheel that is
  // merely flush with it is an intake
  let frameBottom = Infinity;
  for (const n of nodes) if (!wheelInfo(n.rp.part) && !isHardware(n.rp.part)) frameBottom = Math.min(frameBottom, n.box.min.y);
  const floorCandidates: { b: RigBody; p: RigPart }[] = [];
  for (const b of bodies) {
    b.round = !!b.axis && b.parts.every((p) => isHardware(p.part) || centredOn(p, b.pivot!, b.axis!));
    for (const p of b.parts) {
      const wi = wheelInfo(p.part);
      if (!wi) continue;
      const centre = new Vector3().applyMatrix4(instanceMatrix(p.inst));
      const axle = new Vector3(1, 0, 0).applyQuaternion(q4(p.inst.quaternion)).normalize();
      const reach = p.part.tubing ? holderDims(p.part.tubing).r : wi.radius; // tubing folds; its holder is what rolls
      if (Math.abs(axle.y) < 0.35 && (centre.y - reach < groundY + 6 || driveFloor.has(p.instanceId) || (overrideOf(b) === 'drive' && centre.y - reach < groundY + 60)) && (b.axis || b.id !== chassis) && (!overrideOf(b) || overrideOf(b) === 'drive') && (overrideOf(b) === 'drive' || !INTAKE_WHEEL.test(p.part.name) || centre.y - reach < frameBottom - 1.5)) floorCandidates.push({ b, p });
    }
  }
  // soft intake wheels on a single shaft near the floor are an intake that reaches the ground, not a drivetrain
  const floorBodies = new Set(floorCandidates.map((c) => c.b.id));
  const intakeOnly = floorBodies.size === 1 && floorCandidates.every((c) => INTAKE_WHEEL.test(c.p.part.name));
  const onFloorIds = new Set(intakeOnly ? [] : floorCandidates.map((c) => c.p.instanceId));
  for (const b of bodies) {
    for (const p of b.parts) {
      const wi = wheelInfo(p.part);
      if (!wi) continue;
      const m = instanceMatrix(p.inst);
      const centre = new Vector3().applyMatrix4(m);
      const axle = new Vector3(1, 0, 0).applyQuaternion(q4(p.inst.quaternion)).normalize();
      if (onFloorIds.has(p.instanceId)) {
        const w: RigWheel = { instanceId: p.instanceId, info: wi, centre, axle };
        if (wi.mecanum) {
          // roller axis at the bottom of the wheel, in the part frame: the top roller is (1,0,h)/√2;
          // rotate it about the axle (X) to the rim point that touches the floor
          const down = new Vector3(0, -1, 0).applyQuaternion(q4(p.inst.quaternion).invert());
          // rotating +Y about X by phi lands on the rim point that touches the floor; rollers follow the same turn
          const phi = Math.atan2(down.z, down.y);
          const e = new Vector3(1, 0, wi.mecanum).normalize().applyQuaternion(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), phi));
          const ew = e.applyQuaternion(q4(p.inst.quaternion));
          ew.y = 0;
          w.roller = ew.normalize();
        }
        b.wheels.push(w);
      } else if (b.axis) {
        b.rollers.push({ instanceId: p.instanceId, centre, axle, radius: wi.radius, width: wi.width, squish: wi.squish, grip: wi.grip });
      }
    }
  }

  // ---- 9b. treads on the floor: contact patches at both sprockets and along the bottom run (on the sprocket bodies,
  // which the tread couples like a chain)
  for (const t of treadLoops) {
    if (t.bottom > groundY + 6) continue;
    const A = bodies[t.c.a], B = bodies[t.c.b];
    if ((!A.axis || A.id === chassis) && (!B.axis || B.id === chassis)) continue;
    const id = t.c.rc.chain.instanceId;
    const info = (radius: number): WheelInfo => ({ radius, width: t.k.tread!.width, mecanum: 0, omni: false, squish: 1, grip: t.k.tread!.grip });
    const axle = t.c.rc.a.d.clone();
    const host = A.axis && A.id !== chassis ? A : B;
    const sameDir = Math.sign(t.c.rc.a.d.dot(t.c.rc.b.d)) || 1;
    if (A.axis && A.id !== chassis) A.wheels.push({ instanceId: `${id}#a`, info: info(t.Ra), centre: t.c.rc.a.c.clone(), axle, tread: id });
    if (B.axis && B.id !== chassis) B.wheels.push({ instanceId: `${id}#b`, info: info(t.Rb), centre: t.c.rc.b.c.clone(), axle: t.c.rc.b.d.clone().multiplyScalar(sameDir), tread: id });
    const dist = t.c.rc.a.c.distanceTo(t.c.rc.b.c);
    const n = Math.max(0, Math.floor(dist / 90));
    for (let k = 1; k <= n; k++) {
      const f = k / (n + 1);
      // (on the host sprocket's body: same surface speed when the sprockets match)
      const r = t.Ra + (t.Rb - t.Ra) * f;
      host.wheels.push({ instanceId: `${id}#${k}`, info: info(r), centre: t.c.rc.a.c.clone().lerp(t.c.rc.b.c, f), axle: host === A ? axle : t.c.rc.b.d.clone().multiplyScalar(sameDir), tread: id });
    }
  }

  // ---- 10. roles + labels
  const allDriven = (aid: number) => bodies.filter((b) => b.drive?.actuator === aid && b.axis && b.id !== chassis);
  const jammed: string[] = [];
  const turretRing = (b: RigBody) => b.parts.some((p) => p.part.splitOf?.piece === 'ring');
  const housingBody = new Map(actuatorNodes.map((ni, k) => [k, bodyOfNode(ni)]));
  for (const a of actuators) {
    if (a.body !== null && (!bodies[a.body].axis || a.body === chassis || housingBody.get(a.id) === a.body)) {
      // the output got joined to the motor's own mount (a part on the shaft touching the frame without a bearing)
      jammed.push(a.name.split('(')[0].trim());
      a.body = null;
    }
    const driven = allDriven(a.id);
    if (!driven.length) {
      a.role = 'idle';
      continue;
    }
    const o = opts.roles?.[a.instanceId];
    const round = driven.every((b) => b.round);
    if (a.kind === 'servo') {
      // continuous rotation: set by the user, or guessed (a goBILDA 2000 Series "Dual Mode" / CR servo turning only
      // rollers); a normal servo turns to an angle within its range
      const mode = opts.servoModes?.[a.instanceId];
      a.continuous = mode ? mode === 'cr' : /continuous|\bCR\b/i.test(a.name) || (/dual mode/i.test(a.name) && driven.some((b) => b.rollers.length) && round);
      if (a.continuous) a.rangeDeg = undefined;
    }
    // swerve steering: turns something about a vertical axis that carries drive wheels below it
    const carriesWheels = (top: RigBody) =>
      bodies.some((w) => {
        if (!w.wheels.length || w.id === top.id) return false;
        for (let c: number | null = w.parent; c !== null; c = bodies[c].parent) if (c === top.id) return true;
        return false;
      });
    const steers = driven.some((b) => b.axis && Math.abs(b.axis.y) > 0.9 && carriesWheels(b));
    if (o && o !== 'drive') a.role = o;
    else if (steers && o !== 'drive') a.role = 'steer';
    else if (driven.some((b) => b.wheels.length)) a.role = 'drive';
    else if (driven.some(turretRing)) a.role = 'turret';
    else if ((a.kind === 'motor' || a.continuous) && round) a.role = 'spinner';
    else a.role = 'arm';
  }
  const motors = actuators.filter((a) => a.role === 'drive');
  const driveWheels = bodies.flatMap((b) => b.wheels);
  // swerve: each wheel steered by the nearest steering body above it
  for (const b of bodies)
    for (const w of b.wheels)
      for (let c: number | null = b.parent; c !== null; c = bodies[c].parent) {
        const d = bodies[c].drive;
        if (d && actuators[d.actuator].role === 'steer') {
          w.steer = c;
          break;
        }
      }
  const robotBox = new Box3();
  for (const n of nodes) robotBox.union(n.box);
  const centre = robotBox.getCenter(new Vector3());
  // forward (same rule as the sim's autoFront): along the drive wheels' rolling direction, toward the intake rollers
  let fx = 0, fz = 0;
  for (const w of driveWheels) {
    fx += Math.abs(w.axle.z);
    fz += Math.abs(w.axle.x);
  }
  const fwdX = fx > fz * 1.2;
  const allRollers = bodies.flatMap((b) => b.rollers);
  let fSign = 1;
  if (allRollers.length) {
    const rc = allRollers.reduce((s, r) => s.add(r.centre), new Vector3()).multiplyScalar(1 / allRollers.length).sub(centre);
    const dd = fwdX ? rc.x : rc.z;
    if (Math.abs(dd) > 10) fSign = Math.sign(dd);
  }
  const fwdV = fwdX ? new Vector3(fSign, 0, 0) : new Vector3(0, 0, fSign);
  const rightV = new Vector3(0, 1, 0).cross(fwdV).negate(); // right = fwd × up
  let nSpin = 0, nArm = 0, nIdle = 0, nTurret = 0, nServo = 0, nSteer = 0;
  for (const a of actuators) {
    const short = a.kind === 'servo' ? 'Servo' : 'Motor';
    if (a.role === 'drive') {
      const ws = bodies.filter((b) => b.drive?.actuator === a.id).flatMap((b) => b.wheels);
      const c = ws.reduce((s, w) => s.add(w.centre), new Vector3()).multiplyScalar(1 / Math.max(1, ws.length));
      const rel = c.clone().sub(centre);
      const side = rel.dot(rightV) > 5 ? 'right' : rel.dot(rightV) < -5 ? 'left' : '';
      const fb = rel.dot(fwdV) > 5 ? 'front' : rel.dot(fwdV) < -5 ? 'back' : '';
      a.label = `Drive ${[fb, side].filter(Boolean).join('-') || ''}`.trim();
    } else if (a.role === 'spinner') {
      // the lowest set of rollers picks up from the floor (intake); rollers higher up move elements on (transfer)
      const lowest = (id: number) => Math.min(...allDriven(id).flatMap((b) => b.rollers.map((r) => r.centre.y)));
      // motors name the intake / transfers; a CR servo spinning a roller is its own control
      const rollerSpinners = actuators.filter((x) => x.role === 'spinner' && x.kind === 'motor' && allDriven(x.id).some((b) => b.rollers.length)).sort((x, y) => lowest(x.id) - lowest(y.id));
      const k = rollerSpinners.indexOf(a);
      // past the intake, a roller whose surface moves faster than ~3.5 m/s is a flywheel: it shoots (outtake), it
      // doesn't feed
      const surface = (x: Actuator) => Math.max(0, ...allDriven(x.id).flatMap((b) => b.rollers.map((r) => Math.abs(x.freeRadS * (b.drive?.ratio ?? 1)) * r.radius * 0.001)));
      const shooters = rollerSpinners.filter((x, i) => i > 0 && surface(x) >= 3.5);
      const feeders = rollerSpinners.filter((x, i) => i > 0 && !shooters.includes(x));
      if (a.kind === 'servo') a.label = `Servo roller ${++nServo}`;
      else if (k === 0) a.label = 'Intake';
      else if (shooters.includes(a)) a.label = shooters.length > 1 ? `Shooter ${shooters.indexOf(a) + 1}` : 'Shooter';
      else if (k > 0) a.label = feeders.length > 1 ? `Transfer ${feeders.indexOf(a) + 1}` : 'Transfer';
      else a.label = `Spinner ${++nSpin}`;
    } else if (a.role === 'steer') a.label = `Steer ${++nSteer}`;
    else if (a.role === 'turret') a.label = ++nTurret > 1 ? `Turret ${nTurret}` : 'Turret';
    else if (a.role === 'arm') a.label = `${a.kind === 'servo' ? 'Servo' : 'Arm'} ${++nArm}`;
    else a.label = `${short} ${++nIdle} (nothing attached)`;
  }
  for (const b of bodies) {
    if (b.id === chassis) b.label = 'Chassis';
    else if (b.drive) b.label = actuators[b.drive.actuator].label;
    else if (b.axis) b.label = 'Free joint';
    else b.label = 'Welded';
  }
  // a frame that only holds the bearings a roller / wheel shaft spins in doesn't spin with that shaft: hang it on
  // whatever the shaft itself is mounted on
  const spinning = (id: number) => {
    const d = bodies[id].drive;
    // (a turret's turntable carries what's on it whatever role its motor is given)
    if (bodies[id].parts.some((p) => p.part.splitOf?.piece === 'ring')) return false;
    return !!d && !!bodies[id].axis && (actuators[d.actuator].role === 'spinner' || actuators[d.actuator].role === 'drive');
  };
  for (const b of bodies) {
    if (b.drive || b.parent === null) continue;
    let p: number | null = b.parent;
    while (p !== null && p !== chassis && spinning(p)) p = bodies[p].parent;
    if (p !== b.parent) b.parent = p ?? chassis;
  }
  // free pivots: no motor, parts hanging off to one side of a level-ish axis -> they swing under gravity in the sim
  const under = (b: RigBody, anc: number) => {
    for (let cur: number | null = b.id; cur !== null; cur = bodies[cur].parent) if (cur === anc) return true;
    return false;
  };
  let passive = 0;
  for (const b of bodies) {
    if (!b.axis || !b.pivot || b.drive || b.parent === null || b.id === chassis || b.round || b.wheels.length || Math.abs(b.axis.y) > 0.6) continue;
    let m = 0;
    const c = new Vector3();
    for (const o of bodies) {
      if (!under(o, b.id)) continue;
      if (o.wheels.length) {
        m = -1; // a free pivot carrying drive wheels (a rocker / bogie): out of scope, keep it held
        break;
      }
      for (const p of o.parts) {
        const pb = p.part.bounds ? new Box3(v3(p.part.bounds[0]), v3(p.part.bounds[1])).applyMatrix4(instanceMatrix(p.inst)) : null;
        if (!pb) continue;
        m += p.part.massGrams;
        c.addScaledVector(pb.getCenter(new Vector3()), p.part.massGrams);
      }
    }
    if (m < 25) continue;
    c.multiplyScalar(1 / m);
    if (distToLine(c, b.pivot, b.axis) < 5) continue;
    b.passive = true;
    b.label = 'Free pivot';
    passive++;
  }

  // ---- 10b. a wheel near the floor that doesn't turn: say what holds it, so a wrong join can be found and fixed
  {
    const shortName = (i: number) => (i < N ? nodes[i].rp.part.name.replace(/\s*\(.*$/, '').slice(0, 48) : 'the motor shaft');
    const how = (why: string) =>
      why.startsWith('contact (axle)') ? 'sits flat against' :
      why.startsWith('contact') ? 'has a hole face pressed on' :
      why === 'screw' ? 'is screwed to' :
      why === 'screw head' ? 'is screwed to' :
      why.startsWith('carried') ? 'isn’t joined by holes or a shaft, so it rides along with' :
      why === 'shaft-lock' ? 'is locked on the shaft' :
      why.includes('hub') ? 'is bolted to the hub' :
      why === 'motor-out' || why === 'on motor shaft' ? 'is on the shaft of' :
      'is joined to';
    let told = 0;
    nodes.forEach((n, i) => {
      const wi = wheelInfo(n.rp.part);
      if (!wi || n.rp.part.tubing || told >= 4) return;
      const bi = bodyOfNode(i);
      if (bi === undefined) return;
      const b = bodies[bi];
      if (b.drive && b.axis && bi !== chassis) {
        // powered but not counted as a drive wheel (so its motor reads as an intake / spinner): say exactly why
        if (onFloorIds.has(n.rp.instanceId) || (INTAKE_WHEEL.test(n.rp.part.name) && !overrideOf(b))) return;
        const name = n.rp.part.name.replace(/\s*\(.*$/, '');
        const axle = new Vector3(1, 0, 0).applyQuaternion(n.q).normalize();
        const motorName = actuators[b.drive.actuator].label || 'its motor';
        let why: string;
        if (overrideOf(b)) why = `you set ${motorName} to “${overrideOf(b) === 'arm' ? 'Arm' : 'Intake'}” under Motor roles — set it back to Auto or Drive wheel`;
        else if (Math.abs(axle.y) >= 0.35) why = `its axle is tilted ${Math.round((Math.asin(Math.min(1, Math.abs(axle.y))) * 180) / Math.PI)}° from level (drive wheels need a level axle)`;
        else if (intakeOnly) why = 'it is the only powered wheel down at the floor and is a soft intake wheel';
        else if (INTAKE_WHEEL.test(n.rp.part.name) && bottomOf(n) >= frameBottom - 1.5) why = 'it is a soft intake wheel that doesn’t reach below the frame';
        else {
          let lowest = -1;
          nodes.forEach((o, j) => {
            if (lowest < 0 || bottomOf(o) < bottomOf(nodes[lowest])) lowest = j;
          });
          why = `its bottom is ${Math.round(bottomOf(n) - groundY)} mm above the lowest point of the robot (${lowest >= 0 ? nodes[lowest].rp.part.name.replace(/\s*\(.*$/, '') : '?'}), so it doesn’t reach the floor`;
        }
        notes.push(`${name} is turned by ${motorName} but isn’t counted as a drive wheel: ${why}.`);
        told++;
        return;
      }
      if (bottomOf(n) > groundY + 30 || INTAKE_WHEEL.test(n.rp.part.name)) return; // only drive-type wheels down at the floor
      const name = n.rp.part.name.replace(/\s*\(.*$/, '');
      const direct = rigid.edges.filter((e) => e.a === i || e.b === i).map((e) => ({ o: e.a === i ? e.b : e.a, why: e.why }));
      const list = direct.filter((d) => d.o >= N || !hw[d.o]).slice(0, 2).map((d) => `${how(d.why)} ${shortName(d.o)}`);
      if (bi === chassis || !b.axis)
        notes.push(`${name} can’t turn: it’s stuck to the frame — it ${list.join(' and ') || 'touches the frame'}. A wheel turns on a bearing (or a motor shaft) and is screwed only to its hub.`);
      else
        notes.push(`${name} turns freely but no motor drives it — it ${list.join(' and ') || 'sits on a shaft'}. Its hub / shaft must reach a motor (directly, or through gears / chain / belt).`);
      told++;
    });
  }

  // ---- 11. drivetrain kind
  let kind: Rig['drive']['kind'] = 'none';
  const plainWheels = driveWheels.filter((w) => !w.tread);
  if (driveWheels.length) {
    if (driveWheels.filter((w) => w.steer !== undefined).length >= 2) kind = 'swerve';
    else if (driveWheels.some((w) => w.tread)) kind = 'tread';
    else if (driveWheels.every((w) => w.info.mecanum)) kind = 'mecanum';
    else if (driveWheels.every((w) => w.info.omni)) {
      const axles = driveWheels.map((w) => w.axle);
      kind = axles.some((a) => Math.abs(a.x) > 0.3 && Math.abs(a.z) > 0.3) ? 'x-drive' : 'omni';
    } else kind = plainWheels.length >= 6 ? '6wd' : 'tank';
  }

  // ---- 12. mass + notes
  let mass = 0;
  const cog = new Vector3();
  for (const n of nodes) {
    const w = n.rp.part.massGrams;
    mass += w;
    cog.add(n.box.getCenter(new Vector3()).multiplyScalar(w));
  }
  cog.multiplyScalar(1 / Math.max(1, mass));
  if (!driveWheels.length) notes.push('No powered wheels touch the floor — the robot can’t drive yet. Wheels need a motor (directly or through gears/chain) and to be the lowest point.');
  if (carried) notes.push(`${carried} part${carried > 1 ? 's' : ''} not joined by holes ride along with what they touch.`);
  if (welded) notes.push(`${welded} loose assembl${welded > 1 ? 'ies are' : 'y is'} held to the chassis.`);
  if (nodes.some((n) => isSlide(n.rp.part))) notes.push('Linear slides are held at their current extension in this beta.');
  if (passive) notes.push(`${passive} free pivot${passive > 1 ? 's' : ''} with no motor swing${passive > 1 ? '' : 's'} on gravity and rest${passive > 1 ? '' : 's'} on stoppers / the floor.`);
  const freeJoints = bodies.filter((b) => b.axis && !b.drive && !b.passive && b.id !== chassis && b.parts.some((p) => !isBearing(p.part) && !isHardware(p.part))).length;
  if (freeJoints) notes.push(`${freeJoints} joint${freeJoints > 1 ? 's turn' : ' turns'} freely with no motor — held still.`);
  for (const j of jammed) notes.push(`${j}: what’s on its shaft is joined to the frame it’s mounted on, so it can’t turn. Is a part on the shaft screwed to, or touching, a plate without a bearing?`);
  for (const a of actuators) if (a.role === 'idle' && !jammed.includes(a.name.split('(')[0].trim())) notes.push(`${a.name.split('(')[0].trim()}: nothing is mounted on its output.`);
  if (motors.length && kind === 'mecanum') {
    const hands = driveWheels.map((w) => w.info.mecanum);
    if (Math.abs(hands.reduce<number>((s, h) => s + h, 0)) === hands.length) notes.push('All mecanum wheels are the same hand — use 2 Left + 2 Right (rollers form an X seen from above) or it can’t strafe.');
    else {
      // turning authority: each wheel's speed per unit yaw rate, vs. what a correct X layout gives
      let got = 0, ideal = 0;
      for (const w of driveWheels) {
        if (!w.roller) continue;
        const r = w.centre.clone().sub(cog).setY(0);
        const f = w.axle.clone().cross(new Vector3(0, -1, 0)).normalize();
        const fe = Math.abs(f.dot(w.roller));
        if (fe < 0.2) continue;
        got += Math.abs(r.clone().cross(w.roller).y) / fe;
        ideal += Math.abs(r.x) + Math.abs(r.z);
      }
      if (ideal > 0 && got < 0.6 * ideal) notes.push('Mecanum wheels look swapped: put Left wheels front-left + back-right and Right wheels front-right + back-left (rollers form an X seen from above), or the robot turns poorly.');
    }
  }
  // tidy: drop empty virtual bodies from the list order but keep ids stable
  return { bodies, actuators, couplings, groundY, mass, cog, drive: { kind, wheels: plainWheels.length + new Set(driveWheels.filter((w) => w.tread).map((w) => w.tread)).size, motors: motors.length }, chains, notes, detached };
}

/**
 * Leave out assemblies that don't touch the robot (a turret built in the air, not mounted yet): they would
 * otherwise be glued to the chassis, and their motors / rollers counted as the robot's. Touching = bounding boxes
 * within ~3 mm. The robot is the heaviest group that reaches the floor.
 */
function dropDetached(nodes: Node[], notes: string[], chains: [string, string][]): string[] {
  const n = nodes.length;
  if (n < 2) return [];
  const dsu = new DSU(n);
  const boxes = nodes.map((x) => x.box.clone().expandByScalar(1.5));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (boxes[i].intersectsBox(boxes[j])) dsu.union(i, j);
  // a drawn chain ties its two sprockets together (a motor hung on its chain counts as attached)
  const idx = new Map(nodes.map((x, i) => [x.rp.instanceId, i]));
  for (const [a, b] of chains) if (idx.has(a) && idx.has(b)) dsu.union(idx.get(a)!, idx.get(b)!);
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) (groups.get(dsu.find(i)) ?? groups.set(dsu.find(i), []).get(dsu.find(i))!).push(i);
  if (groups.size < 2) return [];
  let floor = Infinity;
  for (const x of nodes) floor = Math.min(floor, x.box.min.y);
  const stat = [...groups.values()].map((ids) => {
    let mass = 0, bottom = Infinity;
    for (const i of ids) {
      mass += Math.max(0.5, nodes[i].rp.part.massGrams);
      bottom = Math.min(bottom, nodes[i].box.min.y);
    }
    return { ids, mass, bottom, score: mass * (bottom < floor + 30 ? 1 : 0.02) };
  });
  stat.sort((a, b) => b.score - a.score);
  const drop = new Set<number>();
  let loose = 0;
  for (const g of stat.slice(1)) {
    for (const i of g.ids) drop.add(i);
    const real = g.ids.filter((i) => !isHardware(nodes[i].rp.part));
    if (real.length < 3) {
      loose += real.length;
      continue;
    }
    const names = new Map<string, number>();
    for (const i of real) {
      const gn = nodes[i].rp.inst.groupName;
      if (gn) names.set(gn, (names.get(gn) ?? 0) + 1);
    }
    const top = [...names.entries()].sort((a, b) => b[1] - a[1])[0];
    const what = top && top[1] >= real.length * 0.6 ? `“${top[0]}”` : `An assembly of ${real.length} parts`;
    const where = g.bottom > floor + 30 ? `, ${Math.round(g.bottom - floor)} mm up in the air,` : '';
    notes.push(`${what}${where} doesn’t touch the robot, so it is left out of Live Test. Attach it to try it.`);
  }
  if (loose) notes.push(`${loose} loose part${loose > 1 ? 's' : ''} not touching the robot ${loose > 1 ? 'are' : 'is'} left out.`);
  const out = [...drop].map((i) => nodes[i].rp.instanceId);
  for (let i = n - 1; i >= 0; i--) if (drop.has(i)) nodes.splice(i, 1);
  return out;
}

export const rigChassis = (rig: Rig) => rig.bodies.find((b) => b.label === 'Chassis')!;
