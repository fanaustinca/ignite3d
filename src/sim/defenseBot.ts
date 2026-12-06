// An opposing robot for match practice: an 18" × 18" × 12" box, ~14 kg, that drives to stand between your robot
// and your HIVE (and shadows you as you move). It's a real body: it pushes and gets pushed, and balls bounce off it.
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { Quaternion, Vector3 } from 'three';
import { ELEM, GROUND, grp, ROBOT, type Sim } from './engine';
import { FRAME, HIVE, type Alliance } from './field';

const HALF = (18 * 0.0254) / 2, H = 0.3;

export class DefenseBot {
  body: RAPIER_NS.RigidBody;
  /** the alliance it plays for (the other one) */
  alliance: Alliance;
  speed: number;
  private sim: Sim;

  constructor(sim: Sim, playerAlliance: Alliance, speed = 1.3) {
    this.sim = sim;
    this.alliance = playerAlliance === 'red' ? 'blue' : 'red';
    this.speed = speed;
    const R = sim.R;
    const x = this.alliance === 'red' ? -1.3 : 1.3;
    this.body = sim.world.createRigidBody(
      R.RigidBodyDesc.dynamic().setTranslation(x, H / 2 + 0.01, 0.9).enabledRotations(false, true, false).setLinearDamping(0.5).setAngularDamping(2).setCcdEnabled(true),
    );
    // (its drive holds its speed, so it slides on the tiles like the player's traction model, no floor friction;
    // member of GROUND|ROBOT: the floor, walls, your robot and the balls all meet it)
    sim.world.createCollider(R.ColliderDesc.cuboid(HALF, H / 2, HALF).setMass(14).setFriction(0.05).setFrictionCombineRule(R.CoefficientCombineRule.Min).setRestitution(0.1).setCollisionGroups(grp(GROUND | ROBOT, GROUND | ROBOT | ELEM)), this.body);
  }

  /** Steer toward a spot between the player's robot and the player's HIVE (call before each physics step). */
  update(dt: number) {
    const sim = this.sim;
    const me = this.body.translation();
    const p = sim.com.clone().applyMatrix4(sim.chassisMatrix());
    // the player shoots at their own HIVE: guard the line from them to it, ~0.6 m out in front of them
    const hiveX = (this.alliance === 'red' ? 1 : -1) * HIVE.centerX;
    const goal = new Vector3(hiveX, 0, 0);
    const toGoal = goal.clone().sub(p).setY(0);
    const d = toGoal.length();
    const want = d > 0.01 ? p.clone().addScaledVector(toGoal.normalize(), Math.min(0.6, d * 0.5)) : goal;
    want.y = 0;
    // round the HIVE frame, not into its legs: out to the side of it first, then along, then in
    const FX = FRAME.halfW + HALF + 0.08, FZ = FRAME.halfD + HALF + 0.1;
    const crosses = Math.sign(me.x) !== Math.sign(want.x) && Math.abs(me.x) > 0.05 && Math.abs(want.x) > 0.05;
    if (crosses || (Math.abs(want.x) < FX && Math.abs(want.z) < FZ)) {
      const side = Math.sign(me.z || want.z || 1);
      if (Math.abs(want.x) < FX && Math.abs(want.z) < FZ) want.set(Math.sign(want.x || me.x) * FX, 0, want.z);
      if (crosses) {
        if (Math.abs(me.z) < FZ - 0.02 && Math.abs(me.x) < FX + 0.3) want.set(me.x, 0, side * (FZ + 0.05));
        else if (Math.sign(me.x) !== Math.sign(want.x)) want.set(want.x, 0, side * (FZ + 0.05));
      }
    }
    const to = new Vector3(want.x - me.x, 0, want.z - me.z);
    const dist = to.length();
    const v = this.body.linvel();
    const target = dist > 0.03 ? to.multiplyScalar(Math.min(this.speed, dist * 3) / dist) : new Vector3();
    // limited acceleration (≈ 4 m/s²), like a real drivetrain
    const a = 4 * dt;
    const nv = { x: v.x + Math.max(-a, Math.min(a, target.x - v.x)), y: v.y, z: v.z + Math.max(-a, Math.min(a, target.z - v.z)) };
    this.body.setLinvel(nv, true);
    // face the player
    const q = this.body.rotation();
    const yaw = 2 * Math.atan2(q.y, q.w);
    const face = Math.atan2(p.x - me.x, p.z - me.z);
    const err = Math.atan2(Math.sin(face - yaw), Math.cos(face - yaw));
    this.body.setAngvel({ x: 0, y: Math.max(-3, Math.min(3, err * 4)), z: 0 }, true);
  }
  pose() {
    const t = this.body.translation(), r = this.body.rotation();
    return { p: new Vector3(t.x, t.y, t.z), q: new Quaternion(r.x, r.y, r.z, r.w), half: HALF, h: H };
  }
  dispose() {
    try {
      this.sim.world.removeRigidBody(this.body);
    } catch {
      /* world already freed */
    }
  }
}
