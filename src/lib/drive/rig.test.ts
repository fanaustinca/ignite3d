// Live Test (beta): the rig finds motors -> wheels, and the physics drives / strafes like the real robot.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import type { CatalogPart, PlacedInstance, SnapPoint } from '../../types/cad';
import { BUILTIN_CATALOG, USING_REAL_CATALOG } from '../../data/catalog';
import { buildExampleRobot } from '../example';
import { buildRig } from './rig';
import { loadRapier, Sim } from '../../sim/engine';

const PARTS = 'public/parts';
const real = USING_REAL_CATALOG && existsSync(`${PARTS}/3625-0202-0104-R.json`);
const cat: Record<string, CatalogPart> = {};
if (real)
  for (const p of BUILTIN_CATALOG) {
    const f = `${PARTS}/${p.sku}.json`;
    cat[p.sku] = existsSync(f) ? { ...p, snapPoints: (JSON.parse(readFileSync(f, 'utf8')) as { snapPoints: SnapPoint[] }).snapPoints } : p;
  }

/** Example drivetrain with its wheels swapped for mecanum: `x` = which corners get the Left wheel. */
function mecanumRobot(leftOn: (x: number, z: number) => boolean): PlacedInstance[] {
  return buildExampleRobot(cat).map((i) => (cat[i.sku].category === 'Wheels' ? { ...i, sku: leftOn(i.position[0], i.position[2]) ? '3625-0202-0104' : '3625-0202-0104-R' } : i));
}

async function drive(list: PlacedInstance[], cmd: { fwd?: number; strafe?: number; turn?: number }, sec = 1) {
  const R = await loadRapier();
  const rig = buildRig(list, cat);
  const sim = new Sim(R, rig, cat, () => null);
  for (let i = 0; i < 60; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
  const p0 = sim.chassis.translation();
  const start = { x: p0.x, z: p0.z };
  for (let i = 0; i < sec * 120; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {}, ...cmd }, 1 / 120);
  const p = sim.chassis.translation(), q = sim.chassis.rotation();
  const { fwd, right } = sim.frontAxes();
  const d = { x: p.x - start.x, z: p.z - start.z };
  const out = { rig, along: d.x * fwd.x + d.z * fwd.z, side: d.x * right.x + d.z * right.z, yawDeg: (2 * Math.atan2(q.y, q.w) * 180) / Math.PI, vmax: sim.vmax };
  sim.dispose();
  return out;
}

describe.skipIf(!real)('Live Test rig + physics', () => {
  it('example drivetrain: 4 motors each drive a floor wheel; tank drive goes straight and cannot strafe', async () => {
    const list = buildExampleRobot(cat);
    const rig = buildRig(list, cat);
    expect(rig.drive.kind).toBe('tank');
    expect(rig.drive.motors).toBe(4);
    expect(rig.actuators.every((a) => a.role === 'drive')).toBe(true);
    const f = await drive(list, { fwd: 1 });
    expect(f.along).toBeGreaterThan(0.6);
    expect(Math.abs(f.side)).toBeLessThan(0.05);
    expect(Math.abs(f.yawDeg)).toBeLessThan(3);
    const s = await drive(list, { strafe: 1 });
    expect(Math.abs(s.side)).toBeLessThan(0.05);
    const t = await drive(list, { turn: 1 }, 0.5);
    expect(Math.abs(t.yawDeg)).toBeGreaterThan(30);
  });

  it('mecanum: Left wheels front-left + back-right (X from above) strafe AND turn; the other diagonal cannot turn', async () => {
    const rig0 = buildRig(mecanumRobot(() => true), cat);
    expect(rig0.drive.kind).toBe('mecanum');
    expect(rig0.notes.some((n) => /same hand/.test(n))).toBe(true);
    // forward is +X here (axles along Z, no intake): left = −Z, so front-left / back-right have sign(x)·sign(z) = −1
    const correct = mecanumRobot((x, z) => Math.sign(x) * Math.sign(z) === -1);
    const wrong = mecanumRobot((x, z) => Math.sign(x) * Math.sign(z) === 1);
    const s = await drive(correct, { strafe: 1 });
    expect(Math.abs(s.side)).toBeGreaterThan(0.4);
    expect(Math.abs(s.along)).toBeLessThan(0.1);
    expect(Math.abs(s.yawDeg)).toBeLessThan(5);
    const f = await drive(correct, { fwd: 1 });
    expect(f.along).toBeGreaterThan(0.5);
    const tGood = await drive(correct, { turn: 1 }, 0.5);
    const tBad = await drive(wrong, { turn: 1 }, 0.5);
    expect(Math.abs(tGood.yawDeg)).toBeGreaterThan(40);
    expect(Math.abs(tBad.yawDeg)).toBeLessThan(Math.abs(tGood.yawDeg) / 2); // a rectangular frame keeps a little turning authority
  });
});

describe.skipIf(!real)('Live Test notes', () => {
  it('warns when mecanum wheels are on the wrong corners', () => {
    const wrong = buildRig(mecanumRobot((x, z) => Math.sign(x) * Math.sign(z) === 1), cat);
    const right = buildRig(mecanumRobot((x, z) => Math.sign(x) * Math.sign(z) === -1), cat);
    expect(wrong.notes.some((n) => /look swapped/.test(n))).toBe(true);
    expect(right.notes.some((n) => /look swapped|same hand/.test(n))).toBe(false);
  });
});

describe.skipIf(!real)('Live Test intake', () => {
  it('a motor-driven gecko wheel at the front is an intake: "in" pulls a POLLEN toward the robot, "out" pushes it away', async () => {
    const { Quaternion, Vector3, Box3 } = await import('three');
    const { instanceMatrix, v3 } = await import('../snap');
    const base = buildExampleRobot(cat);
    const box = new Box3();
    for (const i of base) box.union(new Box3(v3(cat[i.sku].bounds![0]), v3(cat[i.sku].bounds![1])).applyMatrix4(instanceMatrix(i)));
    const xf = box.max.x + 45;
    const mq = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2); // motor shaft +Y -> world −Z
    const wq = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2); // wheel axle X -> world −Z
    // a real intake: the soft wheel sits one ball-diameter up and pinches the ball against the tiles
    const y = buildRig(base, cat).groundY + 85;
    const list: PlacedInstance[] = [
      ...base,
      { instanceId: 'IM', sku: '5203-2402-0019', position: [xf, y, 20], quaternion: [mq.x, mq.y, mq.z, mq.w], hidden: false, ghosted: false },
      { instanceId: 'IW', sku: '3613-4008-0048', position: [xf, y, 20 - 22], quaternion: [wq.x, wq.y, wq.z, wq.w], hidden: false, ghosted: false },
    ];
    const rig = buildRig(list, cat);
    const intake = rig.actuators.find((a) => a.instanceId === 'IM')!;
    expect(intake.role).toBe('spinner');
    expect(intake.label).toMatch(/Intake/);
    const R = await loadRapier();
    const run = async (dir: number) => {
      const sim = new Sim(R, rig, cat, () => null);
      for (let i = 0; i < 60; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
      // a POLLEN 8 cm ahead of the wheel (beside the motor face: the ball is wider than the 24 mm wheel);
      // drive slowly into it with the intake running
      const roller = () => sim.rollers[0].c.clone().applyMatrix4(sim.moving.get(sim.rollers[0].body)!.world);
      const c0 = roller();
      const el = sim.addElement('pollen', new Vector3(c0.x + 0.08, 0.0356, c0.z - 0.02));
      for (let i = 0; i < 240; i++) sim.step({ fwd: 0.12, strafe: 0, turn: 0, act: { [intake.id]: dir * (sim.inSign[intake.id] ?? 1) } }, 1 / 120);
      const rel = el.body.translation().x - roller().x; // < 0: the ball went under the wheel, into the robot
      sim.dispose();
      return rel;
    };
    const dIn = await run(1);
    const dOut = await run(-1);
    expect(dIn, `in ${dIn} out ${dOut}`).toBeLessThan(-0.02);
    expect(dOut, `in ${dIn} out ${dOut}`).toBeGreaterThan(0.03);
  });
});

describe.skipIf(!real)('Live Test arm', () => {
  it('a beam bolted to a hub on a motor is an arm: it turns while commanded and holds when released', async () => {
    const { Quaternion, Vector3, Box3, Matrix4 } = await import('three');
    const { instanceMatrix, v3 } = await import('../snap');
    const base = buildExampleRobot(cat);
    const box = new Box3();
    for (const i of base) box.union(new Box3(v3(cat[i.sku].bounds![0]), v3(cat[i.sku].bounds![1])).applyMatrix4(instanceMatrix(i)));
    const x0 = 0, y0 = box.max.y + 30, z0 = box.max.z + 5; // motor face, shaft pointing +Z (out the side)
    const q = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2); // +Y -> +Z
    const bq = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(new Vector3(0, 1, 0), new Vector3(0, 0, 1), new Vector3(1, 0, 0)));
    const list: PlacedInstance[] = [
      ...base,
      { instanceId: 'AM', sku: '5203-2402-0019', position: [x0, y0, z0], quaternion: [q.x, q.y, q.z, q.w], hidden: false, ghosted: false },
      { instanceId: 'AH', sku: '1309-0016-4008', position: [x0, y0, z0 + 7], quaternion: [q.x, q.y, q.z, q.w], hidden: false, ghosted: false },
      { instanceId: 'AB', sku: '1102-0013-0104', position: [x0 + 8, y0 + 40, z0 + 12], quaternion: [bq.x, bq.y, bq.z, bq.w], hidden: false, ghosted: false },
    ];
    const rig = buildRig(list, cat);
    const arm = rig.actuators.find((a) => a.instanceId === 'AM')!;
    expect(arm.role).toBe('arm');
    const armBody = rig.bodies.find((b) => b.parts.some((p) => p.instanceId === 'AB'))!;
    expect(armBody.parts.some((p) => p.instanceId === 'AH')).toBe(true); // hub + beam turn together
    const R = await loadRapier();
    const sim = new Sim(R, rig, cat, () => null);
    for (let i = 0; i < 30; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: { [arm.id]: 0.5 } }, 1 / 120);
    const a1 = sim.telemetry().angles[arm.id];
    expect(Math.abs(a1)).toBeGreaterThan(20); // 312 RPM at half power for 0.25 s ≈ 230°
    for (let i = 0; i < 60; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
    expect(sim.telemetry().angles[arm.id]).toBeCloseTo(a1, 3);
    sim.dispose();
  });
});

describe('gear / sprocket names', () => {
  it('reads tooth counts, module and pitch radius', async () => {
    const { toothInfo, plausibleMesh } = await import('./partInfo');
    const g = (name: string) => toothInfo({ sku: 'x', name, category: 'Motion', massGrams: 1, priceUsd: 1, snapPoints: [] } as unknown as CatalogPart)!;
    const a = g('60 Tooth Hub-Mount Gear (MOD 0.8, 8mm Thick Acetal)');
    expect(a.kind).toBe('gear');
    expect(a.r).toBeCloseTo(24, 6);
    const b = g('2301 Series Steel, MOD 0.8 Pinion Gear (8mm REX Bore, 20 Tooth)');
    expect(b.r).toBeCloseTo(8, 6);
    expect(plausibleMesh(a, b, 32, true)).toBe(true);
    expect(plausibleMesh(a, b, 40, true)).toBe(false);
    const s = g('8mm Pitch Acetal Hub-Mount Sprocket (14mm Bore, 24 Tooth)');
    expect(s.kind).toBe('sprocket');
    expect(s.r).toBeGreaterThan(30);
    expect(toothInfo({ sku: 'y', name: '5203 Series Yellow Jacket Planetary Gear Motor (19.2:1 Ratio, 312 RPM)', category: 'Motors & Servos', massGrams: 1, priceUsd: 1, snapPoints: [] } as unknown as CatalogPart)).toBeNull();
  });
});

describe.skipIf(!real)('Live Test gears', () => {
  it('a 20T pinion on a motor drives a 40T gear on a shaft in a bearing at half speed, the other way round', async () => {
    const { Quaternion, Vector3 } = await import('three');
    const q = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2); // part +Y -> world +Z
    const Q: [number, number, number, number] = [q.x, q.y, q.z, q.w];
    const I = (instanceId: string, sku: string, position: [number, number, number]): PlacedInstance => ({ instanceId, sku, position, quaternion: Q, hidden: false, ghosted: false });
    const list = [
      ...buildExampleRobot(cat),
      I('GM', '5203-2402-0019', [0, 300, 0]),
      I('GP', '2303-4008-0020', [0, 300, 10]),
      I('GG', '2303-4008-0040', [24, 300, 10]),
      I('GS', '2106-4008-0320', [24, 300, 10]),
      I('GB', '1611-0514-4008', [24, 300, -2]),
    ];
    const rig = buildRig(list, cat);
    const bodyOf = (id: string) => rig.bodies.find((b) => b.parts.some((p) => p.instanceId === id))!;
    const motor = rig.actuators.find((a) => a.instanceId === 'GM')!;
    expect(bodyOf('GP').id).toBe(motor.body);
    expect(bodyOf('GG').id).toBe(bodyOf('GS').id); // gear locked on its shaft
    expect(bodyOf('GS').axis).toBeTruthy(); // shaft turns in the bearing
    expect(rig.couplings.some((c) => c.kind === 'gear')).toBe(true);
    const drive = bodyOf('GG').drive!;
    expect(drive.actuator).toBe(motor.id);
    // world angular velocities: ω_gear = −½ ω_pinion
    const wP = bodyOf('GP').axis!.clone().multiplyScalar(1);
    const wG = bodyOf('GG').axis!.clone().multiplyScalar(drive.ratio);
    expect(wG.dot(wP)).toBeCloseTo(-0.5, 6);
  });
});

describe.skipIf(!real)('Live Test surgical tubing', () => {
  it('a tubing roller on the intake shaft turns with it and grabs like a (very soft) intake roller', async () => {
    const { Quaternion, Vector3 } = await import('three');
    const { tubingPart, tubingSku } = await import('../tubing');
    const mod = await mechModule([0, 200, 0]);
    const shaft = mod.list.find((i) => /REX Shaft/i.test(cat[i.sku]?.name ?? '') && mod.list.indexOf(i) < mod.list.indexOf(mod.transfer.motor))!;
    const sku = tubingSku({ count: 6, id: 3.18, od: 6.35, duro: 35, length: 70 });
    const catT = { ...cat, [sku]: tubingPart(sku)! };
    const axis = new Vector3(0, 1, 0).applyQuaternion(new Quaternion(...shaft.quaternion));
    const q = new Quaternion().setFromUnitVectors(new Vector3(1, 0, 0), axis);
    // on the far end of the shaft, past the sprocket
    const pos = new Vector3(...shaft.position).addScaledVector(axis, (cat[shaft.sku].bounds![1][1] ?? 40) - 8);
    const T: PlacedInstance = { instanceId: 'TUBE', sku, position: pos.toArray() as [number, number, number], quaternion: [q.x, q.y, q.z, q.w], hidden: false, ghosted: false };
    const rig = buildRig([...mod.list, T], catT);
    const body = rig.bodies.find((b) => b.parts.some((p) => p.instanceId === 'TUBE'))!;
    expect(body.axis).toBeTruthy();
    expect(body.parts.some((p) => p.instanceId === mod.intake.wheel.instanceId)).toBe(true);
    const r = body.rollers.find((x) => x.instanceId === 'TUBE')!;
    expect(r.radius).toBeGreaterThan(60);
    expect(r.squish).toBeGreaterThan(30);
    expect(rig.actuators.find((a) => a.instanceId === mod.intake.motor.instanceId)!.label).toBe('Intake');
  });
});

// ---------------------------------------------------------------- StarterBot-style swinging intake (user report)
describe.skipIf(!real)('Live Test intake on a swinging frame', () => {
  it('a geared intake whose motor rides on a free-pivoting frame is an intake, not an arm (gears touching the plate)', async () => {
    const { Quaternion, Vector3 } = await import('three');
    const { mateTransform, worldSnaps, snapUp } = await import('../snap');
    let n = 0;
    const mk = (sku: string, t: { position: InstanceType<typeof Vector3>; quaternion: InstanceType<typeof Quaternion> }, id?: string): PlacedInstance => ({ instanceId: id ?? `P${n++}-${sku}`, sku, position: t.position.toArray() as [number, number, number], quaternion: [t.quaternion.x, t.quaternion.y, t.quaternion.z, t.quaternion.w], hidden: false, ghosted: false });
    const origin: [number, number, number] = [0, 260, 0];
    const C = mk('1120-0013-0336', { position: new Vector3(...origin), quaternion: new Quaternion() }, 'FRAME');
    const cs = worldSnaps(C, cat[C.sku]);
    const cc = new Vector3(...origin);
    const face = cs.filter((s) => s.snap.type === 'bearing_14mm' && !s.snap.male && Math.abs(s.normal.y) < 0.1 && s.pos.clone().sub(cc).dot(s.normal) > 10);
    const n0 = face[0].normal.clone();
    const holes = face.filter((s) => s.normal.dot(n0) > 0.99).sort((a, b) => a.pos.x + a.pos.z - (b.pos.x + b.pos.z));
    const inner = (s: (typeof holes)[0]) => cs.find((t) => t.snap.holeId === s.snap.holeId && t.normal.dot(n0) < -0.99)!;
    const [S1, S2] = [holes[0], holes[1]];
    const Sp = holes[holes.length - 1];
    expect(S1.pos.distanceTo(S2.pos)).toBeCloseTo(24, 3); // 20T + 40T MOD 0.8 mesh at one hole pitch
    const list: PlacedInstance[] = [...buildExampleRobot(cat), C];
    const onto = (sku: string, pick: (s: SnapPoint) => boolean, target: { pos: InstanceType<typeof Vector3>; normal: InstanceType<typeof Vector3> }, id?: string) => {
      const inst = mk(sku, mateTransform(cat[sku].snapPoints.find(pick)!, { ...target, up: snapUp(S1.snap) }), id);
      list.push(inst);
      return inst;
    };
    const outerRex = (inst: PlacedInstance) => worldSnaps(inst, cat[inst.sku]).filter((s) => s.snap.type === 'rex_8mm' && !s.snap.male && s.normal.dot(n0) > 0.99).sort((a, b) => b.pos.dot(n0) - a.pos.dot(n0))[0];
    const shaftAlong = (at: InstanceType<typeof Vector3>, id: string) => {
      const sh = '2106-4008-0800';
      const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), n0);
      list.push(mk(sh, { position: at.clone().addScaledVector(n0, 30), quaternion: q }, id));
    };
    // roller: bearing pressed in from the inside, 40T gear against the OUTSIDE face of the plate, gecko wheel beyond it
    onto('1611-0514-4008', (s) => s.type === 'bearing_14mm' && !!s.male, { pos: inner(S1).pos, normal: inner(S1).normal }, 'BEARING');
    const G = onto('2303-4008-0040', (s) => s.type === 'rex_8mm', { pos: S1.pos, normal: S1.normal }, 'GEAR');
    onto('3613-4008-0048', (s) => s.type === 'rex_8mm', { pos: outerRex(G).pos, normal: outerRex(G).normal }, 'WHEEL');
    shaftAlong(S1.pos, 'ROLLERSHAFT');
    // motor inside the frame, output through the next hole, 20T pinion against the outside face
    const ms = cat['5203-2402-0019'].snapPoints.find((s) => s.male && s.type === 'rex_8mm')!;
    list.push(mk('5203-2402-0019', mateTransform(ms, { pos: inner(S2).pos, normal: n0.clone().negate(), up: new Vector3(0, 1, 0) }), 'MOTOR'));
    onto('2303-4008-0020', (s) => s.type === 'rex_8mm', { pos: S2.pos, normal: S2.normal }, 'PINION');
    // pivot: a hub on the frame's far hole, a shaft through it, turning in a bearing (the frame swings freely)
    const H = onto('1309-0016-4008', (s) => s.type === 'rex_8mm', { pos: Sp.pos, normal: Sp.normal }, 'PIVOTHUB');
    onto('1611-0514-4008', (s) => s.type === 'rex_8mm' && !s.male, { pos: outerRex(H).pos, normal: outerRex(H).normal }, 'PIVOTBEARING');
    shaftAlong(Sp.pos, 'PIVOTSHAFT');

    const rig = buildRig(list, cat);
    const bodyOf = (id: string) => rig.bodies.find((b) => b.parts.some((p) => p.instanceId === id))!;
    const motor = rig.actuators.find((a) => a.instanceId === 'MOTOR')!;
    expect(bodyOf('FRAME').axis, 'the frame swings on its pivot').toBeTruthy();
    expect(bodyOf('FRAME').parts.some((p) => p.instanceId === 'MOTOR')).toBe(true); // motor rides on the frame
    expect(bodyOf('GEAR').id, 'gear turns with the roller, not welded to the plate it touches').toBe(bodyOf('WHEEL').id);
    expect(bodyOf('GEAR').id).not.toBe(bodyOf('FRAME').id);
    expect(bodyOf('PINION').id).toBe(motor.body);
    expect(motor.role, rig.notes.join(' | ')).toBe('spinner');
    expect(motor.label).toBe('Intake');
    expect(bodyOf('WHEEL').drive?.actuator).toBe(motor.id);
    expect(Math.abs(bodyOf('WHEEL').drive!.ratio)).toBeCloseTo(0.5, 3);
    // the sim spins the roller and leaves the frame where it is
    const R = await loadRapier();
    const sim = new Sim(R, rig, cat, () => null);
    for (let i = 0; i < 60; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: { [motor.id]: 1 } }, 1 / 120);
    expect(Math.abs(sim.moving.get(bodyOf('WHEEL').id)!.angle)).toBeGreaterThan(5); // roller spun (rad)
    const frame = sim.moving.get(bodyOf('FRAME').id);
    expect(frame ? Math.abs(frame.angle) : 0).toBeLessThan(1e-6); // the frame didn't swing like an arm
    sim.dispose();
  });
});

// ---------------------------------------------------------------- realistic intake / transfer module
async function mechModule(origin: [number, number, number]) {
  const { Quaternion, Vector3 } = await import('three');
  const { mateTransform, worldSnaps, v3, snapUp } = await import('../snap');
  const { chainInstance, sprocketOf } = await import('../chain');
  let n = 0;
  const mk = (sku: string, position: number[], q: { x: number; y: number; z: number; w: number }): PlacedInstance => ({ instanceId: `M${n++}-${sku}`, sku, position: position as [number, number, number], quaternion: [q.x, q.y, q.z, q.w], hidden: false, ghosted: false });
  const C = mk('1120-0013-0336', origin, new Quaternion());
  const cs = worldSnaps(C, cat[C.sku]);
  const cc = new Vector3(...origin);
  // outward-facing 14 mm bores on one horizontal-normal face, ordered along the channel
  const face = cs.filter((s) => s.snap.type === 'bearing_14mm' && !s.snap.male && Math.abs(s.normal.y) < 0.1 && s.pos.clone().sub(cc).dot(s.normal) > 10);
  const n0 = face[0].normal.clone();
  const holes = face.filter((s) => s.normal.dot(n0) > 0.99).sort((a, b) => a.pos.x + a.pos.z - (b.pos.x + b.pos.z));
  const S1 = holes[0], S2 = holes.find((h) => h.pos.distanceTo(S1.pos) > 100)!;
  const list: PlacedInstance[] = [C];
  const onto = (sku: string, pick: (s: SnapPoint) => boolean, target: { pos: InstanceType<typeof Vector3>; normal: InstanceType<typeof Vector3>; up: InstanceType<typeof Vector3> }) => {
    const ghost = cat[sku].snapPoints.find(pick)!;
    const t = mateTransform(ghost, target);
    const inst = mk(sku, t.position.toArray(), t.quaternion);
    list.push(inst);
    return inst;
  };
  const outer = (inst: PlacedInstance, type: string, dir: InstanceType<typeof Vector3>) =>
    worldSnaps(inst, cat[inst.sku]).filter((s) => s.snap.type === type && !s.snap.male && s.normal.dot(dir) > 0.99).sort((a, b) => b.pos.dot(dir) - a.pos.dot(dir))[0];
  const roller = (S: (typeof holes)[0]) => {
    const up = snapUp(S.snap);
    const B = onto('1611-0514-4008', (s) => s.type === 'bearing_14mm' && !!s.male, { pos: S.pos, normal: S.normal, up });
    const b0 = outer(B, 'rex_8mm', n0);
    const W1 = onto('3613-4008-0048', (s) => s.type === 'rex_8mm', { pos: b0.pos, normal: b0.normal, up });
    const w1 = outer(W1, 'rex_8mm', n0);
    const W2 = onto('3613-4008-0048', (s) => s.type === 'rex_8mm', { pos: w1.pos, normal: w1.normal, up });
    const w2 = outer(W2, 'rex_8mm', n0);
    const SP = onto('3307-4008-0010', (s) => s.type === 'rex_8mm', { pos: w2.pos, normal: w2.normal, up });
    // REX shaft along the axis, from inside the channel wall out past the sprocket
    const sh = cat['2101-0008-0100'] ? '2101-0008-0100' : Object.keys(cat).find((k) => /8mm REX Shaft/i.test(cat[k].name) && (cat[k].bounds?.[1][1] ?? 0) - (cat[k].bounds?.[0][1] ?? 0) > 70)!;
    const sb = cat[sh].bounds!;
    const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), n0);
    list.push(mk(sh, S.pos.clone().addScaledVector(n0, -6 - sb[0][1]).toArray(), q));
    // motor 90 mm above, output along n0, with a sprocket in line with the roller's
    const sp1 = sprocketOf(SP, cat[SP.sku])!;
    const yUp = new Vector3(0, 1, 0);
    const ms = cat['5203-2402-0019'].snapPoints.find((s) => s.male && s.type === 'rex_8mm')!;
    const mt = mateTransform(ms, { pos: S.pos.clone().addScaledVector(yUp, 90), normal: n0.clone().negate(), up: yUp });
    const M = mk('5203-2402-0019', mt.position.toArray(), mt.quaternion);
    const mOut = worldSnaps(M, cat[M.sku]).find((s) => s.snap.male && s.snap.type === 'rex_8mm')!;
    const ss = cat['3307-4008-0010'].snapPoints.find((s) => s.type === 'rex_8mm' && v3(s.normal).dot(new Vector3(0, 1, 0)) < 0) ?? cat['3307-4008-0010'].snapPoints.find((s) => s.type === 'rex_8mm')!;
    const st = mateTransform(ss, { pos: mOut.pos, normal: mOut.normal, up: yUp });
    const SP2 = mk('3307-4008-0010', st.position.toArray(), st.quaternion);
    // slide motor + sprocket along the axis so the two sprockets are in line
    const d = sprocketOf(SP2, cat[SP2.sku])!.c.clone().sub(sp1.c).dot(n0);
    for (const i of [M, SP2]) i.position = new Vector3(...i.position).addScaledVector(n0, -d).toArray() as [number, number, number];
    list.push(M, SP2);
    list.push(chainInstance(sp1, sprocketOf(SP2, cat[SP2.sku])!, '3309-0108-0050', `chain-${n++}`));
    return { motor: M, wheel: W1, bearing: B };
  };
  const intake = roller(S1);
  const transfer = roller(S2);
  return { list, intake, transfer, channel: C };
}

describe.skipIf(!real)('Live Test intake + transfer (bearings, chains, no drivetrain)', () => {
  it('wheels stacked against a bearing turn in it; both chain-driven motors are spinners, with or without a drivetrain', async () => {
    const mod = await mechModule([0, 200, 0]);
    for (const list of [mod.list, [...buildExampleRobot(cat), ...(await mechModule([0, 120, 0])).list]]) {
      const rig = buildRig(list, cat);
      const bodyOf = (id: string) => rig.bodies.find((b) => b.parts.some((p) => p.instanceId === id))!;
      const ids = list === mod.list ? mod : null;
      const motors = rig.actuators.filter((a) => /M\d+-5203/.test(a.instanceId));
      expect(motors.length).toBe(2);
      for (const m of motors) expect(m.role, rig.notes.join(' | ')).toBe('spinner');
      expect(rig.chains.length).toBe(2);
      expect(rig.couplings.filter((c) => c.kind === 'chain').length).toBe(2);
      if (ids) {
        const w = bodyOf(ids.intake.wheel.instanceId);
        expect(w.parts.some((p) => p.instanceId === ids.channel.instanceId)).toBe(false); // not welded to the frame
        expect(w.axis).toBeTruthy();
        expect(w.drive?.actuator).toBe(rig.actuators.find((a) => a.instanceId === ids.intake.motor.instanceId)!.id);
        expect(Math.abs(w.drive!.ratio)).toBeCloseTo(1, 3);
        expect(rig.drive.motors).toBe(0);
        // the sim runs them with no drivetrain at all
        const R = await loadRapier();
        const sim = new Sim(R, rig, cat, () => null);
        const a = rig.actuators.find((x) => x.instanceId === ids.intake.motor.instanceId)!;
        for (let i = 0; i < 60; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: { [a.id]: 1 } }, 1 / 120);
        expect(Math.abs(sim.moving.get(w.id)!.angle)).toBeGreaterThan(5);
        sim.dispose();
      } else expect(rig.drive.motors).toBe(4);
    }
  });

  it('chain packs in the BOM, chain survives a share link', async () => {
    const mod = await mechModule([0, 200, 0]);
    const { bomRows } = await import('../../export/files');
    const { encodeBuild, decodeBuild } = await import('../share');
    const { resolveChains } = await import('../chain');
    const rows = bomRows(mod.list, cat);
    const ch = rows.find((r) => r.sku === '3309-0108-0050')!;
    const used = Number(/(\d+) links used/.exec(ch.name)![1]);
    expect(ch.qty).toBe(Math.ceil(used / 50));
    expect(ch.name).toMatch(/links used/);
    const back = decodeBuild(encodeBuild(mod.list))!;
    const rc = resolveChains(back, cat);
    expect(rc.length).toBe(2);
    expect(rc.every((r) => r.resolved && r.resolved.links >= 26 && r.resolved.links % 2 === 0)).toBe(true);
  });
});

describe('chain geometry', () => {
  it('loop length and link points follow the sprockets', async () => {
    const { loopLength, chainLinks } = await import('../chain');
    expect(loopLength(100, 20, 20)).toBeCloseTo(200 + 2 * Math.PI * 20, 6);
    const pts = chainLinks({ r: 30 }, { r: 15 }, 120, 40);
    // every point sits on the pitch line: on a circle or the tangent runs
    for (const { p } of pts) {
      const dA = Math.hypot(p.x + 60, p.z), dB = Math.hypot(p.x - 60, p.z);
      expect(Math.min(Math.abs(dA - 30), Math.abs(dB - 15), p.x > -60 && p.x < 60 ? 0 : 1)).toBeLessThan(0.01);
    }
  });
});

describe.skipIf(!real)('Live Test miter gears', () => {
  it('two miter gears at right angles turn opposite ways about axes pointing out from the apex', async () => {
    const { Vector3 } = await import('three');
    const { mateTransform, worldSnaps } = await import('../snap');
    const { spinAxisLocal, toothCentreLocal } = await import('./partInfo');
    const { instanceMatrix, q4 } = await import('../snap');
    const G = '2317-4008-0024';
    const ms = cat['5203-2402-0019'].snapPoints.find((s) => s.male && s.type === 'rex_8mm')!;
    const motorAt = (id: string, pos: InstanceType<typeof Vector3>, dir: InstanceType<typeof Vector3>): PlacedInstance[] => {
      const up = Math.abs(dir.y) > 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
      const t = mateTransform(ms, { pos, normal: dir.clone().negate(), up });
      const M: PlacedInstance = { instanceId: id, sku: '5203-2402-0019', position: t.position.toArray() as [number, number, number], quaternion: t.quaternion.toArray() as [number, number, number, number], hidden: false, ghosted: false };
      const out = worldSnaps(M, cat[M.sku]).find((s) => s.snap.male)!;
      const gs = cat[G].snapPoints.find((s) => s.type === 'rex_8mm')!;
      const g = mateTransform(gs, { pos: out.pos, normal: out.normal, up });
      return [M, { instanceId: id + 'G', sku: G, position: g.position.toArray() as [number, number, number], quaternion: g.quaternion.toArray() as [number, number, number, number], hidden: false, ghosted: false }];
    };
    const centre = (i: PlacedInstance) => {
      const ax = spinAxisLocal(cat[i.sku]);
      return { c: toothCentreLocal(cat[i.sku], ax).applyMatrix4(instanceMatrix(i)), d: ax.applyQuaternion(q4(i.quaternion)).normalize() };
    };
    // gear A on a motor pointing −Z (toward the apex), gear B on a motor pointing −X; place B so its axis runs through
    // the apex = A's centre − r·dir and its teeth sit r out along +X
    const A = motorAt('MA', new Vector3(0, 300, 60), new Vector3(0, 0, -1));
    const a = centre(A[1]);
    const r = 9.6;
    const apex = a.c.clone().add(new Vector3(0, 0, -r));
    const B = motorAt('MB', new Vector3(60, 300, apex.z), new Vector3(-1, 0, 0));
    const b = centre(B[1]);
    const shift = apex.clone().add(new Vector3(r, 0, 0)).sub(b.c);
    for (const i of B) i.position = new Vector3(...i.position).add(shift).toArray() as [number, number, number];
    const rig = buildRig([...buildExampleRobot(cat), ...A, ...B], cat);
    const c = rig.couplings.find((x) => x.kind === 'miter');
    expect(c, rig.notes.join(' | ')).toBeTruthy();
    const bodyA = rig.bodies.find((x) => x.parts.some((p) => p.instanceId === 'MAG'))!;
    const bodyB = rig.bodies.find((x) => x.parts.some((p) => p.instanceId === 'MBG'))!;
    const wA = bodyA.axis!.clone().multiplyScalar(bodyA.drive!.ratio);
    const wB = bodyB.axis!.clone().multiplyScalar(bodyB.drive!.ratio * (bodyB.drive!.actuator === bodyA.drive!.actuator ? 1 : NaN));
    // outward axes: A's gear is at +Z of the apex, B's at +X
    expect(wB.dot(new Vector3(1, 0, 0))).toBeCloseTo(-wA.dot(new Vector3(0, 0, 1)), 3);
  });
});

describe.skipIf(!real)('Live Test hard stops + mechanism sync', () => {
  it('an arm stops at a stopper on the frame instead of swinging through it, and can move back off it', async () => {
    const { Quaternion, Vector3, Box3, Matrix4 } = await import('three');
    const { instanceMatrix, v3 } = await import('../snap');
    const base = buildExampleRobot(cat);
    const box = new Box3();
    for (const i of base) box.union(new Box3(v3(cat[i.sku].bounds![0]), v3(cat[i.sku].bounds![1])).applyMatrix4(instanceMatrix(i)));
    const x0 = 0, y0 = box.max.y + 30, z0 = box.max.z + 5;
    const q = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2);
    const bq = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(new Vector3(0, 1, 0), new Vector3(0, 0, 1), new Vector3(1, 0, 0)));
    const I = (instanceId: string, sku: string, position: number[], qq: { x: number; y: number; z: number; w: number }): PlacedInstance => ({ instanceId, sku, position: position as [number, number, number], quaternion: [qq.x, qq.y, qq.z, qq.w], hidden: false, ghosted: false });
    const list = [
      ...base,
      I('AM', '5203-2402-0019', [x0, y0, z0], q),
      I('AH', '1309-0016-4008', [x0, y0, z0 + 7], q),
      I('AB', '1102-0013-0104', [x0 + 8, y0 + 40, z0 + 12], bq),
    ];
    const meshFromBounds = (p: CatalogPart) => {
      const b = p.bounds;
      if (!b) return null;
      const [x0_, y0_, z0_] = b[0], [x1, y1, z1] = b[1];
      const v = [[x0_, y0_, z0_], [x1, y0_, z0_], [x1, y1, z0_], [x0_, y1, z0_], [x0_, y0_, z1], [x1, y0_, z1], [x1, y1, z1], [x0_, y1, z1]];
      const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [2, 3, 7], [2, 7, 6], [1, 2, 6], [1, 6, 5], [0, 4, 7], [0, 7, 3]];
      return { triangles: new Float32Array(f.flatMap((t) => t.flatMap((k) => v[k]))) };
    };
    const R = await loadRapier();
    const sweep = async (withStop: boolean) => {
      const l = [...list];
      // a stopper block on the frame, 60° round from the arm at rest (beam points +Y; turning about +Z)
      const arm = buildRig(l, cat);
      const a0 = arm.actuators.find((a) => a.instanceId === 'AM')!;
      if (withStop) {
        const ang = Math.PI / 3;
        const p = new Vector3(-Math.sin(ang) * 70, Math.cos(ang) * 70, 12).add(new Vector3(x0, y0, z0));
        l.push(I('STOP', '1602-0032-0004', [p.x, p.y, p.z], new Quaternion()));
      }
      const rig = buildRig(l, cat);
      const a = rig.actuators.find((x) => x.instanceId === 'AM')!;
      expect(a.role).toBe(a0.role);
      const sim = new Sim(R, rig, cat, meshFromBounds);
      let max = 0;
      // turn both ways; find how far it gets
      for (const dir of [1, -1]) {
        sim.resetRobot();
        for (let i = 0; i < 120; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: { [a.id]: 0.4 * dir } }, 1 / 120);
        max = Math.max(max, Math.abs(sim.telemetry().angles[a.id]));
      }
      const t = sim.telemetry();
      sim.dispose();
      return { max, t };
    };
    const free = await sweep(false);
    const stopped = await sweep(true);
    expect(free.max).toBeGreaterThan(120);
    expect(stopped.max, `free ${free.max} stopped ${stopped.max}`).toBeLessThan(free.max * 0.75);
  });

  it('mechanisms stay exactly where they are on the chassis while it accelerates and brakes', async () => {
    const { Matrix4, Vector3 } = await import('three');
    const list = [...buildExampleRobot(cat), ...(await mechModule([0, 120, 0])).list];
    const rig = buildRig(list, cat);
    const R = await loadRapier();
    const sim = new Sim(R, rig, cat, () => null);
    let worst = 0;
    for (let i = 0; i < 240; i++) {
      sim.step({ fwd: i < 120 ? 1 : -1, strafe: 0, turn: 0, act: {} }, 1 / 120);
      const inv = sim.chassisMatrix().invert();
      for (const m of sim.moving.values()) {
        // the joint pivot never moves relative to the chassis
        const p = m.pivot.clone().applyMatrix4(new Matrix4().multiplyMatrices(inv, m.world));
        worst = Math.max(worst, p.distanceTo(m.pivot));
      }
    }
    sim.dispose();
    expect(worst).toBeLessThan(1e-5);
    void Vector3;
  });
});
