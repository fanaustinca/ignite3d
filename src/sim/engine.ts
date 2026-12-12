// Live Test (beta) physics: Rapier world with the robot (one dynamic chassis + kinematic mechanisms), a few
// field tiles with walls, and BIOBUZZ game elements (POLLEN / NECTAR).
//
// Drivetrain: wheels are frictionless cylinders for support; traction is solved here per wheel with impulses
// along each wheel's constrained direction (traction: forward + sideways; mecanum: the floor roller's axis;
// omni: forward only), capped by friction (μN) and motor stall force. Any wheel layout works — commands are
// mapped to motors by inverse kinematics of the wheels the robot actually has.
//
// Mechanisms (arms, intakes, servos) are kinematic bodies driven by angle; they push game elements but never
// fight the chassis, so nothing can explode. Soft intake wheels grab elements with a spring "squish" model.
import { GAME_HALF, GameField } from './field';
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { Box3, Matrix4, Quaternion, Vector3 } from 'three';
import type { CatalogPart } from '../types/cad';
import { instanceMatrix, q4, v3 } from '../lib/snap';
import { armLike, isHardware, isMotor, wheelInfo, type Rig, type RigBody } from '../lib/drive/rig';
import { spinAxisLocal, spinCentreLocal, toothInfo } from '../lib/drive/partInfo';
import { solidBoxes } from './solid';
import { BUILTIN_CATALOG } from '../data/catalog';
import { turretGeom } from '../lib/drive/turret';
import { GAME_ELEMENTS } from '../lib/gameElements';
import { holderDims, type TubingSpec } from '../lib/tubing';

type R = typeof RAPIER_NS;
let rapierP: Promise<R> | null = null;
export function loadRapier() {
  rapierP ??= import('@dimforge/rapier3d-compat').then(async (m) => {
    const R = (m as unknown as { default?: R }).default ?? (m as unknown as R);
    await R.init();
    return R;
  });
  return rapierP;
}

export const MM = 0.001;
export const IN = 0.0254;
const G = 9.81;
export const TILE = 24 * IN;
export const FIELD_TILES = 4;
export const HALF = (FIELD_TILES * TILE) / 2;
/** Practice: 4 × 4 tiles, nothing on them. Game: the full 6 × 6 tile BIOBUZZ field with the HIVES and FLOWERS. */
export type FieldMode = 'practice' | 'game';
export const ELEMENTS = {
  pollen: { r: (GAME_ELEMENTS[0].d * MM) / 2, m: 0.025, color: 0xf2cf1d },
  nectar: { r: (GAME_ELEMENTS[1].d * MM) / 2, m: 0.045, color: 0xd8262c },
} as const;
export type ElementKind = 'pollen' | 'nectarRed' | 'nectarBlue';

// collision groups: membership << 16 | filter
export const GROUND = 0x1, ROBOT = 0x2, ELEM = 0x4;
export const grp = (member: number, filter: number) => (member << 16) | filter;

export interface SimElement {
  id: number;
  kind: ElementKind;
  r: number;
  m: number;
  body: RAPIER_NS.RigidBody;
}
interface SimWheel {
  c: Vector3; // chassis-local (CAD frame, m)
  a: Vector3; // axle, chassis-local
  e: Vector3[]; // constrained ground directions, chassis-local, horizontal
  r: number;
  body: number; // rig body id (for the speed)
  driven: boolean;
  /** +1 when the wheel's own axle points along its joint axis, −1 when opposite. */
  sgn: number;
  /** swerve: the rig body that steers it (its c / a are then in the CAD frame at rest, moved by that body) */
  steer?: number;
  /** free wheel: rolls along f only (constrains `lat`) */
  free?: boolean;
}
interface SimRoller {
  body: number;
  c: Vector3; // in that body's frame (CAD, m)
  a: Vector3;
  R: number;
  w: number;
  squish: number;
  /** radius of its rigid core (m): what's left when the tread and the ball have squished all they can */
  core: number;
  /** surgical tubing: the free length (m) — bent tubes push along their motion, not straight out from the hub */
  tube?: number;
  /** Friction coefficient on game elements. */
  grip: number;
}
interface StopShape {
  shape: RAPIER_NS.Shape;
  /** rest-frame (CAD m) box, for a quick reject */
  box: Box3;
  /** owner: chassis id or a moving body id */
  owner: number;
  /** hull points (rest frame, CAD m), for the floor check */
  pts: Vector3[];
}
/** One piece of surgical tubing: bends back when it meets the floor, the frame or a game element. */
export interface SimTube {
  /** rig body the holder is on (the joint it spins with) */
  body: number;
  /** body whose pose carries it (moving ancestor or chassis) */
  owner: number;
  /** where the free length starts, its straight direction, the holder axle (rest frame, CAD m) */
  base: Vector3;
  dir: Vector3;
  axle: Vector3;
  L: number; // free length (m)
  rad: number; // outer radius (m)
  /** tip angle (rad; negative = flicked past straight) and which way it bends (+1 / −1 about the axle) */
  phi: number;
  side: number;
  /** how fast the tip angle is changing (rad/s): latex flicks back past straight and settles */
  vel: number;
  /** where along it (fraction of L) the bend ends: it's pushed at that point and straight beyond it */
  c: number;
  /** first natural frequency, still (rad/s), and damping ratio */
  w0: number;
  zeta: number;
  /** tip force per radian of bend when still (N/rad) and the tube's mass per length (kg/m) */
  k: number;
  lam: number;
  silicone: boolean;
}
interface MovingBody {
  rig: RigBody;
  /** free pivot: swings under gravity (no motor) */
  passive: boolean;
  omega: number;
  rb: RAPIER_NS.RigidBody | null; // kinematic, null when it has no colliders
  angle: number;
  speed: number; // rad/s about its axis (relative to parent), this step
  axis: Vector3; // in parent frame at rest (CAD, unit)
  pivot: Vector3; // m
  world: Matrix4; // current world transform (CAD m-frame -> world)
}

export interface Commands {
  /** Robot-relative velocity request in [-1, 1]: forward, strafe right, turn clockwise. */
  fwd: number;
  strafe: number;
  turn: number;
  /** Per actuator: motor power [-1, 1] (spinners, arms) or servo velocity [-1, 1]. */
  act: Record<number, number>;
  /** Per position servo: the angle to turn to (deg at the spline, 0 = as built). Overrides `act` for it. */
  target?: Record<number, number>;
}

export interface Telemetry {
  speed: number; // m/s
  heading: number; // deg
  motors: Record<number, number>; // power
  angles: Record<number, number>; // deg, per actuator (arms / servos)
  /** deg, per free pivot (rig body id) */
  pivots: Record<number, number>;
  tipped: boolean;
  /** game elements inside the robot */
  held: { pollen: number; nectar: number };
  /** actuators held at a hard stop this step */
  stopped: Record<number, boolean>;
}

const tmpQ = new Quaternion();

export class Sim {
  R: R;
  world: RAPIER_NS.World;
  rig: Rig;
  chassis: RAPIER_NS.RigidBody;
  chassisId: number;
  /** Robot heading offset (which CAD direction is "forward"): radians about +Y applied to +Z. */
  frontYaw = 0;
  wheels: SimWheel[] = [];
  rollers: SimRoller[] = [];
  moving = new Map<number, MovingBody>();
  order: number[] = []; // moving bodies, parents first
  elements: SimElement[] = [];
  private nextEl = 1;
  mass: number; // kg
  com: Vector3; // chassis-local (m)
  invI: Vector3; // chassis-local diagonal inverse inertia
  motorPower: Record<number, number> = {};
  servoTarget: Record<number, number> = {};
  /** Per spinner actuator: power sign that pulls game elements INTO the robot. */
  inSign: Record<number, number> = {};
  /** Max robot speed (m/s) / turn rate (rad/s) from the motors + wheels. */
  vmax = 0;
  wmax = 0;
  spawn: { p: Vector3; q: Quaternion };
  t = 0;
  /** Robot footprint radius (m), for spawning game elements clear of it. */
  reach = 0.3;
  /** Hard stops: hull shapes of arm parts (by moving body) and of everything they could hit. */
  private armShapes = new Map<number, StopShape[]>();
  private obstacles: StopShape[] = [];
  private obstaclesFor = new Map<number, number[]>();
  /** Arm shape × obstacle pairs that already overlap at rest, with how deep (m): they may not get deeper. */
  private restOverlap = new Map<string, number>();
  private meshed = new Set<string>();
  /** Actuators that turn a turret's turntable. */
  private turretAct = new Set<number>();
  stopped: Record<number, boolean> = {};
  /** free pivots: mass points (owner body, rest-frame CAD m, kg) of everything that swings with each */
  private swingMass = new Map<number, { owner: number; p: Vector3; m: number }[]>();
  /** rest-frame (CAD m) points that must stay above the floor, per moving body (its parts + its rollers' rims) */
  private floorPts = new Map<number, Vector3[]>();
  /** angular impulse (N·m·s) on free pivots from rollers / tubing pushing on things, applied next step */
  private extImpulse = new Map<number, number>();
  private prevV = new Vector3();
  private accel = new Vector3();
  tubes: SimTube[] = [];
  /** balls an intake roller / tubing is working on this step (they spin and slip: no rolling-resistance calming) */
  private elDriven = new Set<number>();
  /** the robot's bounding box (chassis frame, m): game elements inside it count as held */
  robotBox = new Box3();
  /** how many times a fling / launch was calmed (for tests + the stats readout) */
  flings = 0;
  private elPrevV = new Map<number, number>();
  private elEma = new Map<number, Vector3>();
  /** per moving body: farthest point of its parts from the pivot (m) */
  private armReach = new Map<number, number>();
  private elementOf = new Map<number, SimElement>();
  private floorBallsAt = -1;
  private floorBalls: { c: { x: number; y: number; z: number }; r: number }[] = [];
  private ptsSphere = new Map<number, { c: Vector3; r: number }>();
  private robotHandles: Set<number> | null = null;

  /** half the field's inside width (m) */
  half = HALF;
  field: FieldMode = 'practice';
  game: GameField | null = null;
  private spawnCentre = new Vector3();
  constructor(R: R, rig: Rig, _catalog: Record<string, CatalogPart>, meshOf: (p: CatalogPart, inst?: { instanceId: string }) => { triangles: Float32Array } | null, opts: { field?: FieldMode } = {}) {
    this.field = opts.field ?? 'practice';
    this.half = this.field === 'game' ? GAME_HALF : HALF;
    this.R = R;
    this.rig = rig;
    this.world = new R.World({ x: 0, y: -G, z: 0 });
    this.world.timestep = 1 / 120;
    // more solver passes + CCD substeps: a ball wedged between an intake and the frame settles instead of popping out
    this.world.integrationParameters.numSolverIterations = 8;
    this.world.integrationParameters.maxCcdSubsteps = 4;
    // contacts are found this far ahead (default 2 mm): a ball moving 3 m/s covers 25 mm a step, and without a contact
    // waiting for it, it sinks that deep into a thin plate (a printed ramp) before anything pushes back — or through it
    this.world.integrationParameters.normalizedPredictionDistance = 0.03;
    this.buildField();
    const chassis = rig.bodies.find((b) => b.label === 'Chassis')!;
    this.chassisId = chassis.id;

    // which bodies move on their own (have a joint + a driver); everything else is welded to its moving ancestor
    const movingIds = new Set(rig.bodies.filter((b) => b.axis && (b.drive || b.passive) && b.parent !== null).map((b) => b.id));
    const ownerOf = (b: RigBody): number => {
      let cur: RigBody | undefined = b;
      while (cur && cur.id !== chassis.id && !movingIds.has(cur.id)) cur = cur.parent === null ? undefined : rig.bodies[cur.parent];
      return cur ? cur.id : chassis.id;
    };

    // spawn: centre of the field, lowest point 2 mm above the tiles
    const box = new Box3();
    for (const b of rig.bodies) for (const p of b.parts) if (!isHardware(p.part)) box.union(partBox(p.part, p.inst));
    const centre = box.getCenter(new Vector3());
    this.reach = (Math.hypot(box.max.x - box.min.x, box.max.z - box.min.z) / 2) * MM;
    this.robotBox = box.clone().applyMatrix4(new Matrix4().makeScale(MM, MM, MM));
    this.spawn = { p: new Vector3(-centre.x * MM, -rig.groundY * MM + 0.002, -centre.z * MM), q: new Quaternion() };
    this.spawnCentre.set(centre.x * MM, 0, centre.z * MM);

    this.chassis = this.world.createRigidBody(
      // soft CCD only: hard CCD stops the chassis dead at a 25 g ball's time of impact (it ignores dominance)
      R.RigidBodyDesc.dynamic().setTranslation(this.spawn.p.x, this.spawn.p.y, this.spawn.p.z).setSoftCcdPrediction(0.03).setLinearDamping(0.05).setAngularDamping(0.4),
    );

    // mass properties of the whole robot on the chassis (mechanisms are kinematic, their mass still counts)
    this.mass = Math.max(0.2, rig.mass / 1000);
    this.com = rig.cog.clone().multiplyScalar(MM);
    const I = new Vector3();
    for (const b of rig.bodies)
      for (const p of b.parts) {
        const pb = partBox(p.part, p.inst);
        const m = p.part.massGrams / 1000;
        const s = pb.getSize(new Vector3()).multiplyScalar(MM);
        const d = pb.getCenter(new Vector3()).multiplyScalar(MM).sub(this.com);
        I.x += (m * (s.y * s.y + s.z * s.z)) / 12 + m * (d.y * d.y + d.z * d.z);
        I.y += (m * (s.x * s.x + s.z * s.z)) / 12 + m * (d.x * d.x + d.z * d.z);
        I.z += (m * (s.x * s.x + s.y * s.y)) / 12 + m * (d.x * d.x + d.y * d.y);
      }
    I.max(new Vector3(1e-3, 1e-3, 1e-3));
    this.invI = new Vector3(1 / I.x, 1 / I.y, 1 / I.z);
    this.chassis.setAdditionalMassProperties(this.mass, { x: this.com.x, y: this.com.y, z: this.com.z }, { x: I.x, y: I.y, z: I.z }, { x: 0, y: 0, z: 0, w: 1 }, true);

    // moving bodies (kinematic), parents first
    const visit = (id: number) => {
      if (this.moving.has(id) || !movingIds.has(id)) return;
      const b = rig.bodies[id];
      const parentOwner = b.parent === null ? chassis.id : ownerOf(rig.bodies[b.parent]);
      if (parentOwner !== chassis.id) visit(parentOwner);
      const hasDriveWheels = b.wheels.length > 0;
      const rb = hasDriveWheels ? null : this.world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(this.spawn.p.x, this.spawn.p.y, this.spawn.p.z).setSoftCcdPrediction(0.03));
      this.moving.set(id, { rig: b, passive: !b.drive && !!b.passive, omega: 0, rb, angle: 0, speed: 0, axis: b.axis!.clone().normalize(), pivot: b.pivot!.clone().multiplyScalar(MM), world: new Matrix4() });
      this.order.push(id);
    };
    for (const id of movingIds) visit(id);

    // colliders: every non-hardware part goes on the body that carries it
    const wheelIds = new Set(rig.bodies.flatMap((b) => b.wheels.map((w) => w.instanceId)));
    const rollerIds = new Map(rig.bodies.flatMap((b) => b.rollers.map((r) => [r.instanceId, r] as const)));
    for (const b of rig.bodies) {
      const owner = ownerOf(b);
      const mv = this.moving.get(owner);
      const target = owner === chassis.id ? this.chassis : mv?.rb;
      if (!target) continue; // drive-wheel bodies: wheels are handled as contacts
      for (const p of b.parts) {
        if (isHardware(p.part) || wheelIds.has(p.instanceId)) continue;
        const roller = rollerIds.get(p.instanceId);
        if (roller) {
          // soft intake wheel: a rigid core (radius − squish); the squish is modelled as a spring in step()
          // the rigid core leaves room for the tread AND the foam ball to squish (POLLEN / NECTAR give ~6 mm)
          const tubing = p.part.tubing;
          // (a foam ball squished between an intake wheel and the frame gives a lot: the spring does the work, the core
          // only stops a ball going right through the wheel)
          const core = tubing ? holderDims(tubing).r + 1 : Math.max(roller.radius * 0.3, roller.radius - roller.squish - 12);
          if (tubing) this.addTubes(b.id, owner, p.inst, tubing);
          // rim (after the tread squishes) must stay above the floor when an arm / free pivot carries it
          const rim = (tubing ? core : roller.radius - roller.squish * 0.6) * MM;
          const e1 = Math.abs(roller.axle.y) < 0.9 ? new Vector3(0, 1, 0).cross(roller.axle).normalize() : new Vector3(1, 0, 0);
          const e2 = roller.axle.clone().cross(e1).normalize();
          const fp = this.floorPts.get(owner) ?? this.floorPts.set(owner, []).get(owner)!;
          for (let k = 0; k < 16; k++)
            for (const sd of [-0.5, 0.5]) {
              const a = (k / 16) * Math.PI * 2;
              fp.push(roller.centre.clone().multiplyScalar(MM).addScaledVector(roller.axle, sd * roller.width * MM).addScaledVector(e1, Math.cos(a) * rim).addScaledVector(e2, Math.sin(a) * rim));
            }
          const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), roller.axle);
          this.world.createCollider(
            R.ColliderDesc.cylinder((roller.width / 2) * MM, core * MM)
              .setTranslation(roller.centre.x * MM, roller.centre.y * MM, roller.centre.z * MM)
              .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
              .setFriction(roller.grip)
              .setFrictionCombineRule(R.CoefficientCombineRule.Max)
              .setDensity(0)
              .setCollisionGroups(grp(ROBOT, ELEM)),
            target,
          );
          this.rollers.push({ body: owner, c: roller.centre.clone().multiplyScalar(MM), a: roller.axle.clone(), R: roller.radius * MM, w: roller.width * MM, squish: roller.squish * MM, grip: roller.grip, core: core * MM, tube: tubing ? holderDims(tubing).out * MM : undefined });
          continue;
        }
        // game elements touch the real shape (a stopper, a U-channel, a funnel): triangle mesh; the floor only
        // needs the convex hull (and only the chassis can touch the floor)
        const hull = hullDesc(R, p.part, p.inst, meshOf);
        // a round part (gear, wheel, hub, shaft) turning on its own axis
        const pcen = partBox(p.part, p.inst).getCenter(new Vector3());
        const roundOnAxis = owner === b.id && !!b.axis && !!b.pivot && (!!p.part.splitOf || !!toothInfo(p.part) || !!wheelInfo(p.part) || /hub|shaft|spacer|collar/i.test(p.part.name)) && pcen.clone().sub(b.pivot).cross(b.axis).length() < 3;
        // bare metal spinning on its axis slips on a foam ball (soft rollers grip through their own model): with
        // full friction a 1000 rpm hub or sprocket kicks balls across the field
        const fr = roundOnAxis && owner !== chassis.id ? 0.15 : 0.6;
        // game elements meet solid shapes: a smooth cylinder for a round part spinning on its axis (no corners to
        // kick balls), else the part's mesh as a few solid boxes (no hollow shell to sink into, far cheaper than
        // triangles). The floor only needs the chassis' convex hulls.
        // a wheel / roller or a bare shaft held still (no motor: an idler row, a bar across the robot) is still round: a
        // ball rides over it as over a real roller instead of hitting the corner of a box. Rubber grips the ball
        // (that's how a ball spun by an intake wheel climbs a row of rollers), steel doesn't
        const wiStill = !roundOnAxis ? wheelInfo(p.part) : null;
        const roundStill = !roundOnAxis && (!!wiStill || /\b(REX|D|round)\s+shaft\b/i.test(p.part.name));
        // an uploaded part (a printed ramp, a curved guide) is often sloped or curved: as boxes it would be a staircase
        // that stops a ball dead, so balls meet its real surface
        const elemCols = p.part.splitOf && p.part.splitOf.piece !== 'pinion' ? turretColliders(R, p.part, p.inst) : roundOnAxis && owner !== chassis.id ? roundCollider(R, p.part, p.inst) : roundStill ? roundCollider(R, p.part, p.inst) : p.part.isCustom || p.part.plate ? (meshColliders(R, p.part, p.inst, meshOf) ?? boxColliders(R, p.part, p.inst, meshOf)) : boxColliders(R, p.part, p.inst, meshOf);
        const frE = roundStill ? (wiStill ? 1.2 : 0.3) : fr;
        for (const d of elemCols ?? (hull ? [hull] : [])) {
          d.setFriction(frE).setFrictionCombineRule(R.CoefficientCombineRule.Min).setRestitution(0.1).setDensity(0).setCollisionGroups(grp(ROBOT, ELEM));
          this.world.createCollider(d, target);
        }
        if (owner === chassis.id) {
          const g = hullDesc(R, p.part, p.inst, meshOf);
          if (g) this.world.createCollider(g.setFriction(0.6).setRestitution(0.05).setRestitutionCombineRule(R.CoefficientCombineRule.Min).setDensity(0).setCollisionGroups(grp(ROBOT, GROUND)), target);
        }
        const st = stopShape(R, p.part, p.inst, meshOf, owner);
        if (st) {
          // a round part (gear, wheel, turntable) turning on its own axis never runs into anything new
          const stopRound = owner === b.id && !!b.axis && !!b.pivot && (!!p.part.splitOf || !!toothInfo(p.part) || !!wheelInfo(p.part)) && pcen.clone().sub(b.pivot).cross(b.axis).length() < 3;
          if (owner !== chassis.id && !stopRound) {
            (this.armShapes.get(owner) ?? this.armShapes.set(owner, []).get(owner)!).push(st.shrunk);
            (this.floorPts.get(owner) ?? this.floorPts.set(owner, []).get(owner)!).push(...st.shrunk.pts);
          }
          this.obstacles.push(st.full);
        }
      }
    }

    // how far each moving body's parts reach from its pivot (for the swept stop check + ball speed limits)
    for (const b of rig.bodies) {
      const id = ownerOf(b);
      const m = this.moving.get(id);
      if (!m) continue;
      for (const p of b.parts) {
        if (isHardware(p.part)) continue;
        const bx = partBox(p.part, p.inst);
        for (const x of [bx.min.x, bx.max.x])
          for (const y of [bx.min.y, bx.max.y])
            for (const z of [bx.min.z, bx.max.z]) {
              const d = new Vector3(x, y, z).multiplyScalar(MM).sub(m.pivot);
              const r = d.addScaledVector(m.axis, -d.dot(m.axis)).length();
              if (r > (this.armReach.get(id) ?? 0)) this.armReach.set(id, r);
            }
      }
    }

    // drive wheels: a frictionless cylinder on the chassis + a traction contact solved in step()
    for (const b of rig.bodies)
      for (const w of b.wheels) {
        const c = w.centre.clone().multiplyScalar(MM);
        const r = w.info.radius * MM;
        const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), w.axle);
        this.world.createCollider(
          R.ColliderDesc.cylinder(Math.max(0.004, (w.info.width / 2) * MM * 0.9), r - 0.0004)
            .setTranslation(c.x, c.y, c.z)
            .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
            .setFriction(0)
            .setFrictionCombineRule(R.CoefficientCombineRule.Min)
            .setRestitution(0)
            .setDensity(0)
            .setCollisionGroups(grp(ROBOT, GROUND | ELEM)),
          this.chassis,
        );
        const f = w.axle.clone().cross(new Vector3(0, -1, 0)).normalize(); // floor point's surface velocity for +ω
        const lat = new Vector3(0, 1, 0).cross(f).normalize();
        // the motor-driven body this wheel spins with (a drive body is "moving"; a free wheel has none)
        const driven = movingIds.has(b.id);
        // constrained floor directions: a free wheel rolls freely along f (traction keeps only sideways grip;
        // free mecanum / omni wheels constrain nothing)
        const e = w.info.mecanum && w.roller ? (driven ? [w.roller.clone()] : []) : w.info.omni ? (driven ? [f.clone()] : []) : driven ? [f.clone(), lat] : [lat];
        const sgn = b.axis ? Math.sign(b.axis.dot(w.axle)) || 1 : 1;
        this.wheels.push({ c, a: w.axle.clone(), e, r, body: driven ? b.id : -1, driven, sgn, steer: w.steer, free: !driven });
      }
    // free pivots: everything that swings with each one (its parts + whatever rides on it)
    for (const [id, m] of this.moving) {
      if (!m.passive) continue;
      const list: { owner: number; p: Vector3; m: number }[] = [];
      for (const b of rig.bodies) {
        const o = ownerOf(b);
        if (o === chassis.id || !this.chainOf(o).has(id)) continue;
        for (const p of b.parts) list.push({ owner: o, p: partBox(p.part, p.inst).getCenter(new Vector3()).multiplyScalar(MM), m: p.part.massGrams / 1000 });
      }
      this.swingMass.set(id, list);
      // a free pivot also keeps its riders' rollers off the floor
      for (const [o, pts] of this.floorPts) if (o !== id && this.chainOf(o).has(id) && this.rig.bodies[o].round) (this.floorPts.get(id) ?? this.floorPts.set(id, []).get(id)!).push(...pts);
    }
    for (const [id] of this.moving)
      for (const [o, pts] of this.floorPts)
        if (o !== id && !this.moving.get(id)!.passive && this.rig.bodies[id].drive && armLike(this.rig.actuators[this.rig.bodies[id].drive!.actuator]) && this.chainOf(o).has(id) && this.rig.bodies[o].round)
          this.floorPts.get(id)?.push(...pts);
    for (const b of rig.bodies) if (b.drive && b.parts.some((p) => p.part.splitOf?.piece === 'ring')) this.turretAct.add(b.drive.actuator);
    // gears / sprockets in mesh overlap by design: those bodies never stop each other
    for (const c of rig.couplings) {
      const a = ownerOf(rig.bodies[c.a]), b = ownerOf(rig.bodies[c.b]);
      this.meshed.add(`${a}:${b}`).add(`${b}:${a}`);
    }
    this.computeLimits();
    this.computeInSigns();
    this.frontYaw = this.autoFront();
    this.prepareStops();
    this.updateKinematics(0);
    this.syncWorld();
    // game field: start on the red side, front toward the HIVE
    if (this.field === 'game') this.placeAt(new Vector3(-1.3, 0, 0), new Vector3(1, 0, 0));
  }

  // ------------------------------------------------------------------ hard stops (arms hit the frame / stoppers)
  /** Moving body ids from `id` up to the chassis. */
  private chainOf(id: number) {
    const out = new Set<number>([id]);
    let cur: number | null = this.rig.bodies[id].parent;
    while (cur !== null) {
      out.add(cur);
      cur = this.rig.bodies[cur].parent;
    }
    return out;
  }
  private related(a: number, b: number) {
    return this.chainOf(a).has(b) || this.chainOf(b).has(a);
  }
  private prepareStops() {
    // only arms / servos stop on things; spinners turn freely (their parts are round)
    for (const [id, list] of this.armShapes) {
      const act = this.rig.actuators[this.rig.bodies[id].drive?.actuator ?? -1];
      const m = this.moving.get(id);
      if (!m || (!m.passive && (!act || (act.role !== 'arm' && act.role !== 'turret')))) {
        this.armShapes.delete(id);
        continue;
      }
      // parts around the pivot (hub, shaft, gear) are the joint itself
      const keep = list.filter((s) => {
        const c = s.box.getCenter(new Vector3());
        const d = c.clone().sub(m.pivot);
        const radial = d.addScaledVector(m.axis, -d.dot(m.axis)).length();
        return radial > 0.022 || s.box.getSize(new Vector3()).length() > 0.09;
      });
      this.armShapes.set(id, keep);
      // what already overlaps at rest is part of the build (a joint, a part that sits in another, an intake drawn
      // resting on its stopper, a stopper inside a channel's hull): it may slide along / move out, never sink deeper
      for (const [k, a] of keep.entries())
        for (const [j, o] of this.obstacles.entries()) {
          if (o.owner === id || this.meshed.has(`${id}:${o.owner}`) || (o.owner !== this.chassisId && this.related(id, o.owner))) continue;
          if (a.box.intersectsBox(o.box) && intersects(a, IDENT, o, IDENT)) this.restOverlap.set(`${id}:${k}:${j}`, depth(a, IDENT, o, IDENT));
        }
    }
  }
  /** Pose (relative to the chassis, CAD m frame) of a moving body if its own angle were `angle`. */
  private relPose(id: number, angle?: number): Matrix4 {
    const b = this.moving.get(id);
    const parentId = this.rig.bodies[id].parent;
    let parent = new Matrix4();
    if (parentId !== null && parentId !== this.chassisId) {
      // nearest moving ancestor
      let cur: number | null = parentId;
      while (cur !== null && cur !== this.chassisId && !this.moving.has(cur)) cur = this.rig.bodies[cur].parent;
      if (cur !== null && cur !== this.chassisId) parent = this.relPose(cur);
    }
    if (!b) return parent;
    const a = angle ?? b.angle;
    return parent
      .multiply(new Matrix4().makeTranslation(b.pivot.x, b.pivot.y, b.pivot.z))
      .multiply(new Matrix4().makeRotationAxis(b.axis, a))
      .multiply(new Matrix4().makeTranslation(-b.pivot.x, -b.pivot.y, -b.pivot.z));
  }
  /** Would moving body `id` hit something at this angle? */
  private blockedAt(id: number, angle: number) {
    const shapes = this.armShapes.get(id);
    if (!shapes?.length) return false;
    const M = this.relPose(id, angle);
    // the arm's parts where they'd be, and the box round all of them (most obstacles are nowhere near it)
    const boxes = shapes.map((a) => a.box.clone().applyMatrix4(M));
    const all = boxes.reduce((u, b) => u.union(b), new Box3());
    const poses = new Map<number, Matrix4>();
    const poseOf = (owner: number) => {
      if (owner === this.chassisId) return IDENT;
      let p = poses.get(owner);
      if (!p) poses.set(owner, (p = this.relPose(owner)));
      return p;
    };
    const ob = new Box3();
    let cand = this.obstaclesFor.get(id);
    if (!cand) {
      // what it can hit never changes: not itself, not parts it's meshed with, not its own parents / children
      cand = [...this.obstacles.keys()].filter((j) => {
        const o = this.obstacles[j];
        return o.owner !== id && !this.meshed.has(`${id}:${o.owner}`) && (o.owner === this.chassisId || !this.related(id, o.owner));
      });
      this.obstaclesFor.set(id, cand);
    }
    for (const j of cand) {
      const o = this.obstacles[j];
      const P = poseOf(o.owner);
      if (P === IDENT) ob.copy(o.box);
      else ob.copy(o.box).applyMatrix4(P);
      if (!all.intersectsBox(ob)) continue;
      for (const [k, a] of shapes.entries()) {
        if (!boxes[k].intersectsBox(ob)) continue;
        const rest = this.restOverlap.get(`${id}:${k}:${j}`);
        if (rest === undefined ? intersects(a, M, o, P) : depth(a, M, o, P) > rest + 0.0008) return true;
      }
    }
    return false;
  }

  /** How far (m) a moving body's parts / rollers would sink into the floor at this angle (0 = clear). */
  private floorPen(id: number, angle: number) {
    const pts = this.floorPts.get(id);
    if (!pts?.length) return 0;
    const W = this.chassisMatrix().multiply(this.relPose(id, angle));
    const e = W.elements;
    let pen = 0;
    for (const p of pts) pen = Math.max(pen, -(e[1] * p.x + e[5] * p.y + e[9] * p.z + e[13]));
    return pen;
  }
  /** How far (m) a free pivot's rollers / parts would sink into a game element lying on the floor (it can't give way). */
  private ballPen(id: number, angle: number) {
    const pts = this.floorPts.get(id);
    if (!pts?.length || !this.elements.length) return 0;
    // balls on the floor (once per step), and only those within reach of this body's points
    if (this.floorBallsAt !== this.t) {
      this.floorBallsAt = this.t;
      this.floorBalls = this.elements.filter((e) => e.body.translation().y < e.r * 1.2).map((e) => ({ c: e.body.translation(), r: e.r }));
    }
    if (!this.floorBalls.length) return 0;
    let sph = this.ptsSphere.get(id);
    if (!sph) {
      const c = pts.reduce((a, p) => a.add(p), new Vector3()).multiplyScalar(1 / pts.length);
      sph = { c, r: Math.max(...pts.map((p) => p.distanceTo(c))) };
      this.ptsSphere.set(id, sph);
    }
    const W = this.chassisMatrix().multiply(this.relPose(id, angle));
    const sc = sph.c.clone().applyMatrix4(W);
    const balls = this.floorBalls.filter((b) => Math.hypot(b.c.x - sc.x, b.c.y - sc.y, b.c.z - sc.z) < sph!.r + b.r);
    if (!balls.length) return 0;
    const q = new Vector3();
    let pen = 0;
    for (const p of pts) {
      q.copy(p).applyMatrix4(W);
      for (const b of balls) {
        const d = Math.hypot(q.x - b.c.x, q.y - b.c.y, q.z - b.c.z);
        if (d < b.r) pen = Math.max(pen, b.r - d);
      }
    }
    return pen;
  }
  /**
   * How far toward `angle` body `id` can turn this step before it meets something. A fast arm / swinging intake is
   * checked in short hops (≤ 5 mm of travel at its tip), so it can't jump through a thin plate or a stopper.
   */
  private sweep(id: number, angle: number, cur: number) {
    const reach = this.armReach.get(id) ?? 0.15;
    const n = Math.max(1, Math.min(10, Math.ceil((Math.abs(angle - cur) * reach) / 0.005)));
    let prev = cur;
    for (let i = 1; i <= n; i++) {
      const a = cur + ((angle - cur) * i) / n;
      if (this.hitOnce(id, a, prev)) return prev;
      prev = a;
    }
    return angle;
  }
  /** Moving `id` to `angle` (from `cur`, a short hop) runs it into the frame / a stopper / the floor. */
  private hitOnce(id: number, angle: number, cur: number) {
    if (this.armShapes.has(id) && this.blockedAt(id, angle) && !this.blockedAt(id, cur)) return true;
    const p1 = this.floorPen(id, angle);
    if (p1 > 0.0015 && p1 > this.floorPen(id, cur) + 1e-5) return true;
    if (!this.moving.get(id)?.passive) return false;
    const b1 = this.ballPen(id, angle);
    return b1 > 0.004 && b1 > this.ballPen(id, cur) + 1e-5;
  }
  /** Free pivots above body `id` (nearest first), for reaction torques. */
  private passiveAbove(id: number) {
    const out: MovingBody[] = [];
    for (let cur: number | null = id; cur !== null && cur !== this.chassisId; cur = this.rig.bodies[cur].parent) {
      const m = this.moving.get(cur);
      if (m?.passive) out.push(m);
    }
    return out;
  }
  /** An impulse J (N·s, world) on the robot at world point P: torque it about every free pivot it hangs from. */
  private pushPivots(id: number, P: Vector3, J: Vector3) {
    for (const m of this.passiveAbove(id)) {
      const piv = m.pivot.clone().applyMatrix4(m.world);
      const ax = m.axis.clone().transformDirection(m.world);
      this.extImpulse.set(m.rig.id, (this.extImpulse.get(m.rig.id) ?? 0) + P.clone().sub(piv).cross(J).dot(ax));
    }
  }
  /** Gravity (+ the chassis' acceleration) on a free pivot: torque about its axis and its inertia. */
  private swingTorque(m: MovingBody) {
    const piv = m.pivot.clone().applyMatrix4(m.world);
    const ax = m.axis.clone().transformDirection(m.world);
    const g = new Vector3(0, -G, 0).sub(this.accel);
    let tau = 0, I = 1e-5;
    const r = new Vector3();
    for (const q of this.swingMass.get(m.rig.id) ?? []) {
      const W = q.owner === m.rig.id ? m.world : this.moving.get(q.owner)?.world ?? m.world;
      r.copy(q.p).applyMatrix4(W).sub(piv);
      tau += q.m * r.clone().cross(g).dot(ax);
      r.addScaledVector(ax, -r.dot(ax));
      I += q.m * r.lengthSq();
    }
    return { tau, I };
  }

  /** Contact impulses of game elements on mechanism colliders, handed to the free pivots they hang from. */
  private elementPush() {
    let any = false;
    for (const m of this.moving.values()) if (m.passive) any = true;
    if (!any) return;
    const byRb = new Map<number, number>();
    for (const [id, m] of this.moving) if (m.rb && this.passiveAbove(id).length) byRb.set(m.rb.handle, id);
    if (!byRb.size) return;
    for (const e of this.elements) {
      const col = e.body.collider(0);
      if (!col) continue;
      this.world.contactPairsWith(col, (other) => {
        const id = other.parent() ? byRb.get(other.parent()!.handle) : undefined;
        if (id === undefined) return;
        this.world.contactPair(col, other, (man, flipped) => {
          let imp = 0;
          for (let i = 0; i < man.numContacts(); i++) imp += man.contactImpulse(i);
          if (!(imp > 0) || !man.numSolverContacts()) return;
          // a 25–45 g ball can hand over about its own momentum, not the impulse the solver used to un-squeeze it
          imp = Math.min(imp, e.m * 3);
          const nn = man.normal();
          const J = new Vector3(nn.x, nn.y, nn.z).multiplyScalar(flipped ? -imp : imp); // ball -> robot
          const p = man.solverContactPoint(0);
          this.pushPivots(id, new Vector3(p.x, p.y, p.z), J);
        });
      });
    }
  }

  // ------------------------------------------------------------------ surgical tubing
  private addTubes(body: number, owner: number, inst: { position: [number, number, number]; quaternion: [number, number, number, number] }, t: TubingSpec) {
    const d = holderDims(t);
    const M = instanceMatrix(inst);
    const q = q4(inst.quaternion);
    // flexural stiffness from Shore A (Gent): E ≈ 0.0981(56 + 7.66A) / (0.137505(254 − 2.54A)) MPa
    const E = ((0.0981 * (56 + 7.66 * t.duro)) / (0.137505 * (254 - 2.54 * t.duro))) * 1e6;
    const Iarea = (Math.PI / 64) * ((t.od * MM) ** 4 - (t.id * MM) ** 4);
    const L = d.out * MM;
    const lam = (t.duro >= 45 ? 1150 : 930) * (Math.PI / 4) * ((t.od * MM) ** 2 - (t.id * MM) ** 2);
    for (let k = 0; k < t.count; k++) {
      const a = (2 * Math.PI * k) / t.count;
      const rad = new Vector3(0, Math.cos(a), Math.sin(a));
      this.tubes.push({
        body,
        owner,
        base: rad.clone().multiplyScalar(d.r).applyMatrix4(M).multiplyScalar(MM),
        dir: rad.clone().applyQuaternion(q).normalize(),
        axle: new Vector3(1, 0, 0).applyQuaternion(q).normalize(),
        L,
        rad: (t.od / 2) * MM,
        phi: 0,
        side: 1,
        vel: 0,
        c: 1,
        // clamped–free beam: ω₁ = 1.875² √(EI / (λ L⁴)); silicone rings a little longer than latex
        w0: 1.875 ** 2 * Math.sqrt((E * Iarea) / (lam * L ** 4)),
        zeta: t.duro >= 45 ? 0.1 : 0.16,
        k: (E * Iarea) / (L * L),
        lam,
        silicone: t.duro >= 45,
      });
    }
  }
  private tubeFrame(t: SimTube, cm = this.chassisMatrix()) {
    const M = t.owner === this.chassisId ? cm : this.moving.get(t.owner)?.world ?? cm;
    const base = t.base.clone().applyMatrix4(M);
    const dir = t.dir.clone().transformDirection(M);
    const axle = t.axle.clone().transformDirection(M);
    // bend direction: in the plane across the axle, `side` = which way round
    const b = axle.clone().cross(dir).multiplyScalar(t.side).normalize();
    return { base, dir, axle, b, M };
  }
  /**
   * Points along a tube, world. A tube held at its root and pushed at a fraction `c` of its length bends like a
   * cantilever with a point load: most of the bend is at the root, it eases off toward the push point, and the
   * rest is straight (θ(s) = φ(2u − u²), u = s / cL). Nothing like a perfect arc.
   */
  tubePoints(t: SimTube, phi = t.phi, n = 8, cm?: Matrix4, c = t.c) {
    const { base, dir, b } = this.tubeFrame(t, cm);
    const out: Vector3[] = [base.clone()];
    const cl = Math.max(0.05, Math.min(1, c)) * t.L;
    const theta = (sLen: number) => (sLen >= cl ? phi : phi * ((2 * sLen) / cl - (sLen * sLen) / (cl * cl)));
    const SUB = 3;
    const h = t.L / (n * SUB);
    let x = 0, y = 0;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < SUB; j++) {
        const th = theta((i * SUB + j + 0.5) * h); // midpoint rule
        x += Math.cos(th) * h;
        y += Math.sin(th) * h;
      }
      out.push(base.clone().addScaledVector(dir, x).addScaledVector(b, y));
    }
    return out;
  }
  /**
   * Each tube bends just enough to clear what it touches and pushes back on that with its stiffness. Let go, it
   * springs back like a real cantilever (its own natural frequency, stiffened by spinning) and wobbles out.
   */
  private bendTubes(dt: number) {
    if (!this.tubes.length) return;
    const R = this.R;
    const groups = grp(ELEM, GROUND | ROBOT | ELEM);
    const cm = this.chassisMatrix();
    const N = 4;
    const hitAt = (t: SimTube, phi: number, rb: RAPIER_NS.RigidBody | undefined, c = t.c) => {
      const pts = this.tubePoints(t, phi, N, cm, c);
      for (let i = 0; i < N; i++) {
        const d = pts[i + 1].clone().sub(pts[i]);
        const len = d.length();
        if (len < 1e-6) continue;
        d.multiplyScalar(1 / len);
        const h = this.world.castRay(new R.Ray(pts[i], d), len + (i === N - 1 ? t.rad : 0), true, undefined, groups, undefined, rb);
        if (h) return { h, P: pts[i].clone().addScaledVector(d, h.timeOfImpact), s: (t.L * i) / N + h.timeOfImpact };
      }
      return null;
    };
    const MAX = 2.6;
    for (const t of this.tubes) {
      const mv = this.moving.get(t.body) ?? this.moving.get(t.owner);
      const rb = (t.owner === this.chassisId ? this.chassis : this.moving.get(t.owner)?.rb) ?? undefined;
      const spin = mv && !mv.passive ? mv.speed : 0;
      // spinning: the tube trails (bends against the spin); still: it keeps the side it last bent to
      if (Math.abs(spin) > 2 && mv && Math.abs(t.phi) < 0.05) {
        const { dir, axle } = this.tubeFrame(t, cm);
        const J = mv.axis.clone().transformDirection(mv.world);
        const trail = J.cross(dir).multiplyScalar(-Math.sign(spin));
        t.side = Math.sign(axle.clone().cross(dir).dot(trail)) || 1;
      }
      // where the straight tube first meets something: it's pushed there, so it bends up to that point only
      const first = hitAt(t, 0, rb, 1);
      if (first) {
        const cNew = Math.max(0.45, Math.min(1, (first.s + t.rad * 2) / t.L));
        t.c = Math.abs(t.phi) > 0.05 ? t.c + (cNew - t.c) * Math.min(1, 20 * dt) : cNew; // slides, no popping
      } else t.c += (1 - t.c) * Math.min(1, 6 * dt); // free: the whole length takes part again
      // free motion: a damped spring back to straight, stiffened by spin (centrifugal tension)
      const wn = Math.min(1.5 / dt, Math.sqrt(t.w0 * t.w0 + 1.2 * spin * spin) / t.c);
      t.vel -= (wn * wn * t.phi + 2 * t.zeta * wn * t.vel) * dt;
      let next = Math.max(-MAX, Math.min(MAX, t.phi + t.vel * dt));
      let hit: ReturnType<typeof hitAt> = null;
      if (hitAt(t, next, rb)) {
        // it can't be inside anything: the nearest bend that clears it (bending further back first, the way the
        // obstacle pushes a trailing tube); it rests against what it touches
        const bisect = (inside: number, clear: number) => {
          for (let it = 0; it < 6; it++) {
            const mid = (inside + clear) / 2;
            if (hitAt(t, mid, rb)) inside = mid;
            else clear = mid;
          }
          return { inside, clear };
        };
        let found: { inside: number; clear: number } | null = null;
        for (const dirn of [1, -1]) {
          let prev = next;
          for (let p = next + dirn * 0.3; Math.abs(p) <= MAX + 1e-9; p += dirn * 0.3) {
            if (!hitAt(t, p, rb)) {
              found = bisect(prev, p);
              break;
            }
            prev = p;
          }
          if (found) break;
        }
        if (found) {
          hit = hitAt(t, found.inside, rb);
          next = found.clear;
        } else next = t.phi;
        t.vel = 0;
      }
      t.phi = next;
      if (!hit || Math.abs(t.phi) < 0.02) continue;
      // push back at the contact: a cantilever loaded at cL needs F = 2EIφ / (cL)²
      const { b, base } = this.tubeFrame(t, cm);
      const P = hit.P;
      const bend = Math.abs(t.phi);
      const rMid = mv ? base.clone().add(P).multiplyScalar(0.5).sub(mv.pivot.clone().applyMatrix4(mv.world)).length() : 0;
      const cc = Math.max(0.5, t.c);
      const F = ((2 * t.k) / (cc * cc)) * Math.min(bend, 1.2) + t.lam * t.L * spin * spin * rMid * Math.min(bend, 1.6);
      const J = b.clone().multiplyScalar(-F * dt * Math.sign(t.phi)); // what the tube does to the obstacle
      const el = this.elementOf.get(hit.h.collider.handle);
      if (el) {
        el.body.applyImpulseAtPoint({ x: J.x, y: J.y, z: J.z }, { x: P.x, y: P.y, z: P.z }, true);
        this.elDriven.add(el.id);
      }
      // the obstacle pushes the tube (and whatever free pivot carries it) the other way
      if (hit.h.collider.parent() !== rb) this.pushPivots(t.body, P, J.clone().negate());
    }
  }

  /**
   * For each intake: which spin direction pulls elements in. Elements arrive from outside the robot and from below
   * (on the floor), so look at the roller surface on that side and make it move toward the robot's centre.
   */
  /**
   * Is there a ramp / plate under these rollers, a ball's width below their reach? Then balls are carried up between
   * the two (the rollers' bottoms move away from the intake); with nothing under them they can only go up the front.
   */
  private rampUnder(rs: SimRoller[]) {
    if (!rs.length) return false;
    this.world.updateSceneQueries();
    const cm = this.chassisMatrix();
    const down = new Vector3(0, -1, 0).transformDirection(cm);
    const spin = new Set(rs.map((r) => r.body));
    const ball = ELEMENTS.pollen.r * 2;
    for (const r of rs) {
      const o = r.c.clone().applyMatrix4(cm);
      const h = this.world.castRay(new this.R.Ray(o, down), r.R + ball + 0.03, true, undefined, grp(ELEM, ROBOT), undefined, undefined, (c) => {
        const par = c.parent();
        if (!par) return false;
        // not the rollers themselves (their own hub / shaft)
        for (const [id, m] of this.moving) if (m.rb && m.rb.handle === par.handle && spin.has(id)) return false;
        return true;
      });
      if (h && h.timeOfImpact > r.R * 0.6) return true;
    }
    return false;
  }

  private computeInSigns() {
    // the flow: elements come in at the lowest rollers (the intake) and move on from there. Every roller pulls them the
    // same way — away from the intake's side of the robot — so a transfer sitting near the robot's centre still
    // carries on what the intake started (judging it by the centre alone could turn it against the intake)
    const actOf = (r: SimRoller) => this.rig.bodies[r.body].drive?.actuator;
    const spinRollers = this.rollers.filter((r) => {
      const id = actOf(r);
      return id !== undefined && this.rig.actuators[id].role === 'spinner';
    });
    let flowOut: Vector3 | null = null;
    if (spinRollers.length) {
      // every roller about as low as the lowest (both corner wheels of a funnel, not just whichever is a hair lower)
      const lowY = Math.min(...spinRollers.map((r) => r.c.y));
      const intake = spinRollers.filter((r) => r.c.y < lowY + 0.03);
      const c = intake.reduce((s, r) => s.add(r.c), new Vector3()).multiplyScalar(1 / intake.length);
      const o = c.sub(this.com).setY(0);
      if (o.length() > 0.03) flowOut = o.normalize();
    }
    const lowY = spinRollers.length ? Math.min(...spinRollers.map((r) => r.c.y)) : 0;
    const intakeActs = new Set(spinRollers.filter((r) => r.c.y < lowY + 0.03).map(actOf));
    for (const a of this.rig.actuators) {
      if (a.role !== 'spinner') continue;
      // a transfer whose rollers climb away from the intake (a staircase of tubing hubs) is an elevator: balls go up its
      // intake-facing side and over the top, so that side moves up. (Rollers level with the path pull balls under.)
      const mine = this.rollers.filter((r) => actOf(r) === a.id && this.moving.has(r.body));
      if (flowOut && !intakeActs.has(a.id) && mine.length >= 2) {
        const along = mine.map((r) => r.c.clone().sub(this.com).dot(flowOut!)); // + toward the intake
        const lo = mine.reduce((i, _r, k) => (along[k] > along[i] ? k : i), 0); // nearest the intake
        const hi = mine.reduce((i, _r, k) => (along[k] < along[i] ? k : i), 0); // furthest back
        const dx = along[lo] - along[hi], dy = mine[hi].c.y - mine[lo].c.y;
        if (dx > 0.04 && dy > 0.5 * dx && !this.rampUnder(mine.filter((_r, k) => k !== lo))) {
          let up = 0;
          for (const r of mine) {
            const m = this.moving.get(r.body)!;
            const ratio = this.rig.bodies[r.body].drive!.ratio;
            const ax = m.axis.clone();
            const u = flowOut.clone().addScaledVector(ax, -flowOut.dot(ax));
            if (u.lengthSq() < 1e-6) continue;
            up += ax.clone().multiplyScalar(ratio).cross(u.normalize()).y; // intake-facing side's motion for +1 power
          }
          if (up !== 0) {
            this.inSign[a.id] = up > 0 ? 1 : -1;
            continue;
          }
        }
      }
      let score = 0;
      for (const r of this.rollers) {
        const m = this.moving.get(r.body);
        if (!m || this.rig.bodies[r.body].drive?.actuator !== a.id) continue;
        const ratio = this.rig.bodies[r.body].drive!.ratio;
        const o = flowOut ? flowOut.clone() : r.c.clone().sub(this.com).setY(0);
        if (o.lengthSq() < 1e-8) continue;
        o.normalize();
        const ax = m.axis.clone(); // joint axis (≈ roller axle) at rest
        // the side of the roller the element meets: the outside-bottom for a roller across the path, the side facing
        // the middle for a wheel spinning flat at a corner (a funnel wheel sweeps balls inward and back)
        const lat = this.com.clone().sub(r.c).setY(0);
        lat.addScaledVector(o, -lat.dot(o));
        let u = o.clone().add(new Vector3(0, -1, 0));
        if (lat.length() > 0.02) u.add(lat.normalize());
        u.addScaledVector(ax, -u.dot(ax));
        if (u.lengthSq() < 1e-6) {
          u = new Vector3(0, -1, 0).addScaledVector(ax, -ax.y);
          if (u.lengthSq() < 1e-6) continue;
        }
        u.normalize();
        const v = ax.clone().multiplyScalar(ratio).cross(u); // surface velocity there for +1 power (per unit ω)
        score += -v.dot(o);
      }
      this.inSign[a.id] = score < 0 ? -1 : 1;
    }
  }

  /**
   * Which way is "forward": along the drive wheels' rolling direction (perpendicular to their axles), pointing
   * toward the intake rollers if the robot has any, else toward +Z / +X (the CAD view's front / right).
   */
  autoFront() {
    let ax = 0, az = 0;
    for (const w of this.wheels) {
      const f = w.a.clone().cross(new Vector3(0, -1, 0));
      ax += Math.abs(f.x);
      az += Math.abs(f.z);
    }
    const alongX = ax > az * 1.2;
    let sign = 1;
    if (this.rollers.length) {
      const c = this.rollers.reduce((s, r) => s.add(r.c), new Vector3()).multiplyScalar(1 / this.rollers.length).sub(this.com);
      const d = alongX ? c.x : c.z;
      if (Math.abs(d) > 0.01) sign = Math.sign(d);
    }
    return alongX ? (sign > 0 ? Math.PI / 2 : -Math.PI / 2) : sign > 0 ? 0 : Math.PI;
  }

  // ------------------------------------------------------------------ field
  private buildField() {
    const R = this.R;
    const floor = this.world.createRigidBody(R.RigidBodyDesc.fixed());
    const HALF = this.half;
    this.world.createCollider(R.ColliderDesc.cuboid(HALF + 0.5, 0.05, HALF + 0.5).setTranslation(0, -0.05, 0).setFriction(0.7).setFrictionCombineRule(R.CoefficientCombineRule.Min).setCollisionGroups(grp(GROUND, ROBOT | ELEM)), floor);
    const h = 0.31, t = 0.025;
    for (const [x, z, hx, hz] of [
      [0, HALF + t, HALF + t * 2, t],
      [0, -HALF - t, HALF + t * 2, t],
      [HALF + t, 0, t, HALF],
      [-HALF - t, 0, t, HALF],
    ])
      this.world.createCollider(R.ColliderDesc.cuboid(hx, h / 2, hz).setTranslation(x, h / 2, z).setFriction(0.4).setRestitution(0.3).setCollisionGroups(grp(GROUND, ROBOT | ELEM)), floor);
    // (game field: tall invisible walls bring balls that fly out back in, as on a real field)
    if (this.field === 'game') {
      for (const [x, z, hx, hz] of [[0, HALF + t, HALF + t * 2, t], [0, -HALF - t, HALF + t * 2, t], [HALF + t, 0, t, HALF], [-HALF - t, 0, t, HALF]])
        this.world.createCollider(R.ColliderDesc.cuboid(hx, 1.5, hz).setTranslation(x, 1.5 + h, z).setCollisionGroups(grp(GROUND, ELEM)), floor);
      // HIVE frame + FLOWERS hit robots and balls; the HIVES only balls (they're far above any robot)
      this.game = new GameField(R, this.world, { stat: grp(GROUND, ROBOT | ELEM), hive: grp(GROUND, ELEM) });
    }
  }

  // ------------------------------------------------------------------ elements
  addElement(kind: ElementKind, at?: Vector3) {
    const spec = kind === 'pollen' ? ELEMENTS.pollen : ELEMENTS.nectar;
    let p = at;
    if (!p) {
      // somewhere on the tiles, but never inside / under the robot
      const c = this.com.clone().applyMatrix4(this.chassisMatrix());
      for (let k = 0; k < 40; k++) {
        p = new Vector3((Math.random() - 0.5) * (2 * this.half - 0.3), spec.r + 0.02, (Math.random() - 0.5) * (2 * this.half - 0.3));
        if (Math.hypot(p.x - c.x, p.z - c.z) > this.reach + spec.r + 0.05) break;
      }
    }
    p = p!;
    // soft CCD: a fast arm / roller sweeping into a ball still meets it (no tunnelling through thin plates);
    // dominance −1: a 25–45 g ball can never shove the robot (a wedged ball used to fling the chassis)
    const body = this.world.createRigidBody(
      this.R.RigidBodyDesc.dynamic().setTranslation(p.x, p.y, p.z).setCcdEnabled(true).setSoftCcdPrediction(0.03).setDominanceGroup(-1).setLinearDamping(0.05).setAngularDamping(0.35),
    );
    // squishy foam balls: the collider is a little smaller than the ball you see
    const col = this.world.createCollider(
      this.R.ColliderDesc.ball(spec.r * 0.95).setMass(spec.m).setFriction(1.2).setRestitution(0.35).setCollisionGroups(grp(ELEM, GROUND | ROBOT | ELEM)),
      body,
    );
    const el: SimElement = { id: this.nextEl++, kind, r: spec.r, m: spec.m, body };
    this.elements.push(el);
    this.elementOf.set(col.handle, el);
    return el;
  }
  removeElements() {
    for (const e of this.elements) this.world.removeRigidBody(e.body);
    this.elements = [];
    this.elementOf.clear();
  }

  // ------------------------------------------------------------------ robot pose
  chassisMatrix(out = new Matrix4()) {
    const t = this.chassis.translation(), r = this.chassis.rotation();
    return out.compose(new Vector3(t.x, t.y, t.z), tmpQ.set(r.x, r.y, r.z, r.w), new Vector3(1, 1, 1));
  }
  /** Spawn with the robot's middle at `at` (field, m) and its front facing `dir` (horizontal). */
  placeAt(at: Vector3, dir: Vector3) {
    const fwd = this.frontAxes().fwd;
    const yaw = Math.atan2(dir.x, dir.z) - Math.atan2(fwd.x, fwd.z);
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw);
    const c = this.spawnCentre.clone().applyQuaternion(q);
    this.spawn = { p: new Vector3(at.x - c.x, this.spawn.p.y, at.z - c.z), q };
    this.resetRobot();
  }
  resetRobot() {
    const q = this.spawn.q.clone();
    this.chassis.setTranslation(this.spawn.p, true);
    this.chassis.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    this.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
    for (const m of this.moving.values()) {
      m.angle = 0;
      m.omega = 0;
    }
    for (const t of this.tubes) {
      t.phi = 0;
      t.vel = 0;
      t.c = 1;
    }
    this.updateKinematics(0);
    this.syncWorld();
  }

  /** "front-left" etc. for a drive motor, from where its wheels sit relative to the current front. */
  driveLabel(actId: number) {
    const ws = this.wheels.filter((w) => w.driven && this.rig.bodies[w.body].drive?.actuator === actId);
    if (!ws.length) return this.rig.actuators[actId].label;
    const c = ws.reduce((s, w) => s.add(w.c), new Vector3()).multiplyScalar(1 / ws.length).sub(this.com);
    const { fwd, right } = this.frontAxes();
    const f = c.dot(fwd), r = c.dot(right);
    return [f > 0.005 ? 'front' : f < -0.005 ? 'back' : '', r > 0.005 ? 'right' : r < -0.005 ? 'left' : ''].filter(Boolean).join('-') || 'middle';
  }

  /** Robot "forward" and "right" in chassis-local coordinates (horizontal). */
  frontAxes() {
    const fwd = new Vector3(Math.sin(this.frontYaw), 0, Math.cos(this.frontYaw));
    const right = fwd.clone().cross(new Vector3(0, 1, 0)).normalize(); // facing +Z, right is −X
    return { fwd, right };
  }

  private computeLimits() {
    let v = Infinity;
    let rr = 0;
    for (const w of this.wheels) {
      if (!w.driven) continue;
      const b = this.rig.bodies[w.body];
      const a = this.rig.actuators[b.drive!.actuator];
      v = Math.min(v, a.freeRadS * Math.abs(b.drive!.ratio) * w.r);
      rr += Math.hypot(w.c.x - this.com.x, w.c.z - this.com.z);
    }
    const n = this.wheels.filter((w) => w.driven).length;
    this.vmax = Number.isFinite(v) ? v : 0;
    this.wmax = n ? this.vmax / Math.max(0.05, rr / n) : 0;
  }

  /**
   * Motor powers for a requested robot motion: each drive wheel's required surface speed from the chassis
   * twist (s = −(V·e)/(f·e) along its constrained direction), averaged per motor, scaled into [-1, 1].
   */
  driveIK(fwd: number, strafe: number, turn: number) {
    const out: Record<number, number> = {};
    if (!this.vmax) return out;
    const { fwd: F, right } = this.frontAxes();
    const v = F.clone().multiplyScalar(fwd * this.vmax).add(right.clone().multiplyScalar(strafe * this.vmax));
    const wy = -turn * this.wmax; // clockwise seen from above = −Y
    const sum: Record<number, number> = {}, cnt: Record<number, number> = {};
    for (const w of this.wheels) {
      if (!w.driven || !w.e.length) continue;
      const b = this.rig.bodies[w.body];
      const act = this.rig.actuators[b.drive!.actuator];
      const rel = w.c.clone().sub(this.com);
      const V = v.clone().add(new Vector3(0, wy, 0).cross(rel));
      V.y = 0;
      const sm = w.steer !== undefined ? this.moving.get(w.steer) : undefined;
      if (sm) {
        // swerve: point the wheel along V (or the opposite way, rolling backward — whichever is nearer), roll at |V|
        const n = sm.axis.clone().normalize();
        const f0 = w.a.clone().cross(new Vector3(0, -1, 0)).normalize();
        const steerAct = this.rig.bodies[w.steer!].drive?.actuator;
        if (V.length() > 1e-3 && steerAct !== undefined) {
          const th = Math.atan2(f0.clone().cross(V).dot(n), f0.dot(V));
          const near = (x: number) => Math.abs(Math.atan2(Math.sin(x - sm.angle), Math.cos(x - sm.angle)));
          const want = near(th) <= near(th + Math.PI) ? th : th + Math.PI;
          this.steerWant.set(steerAct, Math.atan2(Math.sin(want), Math.cos(want)));
        }
        const fNow = f0.clone().applyAxisAngle(n, sm.angle);
        // (rolls only as fast as it points the right way: no fighting the other modules while they turn)
        const s = -V.dot(fNow);
        const u = s / (act.freeRadS * b.drive!.ratio * w.r * w.sgn);
        sum[act.id] = (sum[act.id] ?? 0) + u;
        cnt[act.id] = (cnt[act.id] ?? 0) + 1;
        continue;
      }
      const f = w.a.clone().cross(new Vector3(0, -1, 0)).normalize();
      const e = w.e[0];
      const fe = f.dot(e);
      if (Math.abs(fe) < 0.2) continue;
      // contact velocity along e must vanish: (V + s f)·e = 0
      const s = -V.dot(e) / fe;
      const u = s / (act.freeRadS * b.drive!.ratio * w.r * w.sgn);
      sum[act.id] = (sum[act.id] ?? 0) + u;
      cnt[act.id] = (cnt[act.id] ?? 0) + 1;
    }
    let max = 1;
    for (const k in sum) {
      out[k] = sum[k] / cnt[k];
      max = Math.max(max, Math.abs(out[k]));
    }
    for (const k in out) out[k] /= max;
    return out;
  }

  // ------------------------------------------------------------------ kinematics of mechanisms
  /** Chassis pose integrated one step ahead with its current velocity. */
  private predictedChassis(dt: number) {
    const t = this.chassis.translation(), r = this.chassis.rotation();
    const lv = this.chassis.linvel(), av = this.chassis.angvel();
    const q = new Quaternion(r.x, r.y, r.z, r.w);
    const w = new Vector3(av.x, av.y, av.z);
    const ang = w.length() * dt;
    if (ang > 1e-9) q.premultiply(new Quaternion().setFromAxisAngle(w.normalize(), ang));
    return new Matrix4().compose(new Vector3(t.x + lv.x * dt, t.y + lv.y * dt, t.z + lv.z * dt), q, new Vector3(1, 1, 1));
  }
  /** After a physics step: every mechanism's world pose from where the chassis actually is now. */
  private syncWorld() {
    const cm = this.chassisMatrix();
    for (const id of this.order) {
      const m = this.moving.get(id)!;
      const parent = m.rig.parent === null || m.rig.parent === this.chassisId ? cm : this.parentWorld(m.rig.parent, cm);
      m.world.copy(parent).multiply(this.jointLocal(m));
    }
  }
  private jointLocal(m: MovingBody) {
    return new Matrix4()
      .makeTranslation(m.pivot.x, m.pivot.y, m.pivot.z)
      .multiply(new Matrix4().makeRotationAxis(m.axis, m.angle))
      .multiply(new Matrix4().makeTranslation(-m.pivot.x, -m.pivot.y, -m.pivot.z));
  }
  private updateKinematics(dt: number, chassisAt?: Matrix4) {
    const cm = chassisAt ?? this.chassisMatrix();
    for (const id of this.order) {
      const m = this.moving.get(id)!;
      m.angle += m.speed * dt;
      const parent = m.rig.parent === null || m.rig.parent === this.chassisId ? cm : this.parentWorld(m.rig.parent, cm);
      const local = new Matrix4()
        .makeTranslation(m.pivot.x, m.pivot.y, m.pivot.z)
        .multiply(new Matrix4().makeRotationAxis(m.axis, m.angle))
        .multiply(new Matrix4().makeTranslation(-m.pivot.x, -m.pivot.y, -m.pivot.z));
      m.world.copy(parent).multiply(local);
      if (m.rb) {
        const p = new Vector3(), q = new Quaternion(), s = new Vector3();
        m.world.decompose(p, q, s);
        m.rb.setNextKinematicTranslation({ x: p.x, y: p.y, z: p.z });
        m.rb.setNextKinematicRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
      }
    }
  }
  private parentWorld(id: number, cm: Matrix4): Matrix4 {
    // nearest moving ancestor's world transform
    let cur: number | null = id;
    while (cur !== null && cur !== this.chassisId) {
      const m = this.moving.get(cur);
      if (m) return m.world;
      cur = this.rig.bodies[cur].parent;
    }
    return cm;
  }
  bodyWorld(id: number, cm = this.chassisMatrix()) {
    return this.parentWorld(id, cm);
  }

  /** the turntable a turret actuator turns (the biggest vertical-axis body it drives) */
  turretBody(act: number) {
    let best: MovingBody | null = null;
    for (const m of this.moving.values())
      if (!m.passive && m.rig.drive?.actuator === act && (!best || Math.abs(m.axis.y) > Math.abs(best.axis.y) + 0.1 || (Math.abs(m.axis.y) > Math.abs(best.axis.y) - 0.1 && m.rig.parts.length > best.rig.parts.length))) best = m;
    return best;
  }
  /** the module body a swerve steering actuator turns */
  steerBody(act: number) {
    for (const m of this.moving.values()) if (!m.passive && m.rig.drive?.actuator === act && Math.abs(m.axis.y) > 0.9) return m;
    return null;
  }
  /** Power [-1, 1] that turns body `m` (driven by `act`) to `want` rad (eases in, no overshoot). */
  private powerToward(act: number, m: MovingBody, want: number, wrap: boolean) {
    const a = this.rig.actuators[act];
    const ratio = m.rig.drive!.ratio || 1;
    let err = want - m.angle;
    if (wrap) err = Math.atan2(Math.sin(err), Math.cos(err));
    const wmax = Math.abs(a.freeRadS * ratio) || 1;
    // full speed until ~0.1 s out, then in proportion
    const w = Math.max(-wmax, Math.min(wmax, err / 0.1));
    return Math.abs(err) < 0.002 ? 0 : w / (a.freeRadS * ratio || 1);
  }
  /** swerve steering targets (rad, module body angle), set by driveIK */
  private steerWant = new Map<number, number>();
  /** world position / axle of a wheel now (a swerve wheel turns with its module) */
  private wheelNow(wh: SimWheel, q: Quaternion, T: Vector3) {
    if (wh.steer !== undefined) {
      const m = this.moving.get(wh.steer);
      if (m) return { c: wh.c.clone().applyMatrix4(m.world), a: wh.a.clone().transformDirection(m.world) };
    }
    return { c: wh.c.clone().applyQuaternion(q).add(T), a: wh.a.clone().applyQuaternion(q) };
  }

  // ------------------------------------------------------------------ step
  step(cmd: Commands, dt: number) {
    // 1. actuator commands -> joint speeds
    const drive = this.driveIK(cmd.fwd, cmd.strafe, cmd.turn);
    const power: Record<number, number> = { ...drive };
    for (const a of this.rig.actuators) {
      if (a.role === 'drive') continue;
      power[a.id] = cmd.act[a.id] ?? 0;
    }
    // turret: turned to the angle asked for (deg, its turntable, 0 = as built; the short way round: it turns 360°)
    for (const a of this.rig.actuators) {
      if (a.role !== 'turret' || cmd.target?.[a.id] === undefined) continue;
      const m = this.turretBody(a.id);
      if (!m) continue;
      power[a.id] = this.powerToward(a.id, m, (cmd.target[a.id] * Math.PI) / 180, true);
    }
    // swerve: each module turned to where its wheel must roll
    for (const [act, want] of this.steerWant) {
      const m = this.steerBody(act);
      if (m) power[act] = this.powerToward(act, m, want, true);
    }
    this.motorPower = power;
    // chassis acceleration (free pivots feel it: an intake swings when the robot brakes)
    const lv0 = this.chassis.linvel();
    const v0 = new Vector3(lv0.x, lv0.y, lv0.z);
    if (dt > 0) this.accel.lerp(v0.clone().sub(this.prevV).multiplyScalar(1 / dt), 0.3);
    this.prevV.copy(v0);
    for (const m of this.moving.values()) {
      if (m.passive) continue;
      const d = m.rig.drive!;
      const a = this.rig.actuators[d.actuator];
      let w = (power[a.id] ?? 0) * a.freeRadS * d.ratio;
      const tgt = cmd.target?.[a.id];
      if (a.kind === 'servo' && !a.continuous && tgt !== undefined && dt > 0 && a.role !== 'turret') {
        // position servo: turn toward the set angle at the servo's speed (and stop on it)
        const lim = a.rangeDeg ? ((a.rangeDeg / 2) * Math.PI) / 180 : Infinity;
        const want = Math.max(-lim, Math.min(lim, (tgt * Math.PI) / 180));
        const err = want - m.angle / (d.ratio || 1);
        w = Math.max(-a.freeRadS, Math.min(a.freeRadS, err / dt)) * d.ratio;
      } else if (a.kind === 'servo' && a.rangeDeg) {
        // servo: position limits (±range/2 at the spline)
        const lim = ((a.rangeDeg / 2) * Math.PI) / 180;
        const at = m.angle / (d.ratio || 1);
        if ((at >= lim && w / (d.ratio || 1) > 0) || (at <= -lim && w / (d.ratio || 1) < 0)) w = 0;
      }
      m.speed = w;
    }
    // hard stops: an arm that would run into the frame / a stopper / the floor stays where it is
    this.stopped = {};
    for (const a of this.rig.actuators) {
      if (a.role !== 'arm' && a.role !== 'turret') continue;
      const bodies = [...this.moving.values()].filter((m) => m.rig.drive?.actuator === a.id && m.speed !== 0);
      if (!bodies.length) continue;
      // the arm moves up to where it meets the stop (not a whole step short of it)
      let f = 1;
      for (const m of bodies) {
        const to = m.angle + m.speed * dt;
        const got = this.sweep(m.rig.id, to, m.angle);
        if (got !== to) f = Math.min(f, (got - m.angle) / (to - m.angle));
      }
      if (f < 1) {
        for (const m of bodies) m.speed *= Math.max(0, f);
        this.stopped[a.id] = true;
      }
    }
    // free pivots: gravity (+ what pushes on them) swings them until they rest on a stopper / the floor
    for (const id of this.order) {
      const m = this.moving.get(id)!;
      if (!m.passive) continue;
      // drawn sunk into the floor (the robot now stands on its wheels): lift it out first
      // a ball rolled in under it: the intake rides up over it (balls give ~4 mm before they push)
      const fp = this.floorPen(id, m.angle);
      const ball = fp > 0.0015 ? 0 : this.ballPen(id, m.angle);
      const pen = fp > 0.0015 ? fp : ball > 0.003 ? ball : 0;
      if (pen > 0) {
        const penAt = (a: number) => (fp > 0.0015 ? this.floorPen(id, a) : this.ballPen(id, a));
        const dir = penAt(m.angle + 0.01) < pen ? 1 : -1;
        // it rides up as far as the ball pushes it, this step (a light frame on a foam ball doesn't lag behind: a ball
        // shoved in under it fast would otherwise be crushed against the rigid roller core)
        const a0 = m.angle;
        for (let k = 0; k < 10; k++) {
          const to = m.angle + dir * 0.01;
          // riding up over a ball (or out of the floor) still can't swing it through its stoppers / the frame, nor
          // tip it over the top (a ball lifts an intake, it doesn't flip it onto its back)
          if (this.armShapes.has(id) && this.blockedAt(id, to) && !this.blockedAt(id, m.angle)) break;
          if (fp <= 0.0015 && Math.abs(to) > 1.05 && Math.abs(to) > Math.abs(m.angle)) break;
          m.angle = to;
          if (penAt(m.angle) <= (fp > 0.0015 ? 0.0015 : 0.003)) break;
        }
        m.omega = 0;
        m.speed = (m.angle - a0) / dt;
        continue;
      }
      const { tau, I } = this.swingTorque(m);
      // what pushes on it (balls, rollers, tubing) changes its swing gradually: no sudden flicks
      const kick = Math.max(-2, Math.min(2, (this.extImpulse.get(id) ?? 0) / I));
      m.omega += (tau / I) * dt + kick;
      m.omega *= Math.exp(-3 * dt); // bearing friction + air
      m.omega = Math.max(-25, Math.min(25, m.omega));
      m.speed = m.omega;
      if (Math.abs(m.omega) > 1e-6) {
        const to = m.angle + m.omega * dt;
        const got = this.sweep(id, to, m.angle);
        if (got !== to) {
          // lands on its stopper / the floor: it comes to rest there (a little bounce, not a dead stop mid-air)
          m.speed = (got - m.angle) / dt;
          m.omega = -m.omega * 0.15;
          if (Math.abs(m.omega) < 0.3) m.omega = 0;
        }
      }
    }
    this.extImpulse.clear();

    // 2. traction
    this.traction(power, dt);

    // 3. soft intake rollers grab elements
    this.rollerForces(dt);

    // 4. mechanisms + physics: kinematic targets use where the chassis will be after this step (else the
    // mechanisms trail the chassis by a step and visibly slide back and forth as it speeds up / slows down)
    this.updateKinematics(dt, this.predictedChassis(dt));
    const lvPre = this.chassis.linvel(), avPre = this.chassis.angvel();
    const elPre = this.elements.map((e) => e.body.linvel());
    const elPos = this.elements.map((e) => e.body.translation());
    this.game?.beforeStep();
    this.world.step();
    this.game?.afterStep();
    this.unkick(elPre, dt, elPos);
    this.t += dt;
    this.calmChassis(lvPre, avPre);
    this.unsandwich();
    this.pinch();
    this.calmElements(dt);
    this.syncWorld();
    // 5. tubing bends round what it meets (60 Hz is plenty)
    // tubing bends round what it meets (every step: a spinning tube moves too far in two)
    if (this.tubes.length) this.bendTubes(dt);
    // 6. game elements push back on free pivots (a floating intake rides up over a ball)
    this.elementPush();

    // safety net: anything that escapes the field comes back
    for (const e of this.elements) {
      // full CCD only while a ball is fast (a shot, a fling): a pile of slow balls doesn't pay for it every step
      // (slow ones still have soft CCD: contacts found 3 cm ahead)
      const v = e.body.linvel();
      const fast = v.x * v.x + v.y * v.y + v.z * v.z > 2.25;
      if (fast !== e.body.isCcdEnabled()) e.body.enableCcd(fast);
      const p = e.body.translation();
      if (p.y < -0.5 || Math.abs(p.x) > this.half + 0.4 || Math.abs(p.z) > this.half + 0.4) {
        e.body.setTranslation({ x: (Math.random() - 0.5) * this.half, y: 0.3, z: (Math.random() - 0.5) * this.half }, true);
        e.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      }
    }
    const cp = this.chassis.translation();
    if (cp.y < -1 || Math.abs(cp.x) > this.half + 1 || Math.abs(cp.z) > this.half + 1) this.resetRobot();
  }

  /**
   * No sudden flings: a contact can stop or slow the robot (a wall), but no motor or bump gains it more than ~3 g of
   * speed or ~180 rad/s² of spin in one step. Anything beyond that is the solver pushing out a deep overlap.
   */
  private calmChassis(lv0: { x: number; y: number; z: number }, av0: { x: number; y: number; z: number }) {
    const MAX_DV = 0.25, MAX_DW = 1.5;
    const lv = this.chassis.linvel(), av = this.chassis.angvel();
    const s0 = Math.hypot(lv0.x, lv0.y, lv0.z), s1 = Math.hypot(lv.x, lv.y, lv.z);
    if (s1 > s0 + MAX_DV) {
      const k = (s0 + MAX_DV) / s1;
      this.chassis.setLinvel({ x: lv.x * k, y: lv.y * k, z: lv.z * k }, true);
      this.flings++;
    }
    const w0 = Math.hypot(av0.x, av0.y, av0.z), w1 = Math.hypot(av.x, av.y, av.z);
    if (w1 > w0 + MAX_DW) {
      const k = (w0 + MAX_DW) / w1;
      this.chassis.setAngvel({ x: av.x * k, y: av.y * k, z: av.z * k }, true);
      this.flings++;
    }
  }
  /**
   * A ball can't shove the robot (dominance), but it can't be crushed either: a foam ball squeezed more than ~12 mm
   * between the robot and a wall, the floor or other balls stops the robot moving further into it (the robot's
   * velocity into the ball is removed, never added to). Without this the robot drove through pinned balls.
   */
  /**
   * The solver separates overlapping shapes with a velocity: a ball squeezed between two things that can't give (the
   * floor, the frame, a roller's core) comes out at 10–20 m/s in one step. A real foam ball just squishes. A step can
   * change a ball's velocity only as much as a real hit could: about what the robot parts round it move into it at.
   */
  private unkick(pre: { x: number; y: number; z: number }[], dt: number, pos0?: { x: number; y: number; z: number }[]) {
    // the solver also pushes deep overlaps apart by moving the ball outright (no velocity at all): a ball sunk in a
    // roller assembly pops 15 cm onto the frame in one step. It moves only as far as its speed takes it, plus a little
    if (pos0)
      this.elements.forEach((e, i) => {
        const a = pos0[i], v0 = pre[i];
        if (!a || !v0) return;
        const v = e.body.linvel(), p = e.body.translation();
        // Rapier moves a body by its velocity after the solve: anything past that is the overlap push-out
        const ex = new Vector3(v.x * dt, v.y * dt, v.z * dt);
        const off = new Vector3(p.x - a.x - ex.x, p.y - a.y - ex.y, p.z - a.z - ex.z);
        const MAXC = 0.005;
        if (off.length() <= MAXC) return;
        off.setLength(off.length() - MAXC);
        e.body.setTranslation({ x: p.x - off.x, y: p.y - off.y, z: p.z - off.z }, true);
      });
    const lv = this.chassis.linvel(), av = this.chassis.angvel();
    const comW = this.com.clone().applyMatrix4(this.chassisMatrix());
    const W = new Vector3(av.x, av.y, av.z);
    const rollerBodies = new Set(this.rollers.map((r) => r.body));
    this.elements.forEach((e, i) => {
      const v0 = pre[i];
      if (!v0) return;
      const v = e.body.linvel();
      // only a ball sped UP out of nowhere is a kick: one stopped (or turned) by a fixed part lost speed, and giving it
      // that speed back drove it into the part, step after step, until it came out the other side
      const s0 = Math.hypot(v0.x, v0.y, v0.z), s1 = Math.hypot(v.x, v.y, v.z);
      const d = s1 - s0;
      if (d < 1) return;
      const p = e.body.translation();
      const P = new Vector3(p.x, p.y, p.z);
      // the robot's own motion there
      let move = new Vector3(lv.x, lv.y, lv.z).add(W.clone().cross(P.clone().sub(comW))).length();
      // swinging arms / frames near it (rollers turning on their axle only rub it: their core's rim speed)
      for (const m of this.moving.values()) {
        if (!m.rb || Math.abs(m.speed) < 0.5) continue;
        const piv = m.pivot.clone().applyMatrix4(m.world);
        const dist = P.distanceTo(piv);
        const reach = this.armReach.get(m.rig.id) ?? 0;
        if (dist > reach + e.r + 0.02) continue;
        if (rollerBodies.has(m.rig.id)) {
          for (const r of this.rollers) if (r.body === m.rig.id) move = Math.max(move, Math.abs(m.speed) * r.core);
        } else move = Math.max(move, Math.abs(m.speed) * Math.min(reach, dist));
      }
      const allowed = 1.35 * move + 0.8 + 9.81 / 120;
      if (d <= allowed) return;
      const k = (s0 + allowed) / s1;
      e.body.setLinvel({ x: v.x * k, y: v.y * k, z: v.z * k }, true);
      // the step already moved it at the solver's speed: take back the extra distance (no 10 cm jumps)
      const back = (1 - k) * dt;
      e.body.setTranslation({ x: p.x - v.x * back, y: p.y - v.y * back, z: p.z - v.z * back }, true);
      this.flings++;
    });
  }

  /**
   * A ball caught between the robot and the floor: both are immovable to it, so the solver can only push it into the
   * floor, and it pops out underneath. A real foam ball squishes a little and squirts out sideways (ahead of a bar
   * that's too low for it, out from under a plate). Keep it on the floor and move it out the way the robot pushes it.
   */
  private unsandwich() {
    if (!this.elements.length) return;
    const robot = this.robotHandles ??= new Set([this.chassis.handle, ...[...this.moving.values()].flatMap((m) => (m.rb ? [m.rb.handle] : []))]);
    const lv = this.chassis.linvel(), av = this.chassis.angvel();
    const t = this.chassis.translation();
    const comW = this.com.clone().applyMatrix4(this.chassisMatrix());
    for (const e of this.elements) {
      const p = e.body.translation();
      const rest = e.r * 0.95; // collider radius: the ball resting on the floor
      const sunk = rest - p.y;
      if (sunk < 0.003 || p.y > e.r * 2) continue;
      // which way the robot is pushing it (robot -> ball, sideways part), deepest contacts first
      const out = new Vector3();
      let touching = false;
      const col = e.body.collider(0);
      if (!col) continue;
      this.world.contactPairsWith(col, (other) => {
        const par = other.parent();
        if (!par || !robot.has(par.handle)) return;
        this.world.contactPair(col, other, (man, flipped) => {
          let deep = 0;
          for (let i = 0; i < man.numContacts(); i++) deep = Math.max(deep, -man.contactDist(i));
          if (man.numContacts() === 0) return;
          touching = true;
          const nn = man.normal();
          const n = new Vector3(nn.x, nn.y, nn.z).multiplyScalar(flipped ? 1 : -1); // robot -> ball
          out.addScaledVector(n.setY(0), Math.max(0.001, deep));
        });
      });
      if (!touching) {
        // nothing pressing it any more: just back onto the floor
        e.body.setTranslation({ x: p.x, y: rest, z: p.z }, true);
        const v = e.body.linvel();
        if (v.y < 0) e.body.setLinvel({ x: v.x, y: 0, z: v.z }, true);
        continue;
      }
      // pressed straight down (under a plate): out the way the robot is moving there, else away from its centre
      if (out.lengthSq() < 1e-10) {
        const rel = new Vector3(p.x, p.y, p.z).sub(comW);
        out.set(lv.x, 0, lv.z).add(new Vector3(av.x, av.y, av.z).cross(rel).setY(0));
        if (out.lengthSq() < 1e-8) out.set(p.x - t.x, 0, p.z - t.z);
      }
      out.normalize();
      const step = Math.min(sunk, 0.006);
      e.body.setTranslation({ x: p.x + out.x * step, y: Math.max(p.y, rest - 0.002), z: p.z + out.z * step }, true);
      const v = e.body.linvel();
      // it leaves at the robot's speed there, never faster than it came in
      const rel = new Vector3(p.x, p.y, p.z).sub(comW);
      const vr = new Vector3(lv.x, lv.y, lv.z).add(new Vector3(av.x, av.y, av.z).cross(rel));
      const along = Math.max(0, vr.dot(out));
      const vh = new Vector3(v.x, 0, v.z);
      const keep = vh.addScaledVector(out, Math.max(0, along - vh.dot(out)));
      e.body.setLinvel({ x: keep.x, y: Math.max(0, v.y), z: keep.z }, true);
    }
  }

  private pinch() {
    if (!this.elements.length) return;
    const SQUISH = 0.012;
    const robot = this.robotHandles ??= new Set([this.chassis.handle, ...[...this.moving.values()].flatMap((m) => (m.rb ? [m.rb.handle] : []))]);
    const t = this.chassis.translation(), r = this.chassis.rotation();
    const q = new Quaternion(r.x, r.y, r.z, r.w), qi = q.clone().invert();
    const comW = this.com.clone().applyQuaternion(q).add(new Vector3(t.x, t.y, t.z));
    const invIw = (x: Vector3) => {
      const l = x.clone().applyQuaternion(qi);
      l.set(l.x * this.invI.x, l.y * this.invI.y, l.z * this.invI.z);
      return l.applyQuaternion(q);
    };
    for (const e of this.elements) {
      const col = e.body.collider(0);
      if (!col) continue;
      const p = e.body.translation();
      // (a ball nowhere near the robot can't be pinched by it: skip the contact walk)
      if (Math.hypot(p.x - comW.x, p.z - comW.z) > this.reach + e.r + 0.05) continue;
      this.world.contactPairsWith(col, (other) => {
        const par = other.parent();
        if (!par || !robot.has(par.handle)) return;
        this.world.contactPair(col, other, (man, flipped) => {
          let deep = 0;
          for (let i = 0; i < man.numContacts(); i++) deep = Math.max(deep, -man.contactDist(i));
          if (deep < SQUISH) return;
          const nn = man.normal();
          const n = new Vector3(nn.x, nn.y, nn.z).multiplyScalar(flipped ? -1 : 1).normalize(); // ball -> robot
          const P = new Vector3(p.x, p.y, p.z).addScaledVector(n, e.r);
          const lv = this.chassis.linvel(), av = this.chassis.angvel();
          const rel = P.clone().sub(comW);
          const vp = new Vector3(lv.x, lv.y, lv.z).add(new Vector3(av.x, av.y, av.z).cross(rel));
          const into = -vp.dot(n); // robot surface moving toward the ball's centre
          if (into <= 0) return;
          const rxn = rel.clone().cross(n);
          const meff = 1 / (1 / this.mass + rxn.dot(invIw(rxn)));
          // squeezed harder the deeper it goes: past 12 mm all of the approach is stopped
          const k = Math.min(1, (deep - SQUISH) / 0.006 + 0.5);
          const J = n.clone().multiplyScalar(into * meff * k);
          this.chassis.applyImpulseAtPoint({ x: J.x, y: J.y, z: J.z }, { x: P.x, y: P.y, z: P.z }, true);
        });
      });
    }
  }

  private touchesRobot(e: SimElement) {
    const col = e.body.collider(0);
    if (!col) return false;
    const robot = this.robotHandles ??= new Set([this.chassis.handle, ...[...this.moving.values()].flatMap((m) => (m.rb ? [m.rb.handle] : []))]);
    let hit = false;
    this.world.contactPairsWith(col, (other) => {
      if (hit) return;
      const par = other.parent();
      if (!par || !robot.has(par.handle)) return;
      this.world.contactPair(col, other, (man) => {
        for (let i = 0; i < man.numContacts(); i++) if (man.contactDist(i) < 0.002) hit = true;
      });
    });
    return hit;
  }
  /** Fastest robot surface touching this ball (m/s): the rollers / tubing round it, plus the robot's own motion. */
  private nearSurface(e: SimElement) {
    const p = e.body.translation();
    const P = new Vector3(p.x, p.y, p.z);
    const lv = this.chassis.linvel(), av = this.chassis.angvel();
    let v = Math.hypot(lv.x, lv.y, lv.z) + Math.hypot(av.x, av.y, av.z) * this.reach;
    let fast = 0;
    for (const r of this.rollers) {
      const m = this.moving.get(r.body);
      if (!m) continue;
      const c = r.c.clone().applyMatrix4(m.world);
      if (c.distanceTo(P) > r.R + e.r + Math.max(r.w, 0.02)) continue;
      fast = Math.max(fast, Math.abs(m.speed) * r.R);
    }
    // a spinning gear / hub / arm right there: its rim speed
    for (const m of this.moving.values()) {
      if (!m.rb || Math.abs(m.speed) < 1) continue;
      const piv = m.pivot.clone().applyMatrix4(m.world);
      const reach = this.armReach.get(m.rig.id) ?? 0;
      const d = P.distanceTo(piv);
      if (d > reach + e.r + 0.01) continue;
      fast = Math.max(fast, Math.abs(m.speed) * Math.min(reach, d));
    }
    return v + fast;
  }

  /** Fastest surface the robot can hit a ball with right now (m/s): rollers, tubing, arm tips, the chassis. */
  private surfaceSpeed() {
    const lv = this.chassis.linvel(), av = this.chassis.angvel();
    let v = Math.hypot(lv.x, lv.y, lv.z) + Math.hypot(av.x, av.y, av.z) * this.reach;
    let fast = 0;
    for (const r of this.rollers) fast = Math.max(fast, Math.abs(this.moving.get(r.body)?.speed ?? 0) * r.R);
    for (const t of this.tubes) {
      const m = this.moving.get(t.body) ?? this.moving.get(t.owner);
      if (!m) continue;
      const d = t.base.clone().sub(m.pivot);
      fast = Math.max(fast, Math.abs(m.speed) * (d.addScaledVector(m.axis, -d.dot(m.axis)).length() + t.L));
    }
    for (const m of this.moving.values()) {
      const r = this.armReach.get(m.rig.id) ?? 0;
      fast = Math.max(fast, Math.abs(m.speed) * r);
    }
    v += fast;
    return v;
  }
  /**
   * Game elements: foam balls roll to a stop on the tiles (rolling resistance), and can't leave a contact faster than
   * whatever hit them (no balls shot across the field by an overlap the solver pushed apart).
   */
  private calmElements(dt: number) {
    if (!this.elements.length) return;
    const cap = 1.1 * this.surfaceSpeed() + 1.5; // m/s: a ball can be flicked a bit faster than the surface, not wildly so
    const ROLL = 0.6; // m/s²: Crr ≈ 0.06, foam on EVA foam tiles
    for (const e of this.elements) {
      // a ball at rest sleeps: the physics skips it until something touches it (a field of resting balls costs nothing)
      if (e.body.isSleeping()) {
        this.elPrevV.set(e.id, 0);
        continue;
      }
      const lv = e.body.linvel(), av = e.body.angvel();
      const prev = this.elPrevV.get(e.id) ?? 0;
      // a ball caught in a gap (a spinning intake against the frame) gets kicked a new way every step: its average
      // velocity stays small while its speed is high. Real foam just squishes there, so it calms down
      const ema = this.elEma.get(e.id) ?? this.elEma.set(e.id, new Vector3()).get(e.id)!;
      ema.multiplyScalar(0.75).add(new Vector3(lv.x, lv.y, lv.z).multiplyScalar(0.25));
      let s = Math.hypot(lv.x, lv.y, lv.z);
      let limit = Math.min(cap, prev + 1.5); // one step adds at most ~180 m/s² (a real hit is spread over a few ms)
      // squeezed by the robot (against the floor, the frame, another roller): it leaves no faster than the robot parts
      // round it move. The solver, given an overlap with two immovable things, would shoot it out at any speed
      if (s > prev && s > 0.5 && this.touchesRobot(e)) limit = Math.min(limit, Math.max(prev, 1.1 * this.nearSurface(e) + 0.4));
      if (s > 1.5 && s > 2.5 * ema.length() + 0.3) limit = Math.min(limit, Math.max(1, 1.5 * ema.length()));
      const kc = s > limit ? limit / s : 1; // speed cap (all directions)
      if (kc < 1) this.flings++;
      const p = e.body.translation();
      let kh = kc, kw = 1, wy = 1;
      // free on the floor (nothing driving it: a ball an intake is spinning against the frame slips and climbs)
      const driven = this.elDriven.has(e.id) || this.touchesRobot(e);
      if (p.y < e.r * 1.05 && !driven) {
        // on the floor: rolling resistance slows the roll; a ball spinning on the spot stops quickly
        const h = Math.hypot(lv.x, lv.z) * kc;
        if (h < 0.01 && Math.abs(lv.y) < 0.02 && Math.hypot(av.x, av.y, av.z) < 0.5) {
          // stopped: put it to sleep (setting its speed every step would keep it, and the solver, awake for ever)
          e.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
          e.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
          e.body.sleep();
          this.elPrevV.set(e.id, 0);
          continue;
        }
        const kr = h > 1e-4 ? Math.max(0, 1 - (ROLL * dt) / h) : 0;
        kh *= kr;
        kw = kr;
        wy = Math.exp(-6 * dt);
      }
      // spin: nothing on the robot moves faster than `surf`, so a ball's surface can't either (a ball spun past that
      // by a wedge of contacts shoots off along the floor when the spin turns into roll)
      const wcap = driven ? Math.min((limit / e.r) * 1.2, (1.1 * this.nearSurface(e) + 0.3) / e.r) : (limit / e.r) * 1.2;
      const w = Math.hypot(av.x, av.y, av.z) * kw;
      if (w > wcap) kw *= wcap / w;
      if (kh !== 1 || kc !== 1) e.body.setLinvel({ x: lv.x * kh, y: lv.y * kc, z: lv.z * kh }, true);
      if (kw !== 1 || wy !== 1) e.body.setAngvel({ x: av.x * kw, y: av.y * kw * wy, z: av.z * kw }, true);
      s = Math.min(s, limit);
      this.elPrevV.set(e.id, s);
    }
    this.elDriven.clear(); // (tubing marks after this, rollers before the next one)
  }

  private traction(power: Record<number, number>, dt: number) {
    const R = this.chassis.rotation();
    const q = new Quaternion(R.x, R.y, R.z, R.w);
    const t = this.chassis.translation();
    const T = new Vector3(t.x, t.y, t.z);
    const lv = this.chassis.linvel(), av = this.chassis.angvel();
    const v = new Vector3(lv.x, lv.y, lv.z), w = new Vector3(av.x, av.y, av.z);
    const comW = this.com.clone().applyQuaternion(q).add(T);
    const qi = q.clone().invert();
    const invIw = (x: Vector3) => {
      const l = x.clone().applyQuaternion(qi);
      l.set(l.x * this.invI.x, l.y * this.invI.y, l.z * this.invI.z);
      return l.applyQuaternion(q);
    };
    // floor contacts
    const contacts: { P: Vector3; rel: Vector3; e: Vector3; f: Vector3; s: number; driven: boolean; cap: number }[] = [];
    const onFloor: { wheel: SimWheel; c: Vector3; a: Vector3 }[] = [];
    for (const wh of this.wheels) {
      const { c, a } = this.wheelNow(wh, q, T);
      const reach = wh.r * Math.sqrt(Math.max(0, 1 - a.y * a.y));
      if (c.y - reach > 0.004 || Math.abs(a.y) > 0.6) continue;
      onFloor.push({ wheel: wh, c, a });
    }
    if (!onFloor.length) return;
    const N = (this.mass * G) / onFloor.length;
    for (const { wheel: wh, c, a } of onFloor) {
      const P = c.clone().add(new Vector3(0, -wh.r, 0));
      const rel = P.clone().sub(comW);
      const f = a.clone().cross(new Vector3(0, -1, 0)).normalize();
      let s = 0, cap = 0;
      if (wh.driven) {
        const b = this.rig.bodies[wh.body];
        const act = this.rig.actuators[b.drive!.actuator];
        s = (power[act.id] ?? 0) * act.freeRadS * b.drive!.ratio * wh.r * wh.sgn; // wheel surface speed (m/s), about its own axle
        cap = act.stallNm / Math.max(1e-3, Math.abs(b.drive!.ratio)) / wh.r; // stall force at the tread
      }
      // (a swerve wheel's directions turn with it: rolling f, gripping sideways)
      const es = wh.steer !== undefined ? (wh.free ? [new Vector3(0, 1, 0).cross(f)] : [f.clone(), new Vector3(0, 1, 0).cross(f)]) : wh.e.map((eL) => eL.clone().applyQuaternion(q));
      for (const e of es) {
        e.y = 0;
        if (e.lengthSq() < 1e-6) continue;
        e.normalize();
        const along = Math.abs(f.dot(e)) > 0.2; // this direction is driven by the wheel's spin
        contacts.push({ P, rel, e, f, s: along ? s : 0, driven: along && wh.driven, cap: along && wh.driven ? cap : Infinity });
      }
    }
    const mu = 1.0;
    const Jsum = new Vector3(), Lsum = new Vector3();
    const acc = new Float64Array(contacts.length);
    // (forward on even passes, backward on odd: a fixed order hands the first wheels all the friction and a skid-steer
    // turning on the spot would wander off sideways)
    for (let it = 0; it < 6; it++)
      for (let kk = 0; kk < contacts.length; kk++) {
        const k = it % 2 ? contacts.length - 1 - kk : kk;
        const c = contacts[k];
        const vp = v.clone().add(w.clone().cross(c.rel));
        // contact velocity along e must equal −s·(f·e) (wheel surface moving the other way)
        const err = vp.dot(c.e) + c.s * c.f.dot(c.e);
        const rxe = c.rel.clone().cross(c.e);
        const meff = 1 / (1 / this.mass + rxe.dot(invIw(rxe)));
        let lam = -err * meff;
        const limit = Math.min(mu * N, c.cap) * dt;
        const old = acc[k];
        acc[k] = Math.max(-limit, Math.min(limit, old + lam));
        lam = acc[k] - old;
        const J = c.e.clone().multiplyScalar(lam);
        v.addScaledVector(J, 1 / this.mass);
        w.add(invIw(c.rel.clone().cross(J)));
        Jsum.add(J);
        Lsum.add(c.rel.clone().cross(J));
      }
    this.chassis.applyImpulse({ x: Jsum.x, y: Jsum.y, z: Jsum.z }, true);
    this.chassis.applyTorqueImpulse({ x: Lsum.x, y: Lsum.y, z: Lsum.z }, true);
  }

  private rollerForces(dt: number) {
    if (!this.rollers.length || !this.elements.length) return;
    const cm = this.chassisMatrix();
    const lv = this.chassis.linvel(), av = this.chassis.angvel();
    const cv = new Vector3(lv.x, lv.y, lv.z), cw = new Vector3(av.x, av.y, av.z);
    const comW = this.com.clone().applyMatrix4(cm);
    for (const r of this.rollers) {
      const m = this.moving.get(r.body);
      if (!m) continue;
      const M = m.world;
      const c = r.c.clone().applyMatrix4(M);
      const a = r.a.clone().transformDirection(M);
      // world spin of this roller: its joint axis (in world) × joint speed
      const jointAxis = m.axis.clone().transformDirection(this.parentWorld(m.rig.parent ?? this.chassisId, cm));
      const spin = jointAxis.multiplyScalar(m.speed);
      for (const e of this.elements) {
        const p = e.body.translation();
        const P = new Vector3(p.x, p.y, p.z);
        const d = P.clone().sub(c);
        const ax = d.dot(a);
        if (Math.abs(ax) > r.w / 2 + e.r * 0.6) continue;
        const radial = d.clone().sub(a.clone().multiplyScalar(ax));
        const dist = radial.length();
        const pen = r.R + e.r - dist;
        if (pen <= 0 || dist < 1e-4) continue;
        const n = radial.multiplyScalar(1 / dist); // roller -> element
        // compressed tread + foam ball: a soft spring (both squish) with damping
        const k = 150; // N/m
        const contact = c.clone().add(a.clone().multiplyScalar(ax)).addScaledVector(n, r.R - Math.min(pen, r.squish) * 0.5);
        const lvE = e.body.linvel();
        const ve = new Vector3(lvE.x, lvE.y, lvE.z);
        // surface velocity of the roller at the contact (spin + chassis motion)
        const vs = spin.clone().cross(contact.clone().sub(c)).add(cv.clone().add(cw.clone().cross(contact.clone().sub(comW))));
        const relN = ve.clone().sub(vs).dot(n);
        const Fn = Math.max(0, k * Math.min(pen, r.squish + 0.006 + e.r * 0.1) - 0.6 * relN);
        // a tube bent back by the ball pushes square to its own tip: mostly the way it's moving, less outward the less
        // it's bent (θ: how far it folds back to clear the ball). A wheel's tread just pushes straight out
        let push = n;
        if (r.tube && spin.lengthSq() > 1e-6) {
          const tan = spin.clone().cross(n).normalize(); // surface motion there
          const th = Math.acos(Math.max(0, 1 - Math.min(pen, r.tube) / r.tube));
          // (a ball already moving as fast as the tubes there isn't pushed on further: they can't flick it faster)
          const us = vs.dot(tan), lag = Math.max(0, Math.min(1, (us - ve.dot(tan)) / Math.max(0.3, Math.abs(us))));
          push = n.clone().multiplyScalar(Math.sin(th)).addScaledVector(tan, Math.cos(th) * lag);
          if (push.lengthSq() < 1e-8) push = n;
          else push.normalize().multiplyScalar(Math.max(Math.sin(th), lag > 0 ? 1 : 0));
        }
        const Jn = push.clone().multiplyScalar(Fn * dt);
        // grip: drag the ball's surface toward the roller's surface speed, limited by μ·Fn
        const avE = e.body.angvel();
        const relT = ve.clone().add(new Vector3(avE.x, avE.y, avE.z).cross(n.clone().multiplyScalar(-e.r))).sub(vs); // ball surface vs roller surface
        relT.addScaledVector(n, -relT.dot(n));
        const want = relT.multiplyScalar(-e.m * 0.25); // ~ effective mass of a rolling ball at its rim
        const lim = r.grip * Math.max(Fn, e.m * G) * dt; // silicone / soft rubber on foam: μ ≈ 1.5–2.2
        if (want.length() > lim) want.setLength(lim);
        // squish pushes on the centre; grip acts on the ball's surface, so the ball rolls (it doesn't skid on the tiles)
        this.elDriven.add(e.id);
        e.body.applyImpulse({ x: Jn.x, y: Jn.y, z: Jn.z }, true);
        const onBall = P.clone().addScaledVector(n, -e.r);
        e.body.applyImpulseAtPoint({ x: want.x, y: want.y, z: want.z }, { x: onBall.x, y: onBall.y, z: onBall.z }, true);
        // the ball pushes back: a free-swinging intake rides up over it
        this.pushPivots(r.body, onBall, Jn.clone().add(want).negate());
      }
    }
  }

  /** Game elements inside the robot's outline right now (held / being transferred), by kind. */
  held() {
    const inv = this.chassisMatrix().invert();
    const out = { pollen: 0, nectar: 0 };
    const q = new Vector3();
    for (const e of this.elements) {
      const p = e.body.translation();
      q.set(p.x, p.y, p.z).applyMatrix4(inv);
      // its centre inside the robot's outline (pulled in under it counts: the robot controls it)
      if (this.robotBox.containsPoint(q)) out[e.kind === 'pollen' ? 'pollen' : 'nectar']++;
    }
    return out;
  }

  telemetry(): Telemetry {
    const lv = this.chassis.linvel();
    const r = this.chassis.rotation();
    const q = new Quaternion(r.x, r.y, r.z, r.w);
    const { fwd } = this.frontAxes();
    const f = fwd.clone().applyQuaternion(q);
    const up = new Vector3(0, 1, 0).applyQuaternion(q);
    const angles: Record<number, number> = {};
    const pivots: Record<number, number> = {};
    for (const m of this.moving.values()) {
      if (m.passive) {
        pivots[m.rig.id] = (m.angle * 180) / Math.PI;
        continue;
      }
      const d = m.rig.drive!;
      const a = this.rig.actuators[d.actuator];
      // a turret shows where its turntable points; other arms the angle at the motor / servo
      const table = m.rig.parts.some((p) => p.part.splitOf?.piece === 'ring');
      if (armLike(a) && (table || !this.turretAct.has(a.id))) angles[a.id] = ((table ? m.angle : m.angle / (d.ratio || 1)) * 180) / Math.PI;
    }
    return { speed: Math.hypot(lv.x, lv.z), heading: (Math.atan2(f.x, f.z) * 180) / Math.PI, motors: this.motorPower, angles, pivots, tipped: up.y < 0.5, held: this.held(), stopped: { ...this.stopped } };
  }

  dispose() {
    this.world.free();
  }
}

function partBox(part: CatalogPart, inst: { position: [number, number, number]; quaternion: [number, number, number, number] }) {
  const b = part.bounds ? new Box3(v3(part.bounds[0]), v3(part.bounds[1])) : new Box3().setFromCenterAndSize(new Vector3(), v3(part.dimensions ?? [10, 10, 10]));
  return b.applyMatrix4(instanceMatrix(inst));
}

/** Convex hull of a part's mesh (sampled), in CAD world metres; falls back to its oriented box. */
function hullDesc(R: R, part: CatalogPart, inst: { position: [number, number, number]; quaternion: [number, number, number, number] }, meshOf: (p: CatalogPart, inst?: { instanceId: string }) => { triangles: Float32Array } | null) {
  const M = instanceMatrix(inst);
  const tri = meshOf(part, inst as unknown as { instanceId: string })?.triangles;
  if (tri && tri.length >= 36) {
    const nv = tri.length / 3;
    const want = 96;
    const step = Math.max(1, Math.floor(nv / want));
    const pts: number[] = [];
    const v = new Vector3();
    // extremes along the axes first so thin parts keep their outline
    const ext = [0, 0, 0, 0, 0, 0];
    const val = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
    for (let i = 0; i < nv; i++)
      for (let k = 0; k < 3; k++) {
        const x = tri[i * 3 + k];
        if (x < val[k * 2]) (val[k * 2] = x), (ext[k * 2] = i);
        if (x > val[k * 2 + 1]) (val[k * 2 + 1] = x), (ext[k * 2 + 1] = i);
      }
    const idx = new Set<number>(ext);
    for (let i = 0; i < nv; i += step) idx.add(i);
    // a motor's output shaft (local +Y past the face) is thin: leave it out or the hull swallows what's on it
    const motor = isMotor(part);
    for (const i of idx) {
      if (motor && tri[i * 3 + 1] > 0.5) continue;
      v.set(tri[i * 3], tri[i * 3 + 1], tri[i * 3 + 2]).applyMatrix4(M).multiplyScalar(MM);
      pts.push(v.x, v.y, v.z);
    }
    const d = R.ColliderDesc.convexHull(new Float32Array(pts));
    if (d) return d;
  }
  const b = part.bounds ? new Box3(v3(part.bounds[0]), v3(part.bounds[1])) : new Box3().setFromCenterAndSize(new Vector3(), v3(part.dimensions ?? [10, 10, 10]));
  if (isMotor(part) && b.min.y < 0) b.max.y = Math.min(b.max.y, 0);
  const s = b.getSize(new Vector3()).multiplyScalar(MM / 2).max(new Vector3(0.0005, 0.0005, 0.0005));
  const c = b.getCenter(new Vector3()).applyMatrix4(M).multiplyScalar(MM);
  const q = q4(inst.quaternion);
  return R.ColliderDesc.cuboid(s.x, s.y, s.z).setTranslation(c.x, c.y, c.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
}

const IDENT = new Matrix4();

/** Solid boxes for a part (see solid.ts), as colliders in CAD world metres. Null without a mesh. */
/**
 * The gear-driven turret's turntable and base as solid rings round the 105 mm bore (a ball goes up through the middle,
 * nothing sinks into them); the base also has its pinion end. (A disc or a few voxel boxes filled the bore in.)
 */
function turretColliders(R: R, part: CatalogPart, inst: { position: [number, number, number]; quaternion: [number, number, number, number] }) {
  const src = BUILTIN_CATALOG.find((x) => x.sku === part.splitOf!.sku);
  const b = part.bounds;
  if (!src?.bounds || !b) return null;
  const g = turretGeom(src);
  const M = instanceMatrix(inst);
  const q = q4(inst.quaternion);
  const out: ReturnType<typeof R.ColliderDesc.cuboid>[] = [];
  const add = (cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, yaw: number) => {
    const c = new Vector3(cx, cy, cz).applyMatrix4(M).multiplyScalar(MM);
    const qq = q.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw));
    out.push(R.ColliderDesc.cuboid(hx * MM, hy * MM, hz * MM).setTranslation(c.x, c.y, c.z).setRotation({ x: qq.x, y: qq.y, z: qq.z, w: qq.w }));
  };
  const BORE = 52.5;
  const rOut = part.splitOf!.piece === 'ring' ? g.ringR + 4 : g.ringR + 6;
  const y0 = b[0][1], y1 = b[1][1];
  const N = 16, rm = (BORE + rOut) / 2, seg = Math.PI * rm / N;
  for (let k = 0; k < N; k++) {
    const a = ((k + 0.5) / N) * 2 * Math.PI;
    add(g.ring.x + Math.cos(a) * rm, (y0 + y1) / 2, g.ring.z + Math.sin(a) * rm, (rOut - BORE) / 2, (y1 - y0) / 2, seg * 0.55, -a);
  }
  // the base's pinion end (past the ring)
  if (part.splitOf!.piece === 'base') {
    const x0 = g.ring.x + rOut, x1 = src.bounds[1][0];
    if (x1 > x0) add((x0 + x1) / 2, (y0 + y1) / 2, 0, (x1 - x0) / 2, (y1 - y0) / 2, (src.bounds[1][2] - src.bounds[0][2]) / 2, 0);
  }
  return out;
}

function boxColliders(R: R, part: CatalogPart, inst: { position: [number, number, number]; quaternion: [number, number, number, number] }, meshOf: (p: CatalogPart, inst?: { instanceId: string }) => { triangles: Float32Array } | null) {
  const tri = meshOf(part, inst as unknown as { instanceId: string })?.triangles;
  if (!tri || tri.length < 36) return null;
  const M = instanceMatrix(inst);
  const q = q4(inst.quaternion);
  const c = new Vector3();
  return solidBoxes(tri).map((b) => {
    c.set((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2).applyMatrix4(M).multiplyScalar(MM);
    return R.ColliderDesc.cuboid(((b.max[0] - b.min[0]) / 2) * MM, ((b.max[1] - b.min[1]) / 2) * MM, ((b.max[2] - b.min[2]) / 2) * MM)
      .setTranslation(c.x, c.y, c.z)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
  });
}

/**
 * An uploaded part's own surface: its triangles, in CAD world metres. Exact for slopes and curves (contacts found
 * 30 mm ahead keep a ball from getting inside the shell).
 */
function meshColliders(R: R, part: CatalogPart, inst: { position: [number, number, number]; quaternion: [number, number, number, number] }, meshOf: (p: CatalogPart, inst?: { instanceId: string }) => { triangles: Float32Array } | null) {
  const tri = meshOf(part, inst as unknown as { instanceId: string })?.triangles;
  if (!tri || tri.length < 36) return null;
  const M = instanceMatrix(inst);
  const v = new Float32Array(tri.length);
  const w = new Vector3();
  for (let i = 0; i < tri.length; i += 3) {
    w.set(tri[i], tri[i + 1], tri[i + 2]).applyMatrix4(M).multiplyScalar(MM);
    v[i] = w.x;
    v[i + 1] = w.y;
    v[i + 2] = w.z;
  }
  // a closed convex piece of the mesh (a printed plate, a rib, a block) is a solid: a ball pressed into it is pushed back
  // out the side it came from. A thin plate as bare triangles lets a squeezed ball slip through it.
  const out: ReturnType<typeof R.ColliderDesc.trimesh>[] = [];
  const rest: number[] = [];
  for (const piece of meshPieces(v)) {
    // (only blocks big in two directions — plates, trays, walls: the narrow strips a curved hood or tube is made of
    // stay one smooth triangle surface, or a ball sliding round the curve catches on every strip's edge)
    const hull = piece.convex && piece.span >= 0.02 ? R.ColliderDesc.convexHull(piece.points) : null;
    if (hull) out.push(hull);
    else for (const x of piece.tris) rest.push(x);
  }
  if (rest.length) {
    // welded (shared corners: internal edges can be fixed) and, for a detailed print, simplified: a ball meets a few
    // thousand triangles as well as 100 000, at a fraction of the cost
    const { verts, idx } = collisionMesh(rest, 4000);
    // (fix internal edges: no bumps where two triangles of a flat face meet)
    const mesh = R.ColliderDesc.trimesh(verts, idx, R.TriMeshFlags.FIX_INTERNAL_EDGES);
    if (mesh) out.push(mesh);
  }
  return out.length ? out : null;
}

/**
 * A triangle soup (m) as an indexed mesh: corners at the same spot welded, and when it has more than `maxTris`
 * triangles, corners within a growing grid cell (1.5 mm … 8 mm) merged (vertex clustering) until it fits.
 */
export function collisionMesh(soup: ArrayLike<number>, maxTris = 4000) {
  const nT = soup.length / 9;
  const build = (cell: number) => {
    const key = new Map<string, number>();
    const sum: number[] = [], cnt: number[] = [];
    const vi = new Uint32Array(nT * 3);
    for (let k = 0; k < nT * 3; k++) {
      const x = soup[k * 3], y = soup[k * 3 + 1], z = soup[k * 3 + 2];
      const q = cell > 0 ? cell : 1e-5;
      const h = `${Math.round(x / q)},${Math.round(y / q)},${Math.round(z / q)}`;
      let id = key.get(h);
      if (id === undefined) {
        id = cnt.length;
        key.set(h, id);
        sum.push(0, 0, 0);
        cnt.push(0);
      }
      sum[id * 3] += x;
      sum[id * 3 + 1] += y;
      sum[id * 3 + 2] += z;
      cnt[id]++;
      vi[k] = id;
    }
    const tris: number[] = [];
    const seen = new Set<string>();
    for (let t = 0; t < nT; t++) {
      const a = vi[t * 3], b = vi[t * 3 + 1], c = vi[t * 3 + 2];
      if (a === b || b === c || a === c) continue;
      const s = [a, b, c].sort((x, y) => x - y).join(',');
      if (seen.has(s)) continue;
      seen.add(s);
      tris.push(a, b, c);
    }
    const verts = new Float32Array(cnt.length * 3);
    for (let i = 0; i < cnt.length; i++) for (let j = 0; j < 3; j++) verts[i * 3 + j] = sum[i * 3 + j] / cnt[i];
    return { verts, idx: new Uint32Array(tris) };
  };
  let out = build(0);
  for (let cell = 0.0015; out.idx.length / 3 > maxTris && cell <= 0.008; cell *= 1.4) out = build(cell);
  return out;
}

/**
 * Split a triangle soup into its connected pieces (corners at the same spot join), and say which pieces are closed
 * convex solids: every corner of the piece lies on the inner side of every one of its triangles' planes.
 */
export function meshPieces(v: Float32Array): { tris: number[]; points: Float32Array; convex: boolean; span: number }[] {
  const n = v.length / 9;
  const key = (i: number) => `${Math.round(v[i] * 1e5)},${Math.round(v[i + 1] * 1e5)},${Math.round(v[i + 2] * 1e5)}`;
  const ids = new Map<string, number>();
  const corner = new Int32Array(n * 3);
  for (let c = 0; c < n * 3; c++) {
    const k = key(c * 3);
    let id = ids.get(k);
    if (id === undefined) ids.set(k, (id = ids.size));
    corner[c] = id;
  }
  // join triangles across an edge only two triangles share: blocks merely touching face to face (4 triangles on
  // those edges) or at a corner stay separate solids
  const edges = new Map<string, number[]>();
  for (let t = 0; t < n; t++)
    for (let c = 0; c < 3; c++) {
      const a = corner[t * 3 + c], b = corner[t * 3 + ((c + 1) % 3)];
      const k = a < b ? `${a}_${b}` : `${b}_${a}`;
      (edges.get(k) ?? edges.set(k, []).get(k)!).push(t);
    }
  const tp = new Int32Array(n).map((_, i) => i);
  const tfind = (x: number): number => {
    while (tp[x] !== x) x = tp[x] = tp[tp[x]];
    return x;
  };
  for (const ts of edges.values())
    if (ts.length === 2) {
      const a = tfind(ts[0]), b = tfind(ts[1]);
      if (a !== b) tp[b] = a;
    }
  const groups = new Map<number, number[]>();
  for (let t = 0; t < n; t++) {
    const r = tfind(t);
    (groups.get(r) ?? groups.set(r, []).get(r)!).push(t);
  }
  const out: { tris: number[]; points: Float32Array; convex: boolean; span: number }[] = [];
  for (const ts of groups.values()) {
    const tris: number[] = [];
    const pts = new Map<number, [number, number, number]>();
    for (const t of ts)
      for (let c = 0; c < 3; c++) {
        const i = (t * 3 + c) * 3;
        tris.push(v[i], v[i + 1], v[i + 2]);
        pts.set(corner[t * 3 + c], [v[i], v[i + 1], v[i + 2]]);
      }
    const P = [...pts.values()];
    // convex + closed: small piece (a block, not a whole printed model), every corner behind every face
    let convex = ts.length >= 4 && P.length <= 200;
    let vol = 0;
    for (let k = 0; convex && k < tris.length; k += 9) {
      const ax = tris[k], ay = tris[k + 1], az = tris[k + 2];
      const ux = tris[k + 3] - ax, uy = tris[k + 4] - ay, uz = tris[k + 5] - az;
      const wx = tris[k + 6] - ax, wy = tris[k + 7] - ay, wz = tris[k + 8] - az;
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-12) continue;
      vol += (ax * nx + ay * ny + az * nz) / 6;
      for (const p of P) if (((p[0] - ax) * nx + (p[1] - ay) * ny + (p[2] - az) * nz) / len > 1e-5) {
        convex = false;
        break;
      }
    }
    const flat = new Float32Array(P.length * 3);
    P.forEach((p, k) => flat.set(p, k * 3));
    // second-largest extent of the piece's box (a narrow strip has a small one)
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of P) for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], p[k])), (hi[k] = Math.max(hi[k], p[k]));
    const span = [0, 1, 2].map((k) => hi[k] - lo[k]).sort((a, b) => a - b)[1];
    out.push({ tris, points: flat, convex: convex && vol > 0, span });
  }
  return out;
}

/** A round part spinning on its own axis (gear, hub, sprocket, shaft): one smooth cylinder. */
function roundCollider(R: R, part: CatalogPart, inst: { position: [number, number, number]; quaternion: [number, number, number, number] }) {
  if (!part.bounds) return null;
  const ax = spinAxisLocal(part);
  const c = spinCentreLocal(part, ax);
  const lo = v3(part.bounds[0]), hi = v3(part.bounds[1]);
  const k = ax.x ? 0 : ax.y ? 1 : 2;
  const len = (hi.getComponent(k) - lo.getComponent(k)) / 2;
  let r = 0;
  for (const x of [lo.x, hi.x]) for (const y of [lo.y, hi.y]) for (const z of [lo.z, hi.z]) {
    const d = new Vector3(x, y, z).sub(c);
    d.setComponent(k, 0);
    r = Math.max(r, d.length() / Math.SQRT2); // box corners overshoot a disc by √2
  }
  const mid = (hi.getComponent(k) + lo.getComponent(k)) / 2;
  c.setComponent(k, mid);
  const M = instanceMatrix(inst);
  const wc = c.applyMatrix4(M).multiplyScalar(MM);
  const q = q4(inst.quaternion).multiply(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), ax));
  return [R.ColliderDesc.cylinder(Math.max(0.0005, len * MM), Math.max(0.001, r * MM)).setTranslation(wc.x, wc.y, wc.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })];
}

/** Hull points of a part (CAD world m), sampled like hullDesc. */
function hullPoints(part: CatalogPart, inst: { position: [number, number, number]; quaternion: [number, number, number, number] }, meshOf: (p: CatalogPart, inst?: { instanceId: string }) => { triangles: Float32Array } | null) {
  const M = instanceMatrix(inst);
  const tri = meshOf(part, inst as unknown as { instanceId: string })?.triangles;
  const pts: Vector3[] = [];
  if (tri && tri.length >= 36) {
    const nv = tri.length / 3;
    const step = Math.max(1, Math.floor(nv / 64));
    for (let i = 0; i < nv; i += step) pts.push(new Vector3(tri[i * 3], tri[i * 3 + 1], tri[i * 3 + 2]).applyMatrix4(M).multiplyScalar(MM));
  } else {
    const b = part.bounds ? new Box3(v3(part.bounds[0]), v3(part.bounds[1])) : new Box3().setFromCenterAndSize(new Vector3(), v3(part.dimensions ?? [10, 10, 10]));
    for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) pts.push(new Vector3(x, y, z).applyMatrix4(M).multiplyScalar(MM));
  }
  return pts;
}

/** Convex shapes for the hard-stop check: full size (obstacle) and ~1 mm smaller (moving arm part). */
function stopShape(R: R, part: CatalogPart, inst: { position: [number, number, number]; quaternion: [number, number, number, number] }, meshOf: (p: CatalogPart, inst?: { instanceId: string }) => { triangles: Float32Array } | null, owner: number) {
  if (isHardware(part)) return null;
  const pts = hullPoints(part, inst, meshOf);
  if (pts.length < 4) return null;
  const box = new Box3().setFromPoints(pts);
  const c = box.getCenter(new Vector3());
  const size = box.getSize(new Vector3()).length();
  const k = Math.max(0.5, 1 - 0.0012 / Math.max(1e-3, size / 2));
  const make = (scale: number): StopShape | null => {
    const arr = new Float32Array(pts.length * 3);
    pts.forEach((p, i) => {
      const q = p.clone().sub(c).multiplyScalar(scale).add(c);
      arr[i * 3] = q.x;
      arr[i * 3 + 1] = q.y;
      arr[i * 3 + 2] = q.z;
    });
    const shape = new R.ConvexPolyhedron(arr, null);
    const sp = pts.map((p) => p.clone().sub(c).multiplyScalar(scale).add(c));
    return { shape, box: new Box3().setFromPoints(sp), owner, pts: sp };
  };
  const full = make(1), shrunk = make(k);
  if (!full || !shrunk) return null;
  return { full, shrunk };
}

const _p = new Vector3(), _q = new Quaternion(), _s = new Vector3(), _p2 = new Vector3(), _q2 = new Quaternion();
/** How deep (m) two stop shapes overlap (0 = apart). */
function depth(a: StopShape, A: Matrix4, b: StopShape, B: Matrix4) {
  A.decompose(_p, _q, _s);
  B.decompose(_p2, _q2, _s);
  try {
    const c = a.shape.contactShape({ x: _p.x, y: _p.y, z: _p.z }, { x: _q.x, y: _q.y, z: _q.z, w: _q.w }, b.shape, { x: _p2.x, y: _p2.y, z: _p2.z }, { x: _q2.x, y: _q2.y, z: _q2.z, w: _q2.w }, 0);
    return c ? Math.max(0, -c.distance) : 0;
  } catch {
    return 0;
  }
}
function intersects(a: StopShape, A: Matrix4, b: StopShape, B: Matrix4) {
  A.decompose(_p, _q, _s);
  B.decompose(_p2, _q2, _s);
  try {
    return a.shape.intersectsShape({ x: _p.x, y: _p.y, z: _p.z }, { x: _q.x, y: _q.y, z: _q.z, w: _q.w }, b.shape, { x: _p2.x, y: _p2.y, z: _p2.z }, { x: _q2.x, y: _q2.y, z: _q2.z, w: _q2.w });
  } catch {
    return false;
  }
}
