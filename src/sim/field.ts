// Live Test "Game field" mode: the 2026-27 BIOBUZZ field (12 × 12 ft) with the HIVE frame, the two tipping HIVES and
// the four FLOWERS. Geometry follows the competition manual (Section 9), the same numbers the BIOBUZZ simulator uses;
// the HIVE's over-centre detent is calibrated so 8 POLLEN (or 3 NECTAR + 3 POLLEN) tip it and 7 don't.
// Field frame: metres, y up, +x toward the blue wall, origin at the field centre on the tiles.
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { Quaternion, Vector3 } from 'three';

type R = typeof RAPIER_NS;
export const IN = 0.0254;
export const GAME_HALF = 72 * IN;
const G = 9.81;
const POLLEN = { r: (2.8 * IN) / 2, m: 0.025 };

export const HIVE = {
  pivotY: 43.95 * IN,
  centerX: (25.5 * IN) / 2,
  tilt: (30 * Math.PI) / 180,
  cellInner: (18.84 * IN) / 2,
  cellOuter: (42.91 * IN) / 2,
  halfW: 10 * IN,
  shoulder: 7.61 * IN,
  peak: 14 * IN,
  floorY: -1.2 * IN,
  wall: 0.006,
  mass: 2.6,
  inertia: 0.16,
};
export const FRAME = { halfW: (49.46 * IN) / 2, halfD: (38.95 * IN) / 2, apexY: 45 * IN };
export const LOGO = { halfW: 0.55, y0: 1.118, y1: 1.27, z: 0.045 };
export const FLOWER = {
  inset: 3 * IN,
  topY: 21.5 * IN,
  topR: (4 * IN) / 2,
  midY0: 0.1,
  midY1: 0.12,
  lowH: 0.4 * IN,
  lowHoleR: (2.79 * IN) / 2,
  pipeR: 0.0076,
  pipeCircle: 0.0585,
  backstopH: 1.25 * IN,
};
const FH = GAME_HALF;
/** centre (x, z) and the angle of the inward wall normal (local +z points into the field) */
export const FLOWERS = [
  { x: -24 * IN, z: -FH + FLOWER.inset, rot: 0, alliance: 'red' as const },
  { x: 24 * IN, z: FH - FLOWER.inset, rot: Math.PI, alliance: 'blue' as const },
  { x: -FH + FLOWER.inset, z: 24 * IN, rot: Math.PI / 2, alliance: 'red' as const },
  { x: FH - FLOWER.inset, z: -24 * IN, rot: -Math.PI / 2, alliance: 'blue' as const },
];
export type Alliance = 'red' | 'blue';
/** LOADING ZONES (23" × 11", PARK) and GARDENS (23" × 2"), field frame (m) — as in the BIOBUZZ manual. */
export const ZONES = {
  loading: {
    red: { x0: -FH, x1: -FH + 11 * IN, z0: -48 * IN + 0.5 * IN, z1: -24 * IN - 0.5 * IN },
    blue: { x0: FH - 11 * IN, x1: FH, z0: 24 * IN + 0.5 * IN, z1: 48 * IN - 0.5 * IN },
  },
  garden: {
    red: { x0: -FH, x1: -FH + 23 * IN, z0: FH - 2 * IN, z1: FH },
    blue: { x0: FH - 23 * IN, x1: FH, z0: -FH, z1: -FH + 2 * IN },
  },
};
export type Rect = { x0: number; x1: number; z0: number; z1: number };
export const inRect = (p: { x: number; z: number }, r: Rect, pad = 0) => p.x > r.x0 - pad && p.x < r.x1 + pad && p.z > r.z0 - pad && p.z < r.z1 + pad;

const qy = (a: number) => new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), a);
const qAxis = (x: number, y: number, z: number, a: number) => new Quaternion().setFromAxisAngle(new Vector3(x, y, z), a);
const rot = (q: Quaternion) => ({ x: q.x, y: q.y, z: q.z, w: q.w });

export interface HiveState {
  alliance: Alliance;
  x: number;
  body: RAPIER_NS.RigidBody;
  theta: number;
  stable: number;
  tips: number;
  T0: number;
}

/** The game field's physics: static frame + flowers, two dynamic HIVES, and scoring. */
export class GameField {
  hives: HiveState[] = [];
  private R: R;
  private world: RAPIER_NS.World;

  constructor(R: R, world: RAPIER_NS.World, groups: { stat: number; hive: number }) {
    this.R = R;
    this.world = world;
    const b = world.createRigidBody(R.RigidBodyDesc.fixed());
    const cuboid = (hx: number, hy: number, hz: number, p: Vector3, q?: Quaternion, body = b, g = groups.stat) => {
      const d = R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(p.x, p.y, p.z).setFriction(0.4).setRestitution(0.3).setCollisionGroups(g);
      if (q) d.setRotation(rot(q));
      return world.createCollider(d, body);
    };
    const capsule = (a: Vector3, c: Vector3, r: number) => {
      const mid = a.clone().add(c).multiplyScalar(0.5), d = c.clone().sub(a);
      const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), d.clone().normalize());
      world.createCollider(R.ColliderDesc.capsule(d.length() / 2, r).setTranslation(mid.x, mid.y, mid.z).setRotation(rot(q)).setFriction(0.4).setRestitution(0.3).setCollisionGroups(groups.stat), b);
    };
    // HIVE frame: two triangular legs each side, joined at the apex by the crossbar; logo panels on it
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) capsule(new Vector3(sx * FRAME.halfW, 0, sz * FRAME.halfD), new Vector3(sx * FRAME.halfW, FRAME.apexY, 0), 0.016);
    capsule(new Vector3(-FRAME.halfW, FRAME.apexY, 0), new Vector3(FRAME.halfW, FRAME.apexY, 0), 0.02);
    for (const sx of [-1, 1]) cuboid(0.025, 0.006, FRAME.halfD + 0.025, new Vector3(sx * FRAME.halfW, 0.006, 0));
    cuboid(LOGO.halfW, (LOGO.y1 - LOGO.y0) / 2, LOGO.z, new Vector3(0, (LOGO.y0 + LOGO.y1) / 2, 0));
    // FLOWERS: rings of short boxes, pipes, the post to the wall and the backstop
    for (const f of FLOWERS) {
      const q0 = qy(f.rot);
      const at = (lx: number, ly: number, lz: number) => new Vector3(lx, ly, lz).applyQuaternion(q0).add(new Vector3(f.x, 0, f.z));
      const ring = (y0: number, y1: number, rIn: number, t: number, n: number, a0 = 0, span = 2 * Math.PI) => {
        const rm = rIn + t / 2, seg = (span / n) * rm * 0.55;
        for (let k = 0; k < n; k++) {
          const a = a0 + ((k + 0.5) / n) * span;
          cuboid(t / 2, (y1 - y0) / 2, seg + 0.002, at(Math.sin(a) * rm, (y0 + y1) / 2, Math.cos(a) * rm), q0.clone().multiply(qy(a + Math.PI / 2)).multiply(qy(-Math.PI / 2)));
        }
      };
      ring(0, FLOWER.lowH, FLOWER.lowHoleR, 0.035, 14);
      ring(FLOWER.midY0, FLOWER.midY1, 0.051, 0.012, 16);
      ring(FLOWER.topY - 0.01, FLOWER.topY, FLOWER.topR, 0.012, 16);
      ring(FLOWER.topY, FLOWER.topY + FLOWER.backstopH, FLOWER.topR + 0.002, 0.006, 8, Math.PI - 1.4, 2.8);
      for (let k = 0; k < 4; k++) {
        const a = Math.PI / 4 + (k * Math.PI) / 2, x = Math.sin(a) * FLOWER.pipeCircle, z = Math.cos(a) * FLOWER.pipeCircle;
        capsule(at(x, FLOWER.midY1, z), at(x, FLOWER.topY - 0.01, z), FLOWER.pipeR);
      }
      cuboid(0.0127, (FLOWER.midY0 - FLOWER.lowH) / 2, 0.0127, at(0, (FLOWER.midY0 + FLOWER.lowH) / 2, -FLOWER.inset + 0.0127), q0);
      cuboid(0.02, 0.01, (FLOWER.inset - FLOWER.topR) / 2, at(0, FLOWER.topY - 0.005, -(FLOWER.inset + FLOWER.topR) / 2), q0);
    }
    // HIVES: rotate about x on the frame; each has a CELL at both ends (floor, side walls, roof, back wall)
    for (const alliance of ['red', 'blue'] as Alliance[]) {
      const H = HIVE;
      const x = (alliance === 'red' ? -1 : 1) * H.centerX;
      const theta = alliance === 'red' ? -H.tilt : H.tilt; // red: audience CELL up, blue: rear CELL up
      const q = qAxis(1, 0, 0, theta);
      const body = world.createRigidBody(
        R.RigidBodyDesc.dynamic().setTranslation(x, H.pivotY, 0).setRotation(rot(q)).enabledTranslations(false, false, false).enabledRotations(true, false, false).setAngularDamping(0.05).setCanSleep(false)
          // (balls are in dominance group −1 so they never shove the robot; the HIVE is in theirs so it feels their weight)
          .setDominanceGroup(-1),
      );
      const hg = groups.hive;
      const box = (hx: number, hy: number, hz: number, p: Vector3, qq?: Quaternion) => {
        const d = R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(p.x, p.y, p.z).setDensity(0).setFriction(0.35).setRestitution(0.25).setCollisionGroups(hg);
        if (qq) d.setRotation(rot(qq));
        world.createCollider(d, body);
      };
      for (const s of [1, -1]) {
        const zi = s * H.cellInner, zo = s * H.cellOuter, zc = (zi + zo) / 2, hz = Math.abs(zo - zi) / 2;
        box(H.halfW, H.wall / 2, hz, new Vector3(0, H.floorY - H.wall / 2, zc));
        for (const sx of [-1, 1]) box(H.wall / 2, H.shoulder / 2, hz, new Vector3(sx * (H.halfW + H.wall / 2), H.floorY + H.shoulder / 2, zc));
        const rise = H.peak - H.shoulder, run = H.halfW, len = Math.hypot(rise, run), ang = Math.atan2(rise, run);
        for (const sx of [-1, 1]) box(len / 2, H.wall / 2, hz, new Vector3((sx * run) / 2, H.floorY + H.shoulder + rise / 2 + H.wall / 2, zc), qAxis(0, 0, 1, -sx * ang));
        const pts: number[] = [];
        for (const dz of [-H.wall / 2, H.wall / 2])
          for (const [px, py] of [[-H.halfW, H.floorY], [H.halfW, H.floorY], [H.halfW, H.floorY + H.shoulder], [0, H.floorY + H.peak], [-H.halfW, H.floorY + H.shoulder]]) pts.push(px, py, zi + dz);
        const hull = R.ColliderDesc.convexHull(new Float32Array(pts));
        if (hull) world.createCollider(hull.setCollisionGroups(hg).setDensity(0).setFriction(0.35).setRestitution(0.2), body);
      }
      body.setAdditionalMassProperties(H.mass, { x: 0, y: 0, z: 0 }, { x: H.inertia, y: H.inertia, z: H.inertia }, { x: 0, y: 0, z: 0, w: 1 }, true);
      // holding torque = 7.5 POLLEN resting against the back wall of the up CELL (Field Guide §12: 7 hold, 8 tip)
      const yl = H.floorY + POLLEN.r, zl = H.cellInner + H.wall / 2 + POLLEN.r;
      const arm = Math.abs(yl * Math.sin(-H.tilt) + zl * Math.cos(H.tilt));
      this.hives.push({ alliance, x, body, theta, stable: Math.sign(theta), tips: 0, T0: 7.5 * POLLEN.m * G * arm });
    }
  }

  /** Before each physics step: the over-centre detent and the rubber stops at ±30°. */
  beforeStep() {
    for (const h of this.hives) {
      const q = h.body.rotation();
      h.theta = 2 * Math.atan2(q.x, q.w);
      const w = h.body.angvel().x;
      // (×cos θ / cos 30°: the balls' lever grows as the HIVE swings up off its stop, so does the hold — 7 resting or
      // dropped in stay, the 8th tips it, whatever the angle)
      let tau = h.T0 * Math.max(-1, Math.min(1, Math.sin(h.theta) / Math.sin((10 * Math.PI) / 180))) * (Math.cos(h.theta) / Math.cos(HIVE.tilt));
      const ex = Math.abs(h.theta) - HIVE.tilt;
      if (ex > 0) {
        const s = Math.sign(h.theta);
        tau += -s * (120 * ex) - (s * w > 0 ? 4 * w : 0.8 * w);
      }
      tau -= 0.015 * w;
      h.body.resetTorques(false);
      h.body.addTorque({ x: tau, y: 0, z: 0 }, true);
    }
  }
  /** After each step: count completed TIPS. */
  afterStep() {
    for (const h of this.hives) {
      const side = Math.sign(h.theta);
      if (side !== h.stable && Math.abs(h.theta) > HIVE.tilt - 0.035) {
        h.stable = side;
        h.tips++;
      }
    }
  }

  /** World centre of a HIVE's up CELL opening (what a turret aims at). */
  upCell(alliance: Alliance) {
    const h = this.hives.find((x) => x.alliance === alliance)!;
    const up = h.theta < 0 ? 1 : -1;
    const z = up * (HIVE.cellInner + HIVE.cellOuter) * 0.5;
    const q = h.body.rotation();
    return new Vector3(0, HIVE.floorY + HIVE.shoulder * 0.6, z).applyQuaternion(new Quaternion(q.x, q.y, q.z, q.w)).add(new Vector3(h.x, HIVE.pivotY, 0));
  }
  /** Top opening of the FLOWER nearest a point. */
  nearestFlower(p: Vector3) {
    let best = FLOWERS[0], bd = Infinity;
    for (const f of FLOWERS) {
      const d = Math.hypot(f.x - p.x, f.z - p.z);
      if (d < bd) (bd = d), (best = f);
    }
    return new Vector3(best.x, FLOWER.topY + 0.05, best.z);
  }
  /** Put both HIVES back as they start a match (red: audience CELL up, blue: rear CELL up), no TIPS counted. */
  reset() {
    for (const h of this.hives) {
      const theta = h.alliance === 'red' ? -HIVE.tilt : HIVE.tilt;
      h.body.setRotation(rot(qAxis(1, 0, 0, theta)), true);
      h.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      h.theta = theta;
      h.stable = Math.sign(theta);
      h.tips = 0;
    }
  }
  /** Is a point inside a HIVE's up CELL? */
  inUpCell(alliance: Alliance, p: Vector3) {
    const h = this.hives.find((x) => x.alliance === alliance)!;
    const q = h.body.rotation();
    const l = p.clone().sub(new Vector3(h.x, HIVE.pivotY, 0)).applyQuaternion(new Quaternion(q.x, q.y, q.z, q.w).invert());
    const up = h.theta < 0 ? 1 : -1;
    return Math.sign(l.z) === up && Math.abs(l.x) < HIVE.halfW && Math.abs(l.z) > HIVE.cellInner && Math.abs(l.z) < HIVE.cellOuter && l.y > HIVE.floorY - 0.01 && l.y < HIVE.floorY + HIVE.peak;
  }
  /** Balls in each FLOWER's scoring volume, bottom → top. */
  inFlower<T extends { p: Vector3 }>(f: (typeof FLOWERS)[number], balls: T[]) {
    return balls.filter((b) => Math.hypot(b.p.x - f.x, b.p.z - f.z) < FLOWER.pipeCircle && b.p.y > FLOWER.lowH && b.p.y < FLOWER.topY + 0.03).sort((a, b) => a.p.y - b.p.y);
  }
  /** Balls in each FLOWER's scoring volume, and in each HIVE's CELLS. */
  score(balls: Vector3[]) {
    const flowers = FLOWERS.map((f) => balls.filter((p) => Math.hypot(p.x - f.x, p.z - f.z) < FLOWER.pipeCircle && p.y > FLOWER.lowH && p.y < FLOWER.topY + 0.03).length);
    const cells = this.hives.map((h) => {
      const q = h.body.rotation();
      const inv = new Quaternion(q.x, q.y, q.z, q.w).invert();
      return balls.filter((p) => {
        const l = p.clone().sub(new Vector3(h.x, HIVE.pivotY, 0)).applyQuaternion(inv);
        return Math.abs(l.x) < HIVE.halfW && Math.abs(l.z) > HIVE.cellInner && Math.abs(l.z) < HIVE.cellOuter && l.y > HIVE.floorY - 0.01 && l.y < HIVE.floorY + HIVE.peak;
      }).length;
    });
    return { flowers, cells, tips: this.hives.map((h) => h.tips) };
  }
  dispose() {
    this.hives = [];
    void this.R;
    void this.world;
  }
}

/** Where game elements start: POLLEN spread over the tiles (clear of the frame and robot start), NECTAR in the up CELLS. */
export function gameLayout(): { kind: 'pollen' | 'nectarRed' | 'nectarBlue'; p: Vector3 }[] {
  const out: { kind: 'pollen' | 'nectarRed' | 'nectarBlue'; p: Vector3 }[] = [];
  const T = 24 * IN;
  // 4 clusters of 4 on the tile corners round the HIVE
  for (const sx of [-1, 1])
    for (const sz of [-1, 1])
      for (const [dx, dz] of [[0, 0], [0.09, 0], [0, 0.09], [0.09, 0.09]]) out.push({ kind: 'pollen', p: new Vector3(sx * 1.5 * T + dx - 0.045, POLLEN.r + 0.01, sz * 1.5 * T + dz - 0.045) });
  // and two short rows each side of the HIVE frame, clear of its legs
  for (const x of [-0.3, 0.3]) for (const z of [-1.0, -0.82, 0.82, 1.0]) out.push({ kind: 'pollen', p: new Vector3(x, POLLEN.r + 0.01, z) });
  for (const h of ['red', 'blue'] as Alliance[]) {
    const x = (h === 'red' ? -1 : 1) * HIVE.centerX;
    const up = h === 'red' ? 1 : -1;
    for (let k = 0; k < 3; k++) out.push({ kind: h === 'red' ? 'nectarRed' : 'nectarBlue', p: new Vector3(x + (k - 1) * 0.1, HIVE.pivotY + 0.2, up * (HIVE.cellInner + 0.15)) });
  }
  return out;
}
