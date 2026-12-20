// Live Test (beta): the rig finds motors -> wheels, and the physics drives / strafes like the real robot.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import type { CatalogPart, PlacedInstance, SnapPoint } from '../../types/cad';
import { BUILTIN_CATALOG, USING_REAL_CATALOG } from '../../data/catalog';
import { buildExampleRobot } from '../example';
import { planJointFasteners } from '../../store/useCadStore';
import { buildRig as buildRig0, isHardware, type RigOptions } from './rig';
import { Quaternion, Vector3 } from 'three';
import { anyPerp, instanceMatrix, mateTransform, worldSnaps } from '../snap';
import { chainInstance, sprocketOf } from '../chain';
import { spinAxisLocal, toothCentreLocal } from './partInfo';

// these tests build mechanisms in the air beside a drivetrain: keep them (Live Test itself leaves such parts out)
const buildRig = (l: PlacedInstance[], c: Record<string, CatalogPart>, o: RigOptions = {}) => buildRig0(l, c, { keepDetached: true, ...o });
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

describe.skipIf(!real)('example drivetrains (mecanum, X-drive, tank treads)', () => {
  const size = async (list: PlacedInstance[]) => {
    const { robotBounds, sizeCheck } = await import('../metrics');
    return sizeCheck(robotBounds(list, cat));
  };
  it('mecanum: 104 mm GripForce wheels in an X, 4 drive motors, inside 18", strafes and turns', async () => {
    const list = buildExampleRobot(cat, 'mecanum');
    expect(list.filter((i) => i.sku.startsWith('3625-0202-0104')).length).toBe(4);
    const rig = buildRig(list, cat);
    expect(rig.drive.kind, rig.notes.join(' | ')).toBe('mecanum');
    expect(rig.drive.motors).toBe(4);
    expect(rig.notes.join(' ')).not.toMatch(/swapped|same hand/);
    expect((await size(list)).over).toBe(false);
    const s = await drive(list, { strafe: 1 });
    expect(Math.abs(s.side)).toBeGreaterThan(0.4);
    expect(Math.abs(s.yawDeg)).toBeLessThan(8);
    const t = await drive(list, { turn: 1 }, 0.5);
    expect(Math.abs(t.yawDeg)).toBeGreaterThan(30);
  });
  it('X-drive: omni wheels on 45° corner channels bolted on the goBILDA pattern; drives, strafes and turns', async () => {
    const list = buildExampleRobot(cat, 'xdrive');
    expect(list.filter((i) => i.sku === '3624-0014-0096').length).toBe(4);
    expect(list.filter((i) => i.sku === '1120-0005-0144').length).toBe(4);
    const rig = buildRig(list, cat);
    expect(rig.drive.kind, rig.notes.join(' | ')).toBe('x-drive');
    expect(rig.drive.motors).toBe(4);
    expect((await size(list)).over).toBe(false);
    // each corner channel is screwed to its rail (4 screws through the 45° pattern)
    const screws = list.filter((i) => i.sku.startsWith('2800-'));
    expect(screws.length).toBeGreaterThanOrEqual(48);
    const f = await drive(list, { fwd: 1 });
    expect(Math.abs(f.along)).toBeGreaterThan(0.5);
    const s = await drive(list, { strafe: 1 });
    expect(Math.abs(s.side)).toBeGreaterThan(0.5);
    const t = await drive(list, { turn: 1 }, 0.5);
    expect(Math.abs(t.yawDeg)).toBeGreaterThan(30);
  });
  it('tank treads: a Badlands track round two track sprockets each side drives and skid-steers, but cannot strafe', async () => {
    const list = buildExampleRobot(cat, 'tread');
    expect(list.filter((i) => i.sku === '2400-0048-0001').length).toBe(2);
    const rig = buildRig(list, cat);
    expect(rig.drive.kind, rig.notes.join(' | ')).toBe('tread');
    expect(rig.drive.motors).toBe(4);
    expect(rig.chains.length).toBe(2);
    expect((await size(list)).over).toBe(false);
    const f = await drive(list, { fwd: 1 });
    expect(Math.abs(f.along)).toBeGreaterThan(0.5);
    expect(Math.abs(f.yawDeg)).toBeLessThan(5);
    const s = await drive(list, { strafe: 1 });
    expect(Math.abs(s.side)).toBeLessThan(0.05);
    const t = await drive(list, { turn: 1 }, 0.8);
    expect(Math.abs(t.yawDeg)).toBeGreaterThan(20);
  });
});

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

  it('mecanum drivetrain with an intake drawn dropped below the wheels: still 4 drive motors (not spinners), and it strafes', async () => {
    const mec = mecanumRobot((x, z) => Math.sign(x) * Math.sign(z) === -1);
    const intake = (await swingingIntake([0, 4, 300])).slice(buildExampleRobot(cat).length);
    const list = [...mec, ...intake];
    const rig = buildRig(list, cat);
    expect(rig.drive.kind, rig.notes.join(' | ')).toBe('mecanum');
    expect(rig.actuators.filter((a) => a.role === 'drive').length).toBe(4);
    expect(rig.actuators.filter((a) => a.role === 'spinner').map((a) => a.label)).toEqual(['Intake']);
    expect(rig.notes.some((n) => /below the drive wheels/.test(n))).toBe(true);
    const s = await drive(list, { strafe: 1 });
    expect(Math.abs(s.side)).toBeGreaterThan(0.3);
  }, 30000);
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
async function swingingIntake(origin: [number, number, number] = [0, 260, 0]) {
  const { Quaternion, Vector3 } = await import('three');
  const { mateTransform, worldSnaps, snapUp } = await import('../snap');
  let n = 0;
  const mk = (sku: string, t: { position: InstanceType<typeof Vector3>; quaternion: InstanceType<typeof Quaternion> }, id?: string): PlacedInstance => ({ instanceId: id ?? `P${n++}-${sku}`, sku, position: t.position.toArray() as [number, number, number], quaternion: [t.quaternion.x, t.quaternion.y, t.quaternion.z, t.quaternion.w], hidden: false, ghosted: false });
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
  return list;
}


describe.skipIf(!real)('Live Test intake on a swinging frame', () => {
  it('a geared intake whose motor rides on a free-pivoting frame is an intake, not an arm (gears touching the plate)', async () => {
    const list = await swingingIntake();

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
    // nothing drives the frame: it is a free pivot (it swings on gravity, the motor doesn't swing it)
    expect(bodyOf('FRAME').passive).toBe(true);
    expect(bodyOf('FRAME').drive).toBeUndefined();
    const R = await loadRapier();
    const run = (power: number) => {
      const sim = new Sim(R, rig, cat, () => null);
      for (let i = 0; i < 60; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: { [motor.id]: power } }, 1 / 120);
      const out = { roller: sim.moving.get(bodyOf('WHEEL').id)!.angle, frame: sim.moving.get(bodyOf('FRAME').id)!.angle };
      sim.dispose();
      return out;
    };
    const on = run(1), off = run(0);
    expect(Math.abs(on.roller)).toBeGreaterThan(5); // roller spun (rad)
    expect(Math.abs(off.roller)).toBeLessThan(1e-6);
    expect(on.frame).toBeCloseTo(off.frame, 3); // the motor didn't swing the frame like an arm
  });
});

// ---------------------------------------------------------------- StarterBot intake (user report #2)
/**
 * Motor bolted inside a channel; a 100T hub-mount gear on its shaft outside, its holes lined up with the motor's
 * screws; a 20T pinion on the roller shaft two holes along, the roller's E-clip shaft end flush with the channel.
 */
async function starterIntake(origin: [number, number, number]) {
  const { Quaternion, Vector3 } = await import('three');
  const { mateTransform, worldSnaps, snapUp } = await import('../snap');
  const { planJointFasteners } = await import('../../store/useCadStore');
  let n = 0;
  const mk = (sku: string, t: { position: InstanceType<typeof Vector3>; quaternion: InstanceType<typeof Quaternion> }, id?: string): PlacedInstance => ({ instanceId: id ?? `Q${n++}-${sku}`, sku, position: t.position.toArray() as [number, number, number], quaternion: [t.quaternion.x, t.quaternion.y, t.quaternion.z, t.quaternion.w], hidden: false, ghosted: false });
  const C = mk('1120-0013-0336', { position: new Vector3(...origin), quaternion: new Quaternion() }, 'CHANNEL');
  const cs = worldSnaps(C, cat[C.sku]);
  const cc = new Vector3(...origin);
  const face = cs.filter((s) => s.snap.type === 'bearing_14mm' && !s.snap.male && Math.abs(s.normal.y) < 0.1 && s.pos.clone().sub(cc).dot(s.normal) > 10);
  const n0 = face[0].normal.clone();
  const holes = face.filter((s) => s.normal.dot(n0) > 0.99).sort((a, b) => a.pos.x + a.pos.z - (b.pos.x + b.pos.z));
  const inner = (s: (typeof holes)[0]) => cs.find((t) => t.snap.holeId === s.snap.holeId && t.normal.dot(n0) < -0.99)!;
  const [S1, , S3] = holes;
  expect(S1.pos.distanceTo(S3.pos)).toBeCloseTo(48, 3); // 100T + 20T MOD 0.8
  const list: PlacedInstance[] = [C];
  const up = snapUp(S1.snap);
  const onto = (sku: string, pick: (s: SnapPoint) => boolean, target: { pos: InstanceType<typeof Vector3>; normal: InstanceType<typeof Vector3> }, id: string) => {
    const inst = mk(sku, mateTransform(cat[sku].snapPoints.find(pick)!, { ...target, up }), id);
    list.push(inst);
    return inst;
  };
  // motor inside, shaft out through S3, bolted with screws through the channel
  const ms = cat['5203-2402-0051'].snapPoints.find((s) => s.male && s.type === 'rex_8mm')!;
  list.push(mk('5203-2402-0051', mateTransform(ms, { pos: inner(S3).pos, normal: n0.clone().negate(), up: new Vector3(0, 1, 0) }), 'MOTOR'));
  // 100T hub-mount gear flat on the outside face round the motor shaft, hub on the shaft beyond it
  const G = onto('2302-0014-0100', (s) => s.type === 'bearing_14mm' && v(s.normal).y < 0, { pos: S3.pos, normal: S3.normal }, 'BIGGEAR');
  const gOut = worldSnaps(G, cat[G.sku]).find((s) => s.snap.type === 'bearing_14mm' && s.normal.dot(n0) > 0.99)!;
  onto('1309-0016-4008', (s) => s.type === 'rex_8mm' && v(s.normal).y < 0, { pos: gOut.pos, normal: gOut.normal }, 'HUB');
  list.push(...planJointFasteners(list, cat, null, 4).added);
  // roller: bearing from the inside, 20T pinion on the outside face (in line with the 100T), gecko wheel beyond
  onto('1611-0514-4008', (s) => s.type === 'bearing_14mm' && !!s.male, { pos: inner(S1).pos, normal: inner(S1).normal }, 'BEARING');
  const P = onto('2303-4008-0020', (s) => s.type === 'rex_8mm', { pos: S1.pos, normal: S1.normal }, 'PINION');
  const pOut = worldSnaps(P, cat[P.sku]).filter((s) => s.snap.type === 'rex_8mm' && s.normal.dot(n0) > 0.99).sort((a, b) => b.pos.dot(n0) - a.pos.dot(n0))[0];
  const W = onto('3613-4008-0048', (s) => s.type === 'rex_8mm', { pos: pOut.pos, normal: pOut.normal }, 'WHEEL');
  // then a hub, and a 14 mm-bore gecko wheel pressed on the hub's face (hub-mount, screws not drawn)
  const outerOf = (inst: PlacedInstance, type: string) => worldSnaps(inst, cat[inst.sku]).filter((s) => s.snap.type === type && s.normal.dot(n0) > 0.99).sort((a, b) => b.pos.dot(n0) - a.pos.dot(n0))[0];
  const H2 = onto('1309-0016-4008', (s) => s.type === 'rex_8mm' && v(s.normal).y < 0, outerOf(W, 'rex_8mm'), 'HUB2');
  onto('3613-0014-0072', (s) => s.type === 'bearing_14mm' && s.normal[0] > 0, outerOf(H2, 'rex_8mm'), 'BIGWHEEL');
  // E-clip shaft whose clip end sits exactly on the channel's inside face
  const sh = '2106-4008-1200';
  const half = cat[sh].bounds![1][1];
  list.push(mk(sh, { position: inner(S1).pos.clone().addScaledVector(n0, half), quaternion: new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), n0) }, 'SHAFT'));
  return { list, n0 };
}
const v = (a: [number, number, number]) => ({ x: a[0], y: a[1], z: a[2] });

describe.skipIf(!real)('Live Test StarterBot-style intake', () => {
  it('power is traced motor -> 100T gear -> 20T pinion -> roller; the channel never spins with the roller', async () => {
    const { worldSnaps } = await import('../snap');
    const { list } = await starterIntake([0, 300, 0]);
    // the shaft end really is flush with the channel face (the old weld)
    const sEnds = worldSnaps(list.find((i) => i.instanceId === 'SHAFT')!, cat['2106-4008-1200']).filter((s) => s.snap.male);
    const ch = worldSnaps(list.find((i) => i.instanceId === 'CHANNEL')!, cat['1120-0013-0336']);
    expect(sEnds.some((e) => ch.some((c) => c.pos.distanceTo(e.pos) < 0.6 && c.normal.dot(e.normal) < -0.98))).toBe(true);
    expect(list.some((i) => /^2800-/.test(i.sku)), 'motor screws were planned').toBe(true);
    const rig = buildRig([...buildExampleRobot(cat), ...list], cat);
    const bodyOf = (id: string) => rig.bodies.find((b) => b.parts.some((p) => p.instanceId === id))!;
    const motor = rig.actuators.find((a) => a.instanceId === 'MOTOR')!;
    expect(bodyOf('BIGGEAR').id, 'the hub-mount gear turns with the motor').toBe(motor.body);
    expect(bodyOf('HUB').id).toBe(motor.body);
    expect(bodyOf('SHAFT').id).toBe(bodyOf('WHEEL').id);
    expect(bodyOf('PINION').id).toBe(bodyOf('WHEEL').id);
    expect(bodyOf('BIGWHEEL').id, 'a 14 mm-bore wheel on a hub turns with the shaft').toBe(bodyOf('WHEEL').id);
    expect(bodyOf('SHAFT').id, 'the roller is not welded to the channel').not.toBe(bodyOf('CHANNEL').id);
    expect(bodyOf('CHANNEL').drive).toBeUndefined();
    expect(rig.couplings.some((c) => c.kind === 'gear')).toBe(true);
    expect(motor.role, rig.notes.join(' | ')).toBe('spinner');
    expect(motor.label).toBe('Intake');
    expect(Math.abs(bodyOf('WHEEL').drive!.ratio)).toBeCloseTo(5, 3);
    expect(bodyOf('WHEEL').round).toBe(true);
  });

  it('a turret built in the air (not attached yet) is left out instead of joining the transfer', async () => {
    const { list } = await starterIntake([0, 600, 0]);
    const base = [...buildExampleRobot(cat), ...(await mechModule([0, 120, 0])).list];
    const turret = list.map((i) => ({ ...i, groupName: 'Turret' }));
    const withTurret = buildRig0([...base, ...turret], cat);
    const without = buildRig0(base, cat);
    expect(withTurret.detached.filter((id) => !turret.some((t) => t.instanceId === id)).map((id) => base.find((b) => b.instanceId === id)?.sku)).toEqual([]);
    expect(withTurret.detached.length).toBe(turret.length);
    expect(withTurret.notes.some((x) => /Turret/.test(x) && /left out/.test(x))).toBe(true);
    expect(withTurret.actuators.map((a) => a.label)).toEqual(without.actuators.map((a) => a.label));
    expect(withTurret.mass).toBeCloseTo(without.mass, 6);
  });
});

describe.skipIf(!real)('Live Test grip', () => {
  it('soft intake treads are very grippy; Vector intake wheels grip like a solid tread (their rollers do not free-roll)', async () => {
    const { wheelInfo } = await import('./rig');
    const w = (sku: string) => wheelInfo(cat[sku])!;
    expect(w('3629-0001-0048').mecanum).toBe(0);
    expect(w('3629-0100-0048').mecanum).toBe(0);
    expect(w('3629-0001-0048').grip).toBeGreaterThanOrEqual(1.8);
    expect(w('3632-4008-0048').grip).toBeGreaterThan(w('3613-4008-0048').grip - 0.01); // 15A >= 30A
    expect(w('3618-4008-0016').grip).toBeGreaterThanOrEqual(1.8);
    expect(w('3625-0202-0104').mecanum).not.toBe(0); // drive mecanum keeps its free rollers
    expect(w('3625-0202-0104').grip).toBeLessThan(w('3613-4008-0048').grip);
  });
});

describe.skipIf(!real)('Live Test turret', () => {
  it('gear-driven turret: a motor on the pinion turns the turntable, and what is bolted on top turns with it', async () => {
    const { Quaternion, Vector3 } = await import('three');
    const { mateTransform, worldSnaps } = await import('../snap');
    const robot = buildExampleRobot(cat);
    const T: PlacedInstance = { instanceId: 'TURRET', sku: '3208-0004-0001', position: [96, 130, 0], quaternion: [0, 0, 0, 1], hidden: false, ghosted: false };
    const mk = (id: string, sku: string, t: { position: InstanceType<typeof Vector3>; quaternion: InstanceType<typeof Quaternion> }): PlacedInstance => ({ instanceId: id, sku, position: t.position.toArray() as [number, number, number], quaternion: [t.quaternion.x, t.quaternion.y, t.quaternion.z, t.quaternion.w], hidden: false, ghosted: false });
    // motor under the base (on a 6 mm spacer), its shaft up into the pinion
    const ms = cat['5203-2402-0019'].snapPoints.find((s) => s.male && s.type === 'rex_8mm')!;
    const M = mk('TMOTOR', '5203-2402-0019', mateTransform(ms, { pos: new Vector3(96, 114, 0), normal: new Vector3(0, -1, 0), up: new Vector3(1, 0, 0) }));
    // a channel bolted onto a hole of the turntable's top face
    const { splitTurret } = await import('./turret');
    const ringPart = splitTurret(cat[T.sku]).find((x) => x.piece === 'ring')!.part;
    const top = worldSnaps(T, ringPart).find((s) => s.snap.type === 'm4_hole' && s.normal.y > 0.99 && s.pos.y > 139)!;
    expect(top, 'a hole on the turntable top').toBeTruthy();
    const ch = cat['1120-0005-0144'];
    const cs = ch.snapPoints.find((s) => s.type === 'm4_hole' && s.normal[1] < -0.99)!;
    const C = mk('TOPCHANNEL', ch.sku, mateTransform(cs, { pos: top.pos, normal: top.normal, up: new Vector3(1, 0, 0) }));
    const list = [...robot, T, M, C];
    const rig = buildRig0(list, cat);
    const bodyOf = (id: string) => rig.bodies.find((b) => b.parts.some((p) => p.instanceId === id))!;
    const motor = rig.actuators.find((a) => a.instanceId === 'TMOTOR')!;
    expect(motor.label, rig.notes.join(' | ')).toBe('Turret');
    expect(motor.role).toBe('turret');
    const ring = bodyOf('TURRET#ring');
    expect(bodyOf('TOPCHANNEL').id, 'the channel rides on the turntable').toBe(ring.id);
    expect(bodyOf('TURRET#base').id).not.toBe(ring.id);
    expect(Math.abs(ring.drive!.ratio)).toBeCloseTo(1 / 2.75, 3);
    expect(Math.abs(ring.axis!.y)).toBeGreaterThan(0.99);
    expect(rig.actuators.filter((a) => a.role === 'drive').length).toBe(4);
    const R = await loadRapier();
    const sim = new Sim(R, rig, cat, () => null);
    for (let i = 0; i < 60; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: { [motor.id]: 1 } }, 1 / 120);
    const a = sim.moving.get(ring.id)!.angle;
    expect(Math.abs(a), 'the turntable turned').toBeGreaterThan(0.5);
    // turret role: turned to any angle asked for (the 360° dial), and held there
    const deg = () => {
      const x = (sim.moving.get(ring.id)!.angle * 180) / Math.PI;
      return ((((x + 180) % 360) + 360) % 360) - 180;
    };
    for (const want of [90, -150, 170]) {
      for (let i = 0; i < 360; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {}, target: { [motor.id]: want } }, 1 / 120);
      expect(Math.abs(deg() - want), `turret to ${want}°`).toBeLessThan(1.5);
    }
    // -150 -> 170 is 40° the short way round, not 320°
    sim.dispose();
  });
});

describe.skipIf(!real)('Live Test free pivots + bending tubing', () => {
  const settle = async (list: PlacedInstance[], sec = 2, act: (rig: ReturnType<typeof buildRig>) => Record<number, number> = () => ({})) => {
    const rig = buildRig(list, cat);
    const R = await loadRapier();
    const sim = new Sim(R, rig, cat, () => null);
    const a = act(rig);
    for (let i = 0; i < sec * 120; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: a }, 1 / 120);
    return { rig, sim };
  };
  const frameBox = async (sim: Sim, rig: ReturnType<typeof buildRig>, id: string) => {
    const { Box3, Vector3 } = await import('three');
    const { instanceMatrix, v3 } = await import('../snap');
    const b = rig.bodies.find((x) => x.parts.some((p) => p.instanceId === id))!;
    const p = b.parts.find((x) => x.instanceId === id)!;
    const box = new Box3(v3(p.part.bounds![0]), v3(p.part.bounds![1])).applyMatrix4(instanceMatrix(p.inst));
    const W = sim.bodyWorld(b.id).clone().multiply(new (await import('three')).Matrix4().makeScale(0.001, 0.001, 0.001));
    const pts: InstanceType<typeof Vector3>[] = [];
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) pts.push(new Vector3(x, y, z).applyMatrix4(W));
    return pts;
  };

  it('an intake on a free pivot drops under gravity and comes to rest on a stopper', async () => {
    const { Box3, Vector3 } = await import('three');
    const { instanceMatrix, v3 } = await import('../snap');
    const base = await swingingIntake([0, 260, 460]);
    const free = await settle(base);
    const fb = free.rig.bodies.find((b) => b.parts.some((p) => p.instanceId === 'FRAME'))!;
    expect(fb.passive).toBe(true);
    const freeAngle = Math.abs(free.sim.moving.get(fb.id)!.angle);
    expect(freeAngle, 'swings down a long way with nothing under it').toBeGreaterThan(0.8);
    free.sim.dispose();
    // a stopper block on the robot, 10 mm under the frame
    const F = base.find((i) => i.instanceId === 'FRAME')!;
    const fbox = new Box3(v3(cat[F.sku].bounds![0]), v3(cat[F.sku].bounds![1])).applyMatrix4(instanceMatrix(F));
    const stopSku = '1602-0032-0004';
    const sb = cat[stopSku].bounds!;
    const c = fbox.getCenter(new Vector3());
    const stop: PlacedInstance = { instanceId: 'STOP', sku: stopSku, position: [c.x, fbox.min.y - 10 - sb[1][1], c.z], quaternion: [0, 0, 0, 1], hidden: false, ghosted: false };
    const withStop = await settle([...base, stop]);
    const sbody = withStop.rig.bodies.find((b) => b.parts.some((p) => p.instanceId === 'FRAME'))!;
    const m = withStop.sim.moving.get(sbody.id)!;
    expect(Math.abs(m.angle), `free ${freeAngle}`).toBeLessThan(freeAngle * 0.4);
    expect(Math.abs(m.angle)).toBeGreaterThan(0.01); // it did drop onto it
    expect(Math.abs(m.omega)).toBeLessThan(0.05); // at rest
    withStop.sim.dispose();
  });

  it('an intake drawn resting on a stopper on the robot (touching / slightly into it) stays on it', async () => {
    // intake frame 48 mm above the drivetrain, a REX standoff stopper standing on the left top channel under its free
    // end (off the hole grid, so it isn't taken as bolted to the frame)
    const stopSku = '1516-4008-0480';
    const h = 48;
    for (const sink of [0, 1.5]) {
      const base = await swingingIntake([0, 120 + h + 24 - sink, 0]);
      const stop: PlacedInstance = { instanceId: 'STOP', sku: stopSku, position: [-124.5, 144, 3.5], quaternion: [0, 0, 0, 1], hidden: false, ghosted: false };
      const r = await settle([...base, stop]);
      const bodyOf = (id: string) => r.rig.bodies.find((x) => x.parts.some((p) => p.instanceId === id))!;
      expect(bodyOf('STOP').id, 'the stopper stays on the robot').not.toBe(bodyOf('FRAME').id);
      const m = r.sim.moving.get(bodyOf('FRAME').id)!;
      expect(m.passive, `sink ${sink}`).toBe(true);
      expect(Math.abs(m.angle), `sink ${sink} mm: stays on the stopper`).toBeLessThan(0.03);
      r.sim.dispose();
    }
    // and without the stopper it does fall (the test is real)
    const r = await settle(await swingingIntake([0, 120 + h + 24, 0]));
    const fb = r.rig.bodies.find((x) => x.parts.some((p) => p.instanceId === 'FRAME'))!;
    expect(Math.abs(r.sim.moving.get(fb.id)!.angle)).toBeGreaterThan(0.1);
    r.sim.dispose();
  }, 30000);

  it('a ball under a free-pivoting intake lifts it (the joint floats up and down over game elements)', async () => {
    const { Box3, Vector3 } = await import('three');
    const { instanceMatrix, v3 } = await import('../snap');
    // intake resting on a stopper, its wheel a little lower than the top of a ball
    const base = await swingingIntake([0, 95, 460]);
    const F = base.find((i) => i.instanceId === 'FRAME')!;
    const fbox = new Box3(v3(cat[F.sku].bounds![0]), v3(cat[F.sku].bounds![1])).applyMatrix4(instanceMatrix(F));
    const stopSku = '1602-0032-0004';
    const c = fbox.getCenter(new Vector3());
    const stop: PlacedInstance = { instanceId: 'STOP', sku: stopSku, position: [c.x, fbox.min.y - 10 - cat[stopSku].bounds![1][1], c.z], quaternion: [0, 0, 0, 1], hidden: false, ghosted: false };
    const { sim, rig } = await settle([...base, stop]);
    const fb = rig.bodies.find((b) => b.parts.some((p) => p.instanceId === 'FRAME'))!;
    const m = sim.moving.get(fb.id)!;
    const a0 = m.angle;
    expect(Math.abs(a0)).toBeGreaterThan(0.01); // it dropped onto the stopper
    const r0 = sim.rollers[0];
    const rc = r0.c.clone().applyMatrix4(sim.moving.get(r0.body)!.world);
    expect(rc.y - r0.R).toBeLessThan(0.07); // wheel bottom below the top of a 71 mm ball
    sim.addElement('pollen', new Vector3(rc.x, 0.0356, rc.z));
    let lift = 0;
    for (let i = 0; i < 90; i++) {
      sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
      lift = Math.max(lift, -(m.angle - a0) * Math.sign(a0));
    }
    expect(lift, 'the intake rode up over the ball').toBeGreaterThan(0.02);
    sim.dispose();
  });

  it('a free pivot stops on the floor instead of passing through it', async () => {
    const { sim, rig } = await settle(await swingingIntake([0, 150, 460]));
    const pts = await frameBox(sim, rig, 'FRAME');
    const low = Math.min(...pts.map((p) => p.y));
    expect(low).toBeGreaterThan(-0.004);
    expect(low).toBeLessThan(0.03); // it came down to the floor
    sim.dispose();
  });

  it('spinning surgical tubing bends back on the floor (and pushes on it) instead of going through it', async () => {
    const { Quaternion, Vector3 } = await import('three');
    const { tubingPart, tubingSku, holderDims } = await import('../tubing');
    const mod = await mechModule([0, 200, 420]);
    const shaft = mod.list.find((i) => /REX Shaft/i.test(cat[i.sku]?.name ?? '') && mod.list.indexOf(i) < mod.list.indexOf(mod.transfer.motor))!;
    const spec = { count: 6, id: 3.18, od: 6.35, duro: 35, length: 70 };
    const sku = tubingSku(spec);
    const catT = { ...cat, [sku]: tubingPart(sku)! };
    const axis = new Vector3(0, 1, 0).applyQuaternion(new Quaternion(...shaft.quaternion));
    const q = new Quaternion().setFromUnitVectors(new Vector3(1, 0, 0), axis);
    const pos = new Vector3(...shaft.position).addScaledVector(axis, (cat[shaft.sku].bounds![1][1] ?? 40) - 8);
    // drop the whole module so the tube tips would reach 20 mm into the floor
    const base = buildExampleRobot(cat);
    const ground = buildRig(base, cat).groundY;
    const dy = ground + holderDims(spec).tip - 20 - pos.y;
    const shift = (i: PlacedInstance): PlacedInstance => ({ ...i, position: [i.position[0], i.position[1] + dy, i.position[2]] });
    const T: PlacedInstance = { instanceId: 'TUBE', sku, position: [pos.x, pos.y + dy, pos.z], quaternion: [q.x, q.y, q.z, q.w], hidden: false, ghosted: false };
    const list = [...base, ...mod.list.map(shift), T];
    const rig = buildRig(list, catT);
    const motor = rig.actuators.find((a) => a.instanceId === mod.intake.motor.instanceId)!;
    const R = await loadRapier();
    const sim = new Sim(R, rig, catT, () => null);
    expect(sim.tubes.length).toBe(6);
    const straightLow = Math.min(...sim.tubes.flatMap((t) => sim.tubePoints(t, 0).map((p) => p.y)));
    expect(straightLow, 'straight tubes would go into the floor').toBeLessThan(-0.01);
    const y0 = sim.chassis.translation().y;
    let maxBend = 0, low = Infinity;
    for (let i = 0; i < 240; i++) {
      sim.step({ fwd: 0, strafe: 0, turn: 0, act: { [motor.id]: 1 } }, 1 / 120);
      if (i > 60)
        for (const t of sim.tubes) {
          maxBend = Math.max(maxBend, t.phi);
          for (const p of sim.tubePoints(t)) low = Math.min(low, p.y);
        }
    }
    expect(maxBend).toBeGreaterThan(0.3);
    expect(low, 'bent tubes stay out of the floor').toBeGreaterThan(-0.006);
    expect(Math.abs(sim.chassis.translation().y - y0)).toBeLessThan(0.01); // nothing blew up
    // the shape: a cantilever bends most at its root and is nearly straight at the tip (not a perfect arc)
    const t0 = sim.tubes[0];
    const turn = (pts: InstanceType<typeof Vector3>[], i: number) => pts[i + 1].clone().sub(pts[i]).angleTo(pts[i + 2].clone().sub(pts[i + 1]));
    const sh = sim.tubePoints(t0, 1.2, 12, undefined, 1);
    expect(turn(sh, 0), 'root bends more than the tip').toBeGreaterThan(turn(sh, 9) * 4);
    expect(sh[12].clone().sub(sh[0]).length(), 'its length stays the same').toBeCloseTo(t0.L * 0.79, 1);
    const pushed = sim.tubePoints(t0, 1.0, 12, undefined, 0.5); // pushed halfway along: straight past the push point
    expect(turn(pushed, 7)).toBeLessThan(1e-3);
    expect(turn(pushed, 8)).toBeLessThan(1e-3);
    // let go in the air, a tube flicks back past straight and wobbles out (stopped motor: no spin)
    const up = sim.tubes.reduce((b, t) => (sim.tubePoints(t, 0).at(-1)!.y > sim.tubePoints(b, 0).at(-1)!.y ? t : b));
    up.phi = 0.8;
    up.vel = 0;
    let lowPhi = 0;
    for (let i = 0; i < 120; i++) {
      sim.step({ fwd: 0, strafe: 0, turn: 0, act: { [motor.id]: 0 } }, 1 / 120);
      lowPhi = Math.min(lowPhi, up.phi);
    }
    expect(lowPhi, 'it overshoots straight').toBeLessThan(-0.05);
    expect(Math.abs(up.phi), 'and settles').toBeLessThan(0.03);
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
    // (each motor drives its own gear; the miter coupling says how the two turn together: ω_b = ratio · ω_a)
    expect([c!.a, c!.b].sort()).toEqual([bodyA.id, bodyB.id].sort());
    const wA = bodyA.axis!.clone();
    const wB = bodyB.axis!.clone().multiplyScalar(c!.a === bodyA.id ? c!.ratio : 1 / c!.ratio);
    // outward axes: A's gear is at +Z of the apex, B's at +X
    expect(wB.dot(new Vector3(1, 0, 0))).toBeCloseTo(-wA.dot(new Vector3(0, 0, 1)), 3);
  });
});

/** Example drivetrain re-powered through miter gears: each motor stands upright, a miter on its shaft turns a miter on
 * the wheel shaft (which runs in a bearing in the rail). */
async function miterDrive() {
  const { Quaternion, Vector3 } = await import('three');
  const { mateTransform, worldSnaps, instanceMatrix } = await import('../snap');
  const { spinAxisLocal, toothCentreLocal } = await import('./partInfo');
  const base = buildExampleRobot(cat);
  const motors = base.filter((i) => i.sku === '5203-2402-0019');
  const list = base.filter((i) => i.sku !== '5203-2402-0019');
  const G = '2317-4008-0024';
  const r = 9.6;
  const P = (sku: string, t: { position: InstanceType<typeof Vector3>; quaternion: InstanceType<typeof Quaternion> }, id: string): PlacedInstance => ({ instanceId: id, sku, position: t.position.toArray() as [number, number, number], quaternion: [t.quaternion.x, t.quaternion.y, t.quaternion.z, t.quaternion.w], hidden: false, ghosted: false });
  const centre = (i: PlacedInstance) => toothCentreLocal(cat[i.sku], spinAxisLocal(cat[i.sku])).applyMatrix4(instanceMatrix(i));
  const ms = cat['5203-2402-0019'].snapPoints.find((s) => s.male && s.type === 'rex_8mm')!;
  const gs = cat[G].snapPoints.find((s) => s.type === 'rex_8mm')!;
  const bm = cat['1611-0514-4008'].snapPoints.find((s) => s.type === 'bearing_14mm' && !!s.male)!;
  motors.forEach((m, k) => {
    const out = worldSnaps(m, cat[m.sku]).find((s) => s.snap.male && s.snap.type === 'rex_8mm')!;
    const d = out.normal.clone(); // outward, along the wheel axle
    const up = new Vector3(0, 1, 0);
    list.push(P('1611-0514-4008', mateTransform(bm, { pos: out.pos, normal: d.clone().negate(), up }), `B${k}`));
    list.push(P('2106-4008-0800', { position: out.pos.clone(), quaternion: new Quaternion().setFromUnitVectors(up, d) }, `S${k}`));
    const g1 = P(G, mateTransform(gs, { pos: out.pos.clone().addScaledVector(d, -28), normal: d, up }), `WG${k}`);
    list.push(g1);
    const apex = centre(g1).addScaledVector(d, -r);
    // motor standing above the axle, shaft pointing down at the apex
    const M = P('5203-2402-0019', mateTransform(ms, { pos: apex.clone().add(new Vector3(0, 40, 0)), normal: up, up: d }), `M${k}`);
    const mo = worldSnaps(M, cat[M.sku]).find((s) => s.snap.male)!;
    const g2 = P(G, mateTransform(gs, { pos: mo.pos, normal: mo.normal, up: d }), `MG${k}`);
    const shift = apex.clone().add(new Vector3(0, r, 0)).sub(centre(g2));
    for (const i of [M, g2]) i.position = new Vector3(...i.position).add(shift).toArray() as [number, number, number];
    list.push(M, g2);
  });
  return list;
}

describe.skipIf(!real)('Live Test miter-gear drivetrain', () => {
  it('upright motors driving the wheels through miter gears: 4 drive motors, it drives straight and turns', async () => {
    const list = await miterDrive();
    const rig = buildRig0(list, cat);
    expect(rig.drive.motors, rig.notes.join(' | ')).toBe(4);
    expect(rig.couplings.filter((c) => c.kind === 'miter').length).toBe(4);
    for (const a of rig.actuators) expect(a.role).toBe('drive');
    const f = await drive(list, { fwd: 1 });
    expect(f.along).toBeGreaterThan(0.5);
    expect(Math.abs(f.yawDeg)).toBeLessThan(4);
    const t = await drive(list, { turn: 1 }, 0.5);
    expect(Math.abs(t.yawDeg)).toBeGreaterThan(25);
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
      // turn both ways, slowly and at full speed (≈ 20 mm of travel per step at the beam's tip); find how far it gets
      for (const power of [0.4, 1])
        for (const dir of [1, -1]) {
          sim.resetRobot();
          for (let i = 0; i < 120; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: { [a.id]: power * dir } }, 1 / 120);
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


// ---------------------------------------------------------------- drivetrains powered through chain / belt / gears
/** Example mecanum drivetrain with each wheel on its own shaft in a bearing, powered from a motor moved `motorDx` along
 * the rail through `wheelT` / `motorT` (sprockets, pulleys or spur gears in line on the outside of the rail). */
const V = (a: number[]) => new Vector3(a[0], a[1], a[2]);
function linkedMec(opts: { motorDx: number; sameHand?: boolean; wheelT?: string; motorT?: string; chain?: boolean; hubShaft?: boolean; wheels?: [string, string] }) {
  const WT = opts.wheelT ?? '3307-4008-0010', MT = opts.motorT ?? WT;
  let n = 0;
  const mk = (sku: string, t: { position: Vector3; quaternion: Quaternion }): PlacedInstance => ({ instanceId: `X${n++}-${sku}`, sku, position: t.position.toArray() as [number, number, number], quaternion: [t.quaternion.x, t.quaternion.y, t.quaternion.z, t.quaternion.w], hidden: false, ghosted: false });
  let list = buildExampleRobot(cat).map((i) => (cat[i.sku].category === 'Wheels' ? { ...i, sku: opts.sameHand ? (opts.wheels?.[0] ?? '3625-0202-0104') : Math.sign(i.position[0]) * Math.sign(i.position[2]) === -1 ? (opts.wheels?.[0] ?? '3625-0202-0104') : (opts.wheels?.[1] ?? '3625-0202-0104-R') } : i));
  const motors = list.filter((i) => i.sku === '5203-2402-0019');
  const rails = list.filter((i) => i.sku === '1120-0013-0336' && Math.abs(i.position[2]) > 100);
  const out: PlacedInstance[] = [];
  for (const M of motors) {
    const sh = worldSnaps(M, cat[M.sku]).find((s) => s.snap.male && s.snap.type === 'rex_8mm')!;
    const d = sh.normal.clone();
    const bore = sh.pos.clone();
    const x0 = bore.x;
    const R = rails.find((r) => Math.sign(r.position[2]) === Math.sign(bore.z))!;
    const outerBore = worldSnaps(R, cat[R.sku]).filter((s) => s.snap.type === 'bearing_14mm' && s.normal.dot(d) > 0.99 && Math.abs(s.pos.x - x0) < 1 && Math.abs(s.pos.y - bore.y) < 1)[0];
    const up = new Vector3(0, 1, 0);
    const B = mk('1611-0514-4008', mateTransform(cat['1611-0514-4008'].snapPoints.find((s) => s.type === 'bearing_14mm' && !!s.male)!, { pos: outerBore.pos, normal: outerBore.normal, up }));
    const b0 = worldSnaps(B, cat[B.sku]).filter((s) => s.snap.type === 'rex_8mm' && s.normal.dot(d) > 0.99).sort((a, b) => b.pos.dot(d) - a.pos.dot(d))[0];
    const SP = mk(WT, mateTransform(cat[WT].snapPoints.find((s) => s.type === 'rex_8mm')!, { pos: b0.pos, normal: b0.normal, up }));
    const spo = worldSnaps(SP, cat[SP.sku]).filter((s) => s.snap.type === 'rex_8mm' && s.normal.dot(d) > 0.99).sort((a, b) => b.pos.dot(d) - a.pos.dot(d))[0];
    // move hub + wheel + their screws out so the hub sits on the sprocket
    const near = (i: PlacedInstance) => { const p = V(i.position); return p.clone().sub(bore).cross(d).length() < 60 && p.clone().sub(bore).dot(d) > 4; };
    const hub = list.find((i) => /^1309-/.test(i.sku) && near(i))!;
    const hubIn = worldSnaps(hub, cat[hub.sku]).filter((s) => s.snap.type === 'rex_8mm').sort((a, b) => a.pos.dot(d) - b.pos.dot(d))[0];
    const shift = spo.pos.clone().sub(hubIn.pos).dot(d);
    const moved = list.filter((i) => near(i) && (i === hub || cat[i.sku].category === 'Wheels' || isHardware(cat[i.sku])) && V(i.position).clone().sub(bore).dot(d) > 5);
    for (const i of moved) i.position = V(i.position).addScaledVector(d, shift).toArray() as [number, number, number];
    const shaftSku = Object.keys(cat).find((k) => /8mm REX Shaft/i.test(cat[k].name) && (cat[k].bounds?.[1][1] ?? 0) - (cat[k].bounds?.[0][1] ?? 0) > 90 && (cat[k].bounds?.[1][1] ?? 0) - (cat[k].bounds?.[0][1] ?? 0) < 130)!;
    const sb = cat[shaftSku].bounds!;
    if (opts.hubShaft) {
      // goBILDA 2110 hub-shaft instead of hub + shaft: its flange (local y 16..20) sits on the sprocket, the wheel bolts
      // to its face, its REX shaft runs back in through the sprocket and the bearing
      list = list.filter((i) => i !== hub && !(moved.includes(i) && isHardware(cat[i.sku]))); // screwed again below
      const wheel = moved.find((i) => cat[i.sku].category === 'Wheels')!;
      list = list.filter((i) => i !== wheel);
      const HSI = mk('2110-0608-0002', { position: spo.pos.clone().addScaledVector(d, -16), quaternion: new Quaternion().setFromUnitVectors(up, d) });
      const face = worldSnaps(HSI, cat[HSI.sku]).filter((a) => !a.snap.male && a.normal.dot(d) > 0.99 && a.pos.clone().sub(spo.pos).dot(d) > 3);
      let bw: PlacedInstance | null = null, bs = -1;
      const centre = spo.pos.clone().addScaledVector(d, 4);
      for (const g of cat[wheel.sku].snapPoints.filter((x) => x.type === 'bearing_14mm' && !x.male))
        for (let k = 0; k < 24; k++) {
          const c = mk(wheel.sku, mateTransform(g, { pos: centre, normal: d, up: anyPerp(d) }, (k * Math.PI) / 12));
          const bb = cat[c.sku].bounds!;
          const cc = V(bb[0]).add(V(bb[1])).multiplyScalar(0.5).applyMatrix4(instanceMatrix(c));
          if (cc.clone().sub(centre).dot(d) < 2) continue; // outboard of the hub face
          const ws = worldSnaps(c, cat[c.sku]);
          const sc = face.filter((a) => ws.some((b) => b.pos.distanceTo(a.pos) < 0.3 && b.normal.dot(a.normal) < -0.99)).length;
          if (sc > bs) [bs, bw] = [sc, c];
        }
      list.push(bw!);
      const best = HSI;
      out.push(B, SP, best!);
    } else out.push(B, SP, mk(shaftSku, { position: bore.clone().addScaledVector(d, -6 - sb[0][1]), quaternion: new Quaternion().setFromUnitVectors(up, d) }));
    // motor moves inward along the rail; its screws move with it
    const dx = -Math.sign(x0) * opts.motorDx;
    const mscrews = list.filter((i) => isHardware(cat[i.sku]) && V(i.position).distanceTo(bore) < 30 && Math.abs(V(i.position).clone().sub(bore).dot(d)) < 12);
    for (const i of [M, ...mscrews]) i.position = V(i.position).add(new Vector3(dx, 0, 0)).toArray() as [number, number, number];
    const mo = worldSnaps(M, cat[M.sku]).find((s) => s.snap.male && s.snap.type === 'rex_8mm')!;
    const SP2 = mk(MT, mateTransform(cat[MT].snapPoints.find((s) => s.type === 'rex_8mm')!, { pos: mo.pos, normal: mo.normal, up }));
    const tc = (i: PlacedInstance) => toothCentreLocal(cat[i.sku], spinAxisLocal(cat[i.sku])).applyMatrix4(instanceMatrix(i));
    const off = tc(SP2).sub(tc(SP)).dot(d);
    SP2.position = V(SP2.position).addScaledVector(d, -off).toArray() as [number, number, number];
    out.push(SP2);
    if (opts.chain !== false && /^33/.test(WT)) out.push(chainInstance(sprocketOf(SP, cat[SP.sku])!, sprocketOf(SP2, cat[SP2.sku])!, '3309-0108-0050', `chain-${n++}`));
  }
  const all = [...list, ...out];
  return opts.hubShaft ? [...all, ...planJointFasteners(all, cat, null, 4).added] : all;
}


describe.skipIf(!real)('Live Test mecanum through chain / belt / gears', () => {
  it('motors moved along the rail (undrawn chains or belts in a row, gears) are 4 drive motors, even with a corner drawn off level', () => {
    const cases: [string, Parameters<typeof linkedMec>[0]][] = [
      ['chain, not drawn', { motorDx: 96, chain: false }],
      ['chain, drawn', { motorDx: 96 }],
      ['belt', { motorDx: 96, wheelT: '3417-4008-0024' }],
      ['gears', { motorDx: 24, wheelT: '2303-4008-0040', motorT: '2303-4008-0020' }],
      ['gears, all Left wheels', { motorDx: 24, wheelT: '2303-4008-0040', motorT: '2303-4008-0020', sameHand: true }],
    ];
    for (const [name, o] of cases) {
      const rig = buildRig(linkedMec(o), cat);
      expect(rig.drive.motors, `${name}: ${rig.actuators.map((a) => a.role).join(',')} | ${rig.notes.join(' | ')}`).toBe(4);
      expect(rig.drive.kind).toBe('mecanum');
      expect(new Set(rig.actuators.map((a) => a.label)).size).toBe(4);
    }
    // one corner (motor, gears, wheel) drawn 12 mm higher than the rest: still a drive wheel, with a note
    const l = linkedMec({ motorDx: 24, wheelT: '2303-4008-0040', motorT: '2303-4008-0020' });
    const W = l.find((i) => cat[i.sku].category === 'Wheels' && i.position[0] > 0 && i.position[2] > 0)!;
    for (const i of l) {
      const p = new Vector3(...i.position);
      if (Math.abs(p.x - W.position[0]) < 70 && Math.abs(p.z) > 150 && Math.sign(p.z) === Math.sign(W.position[2])) i.position = p.add(new Vector3(0, 12, 0)).toArray() as [number, number, number];
    }
    const rig = buildRig(l, cat);
    expect(rig.actuators.map((a) => a.role), rig.notes.join(' | ')).toEqual(['drive', 'drive', 'drive', 'drive']);
    expect(rig.notes.join(' ')).toMatch(/12 mm off level/);
  }, 90000);

  it('a belt-driven mecanum drivetrain strafes; "Drive wheel" under Motor roles forces a wheel into the drivetrain', async () => {
    const list = linkedMec({ motorDx: 96, wheelT: '3417-4008-0024' });
    const s = await drive(list, { strafe: 1 });
    expect(Math.abs(s.side)).toBeGreaterThan(0.3);
    expect(Math.abs(s.along)).toBeLessThan(Math.abs(s.side) * 0.3);
    // a wheel the auto-guess left off the floor (drawn 40 mm high) joins the drivetrain when the user says so
    const W = list.find((i) => cat[i.sku].category === 'Wheels' && i.position[0] > 0 && i.position[2] > 0)!;
    const hi = list.map((i) => {
      const p = new Vector3(...i.position);
      return Math.abs(p.x - W.position[0]) < 70 && Math.abs(p.z) > 150 && Math.sign(p.z) === Math.sign(W.position[2]) ? { ...i, position: p.add(new Vector3(0, 40, 0)).toArray() as [number, number, number] } : i;
    });
    const auto = buildRig(hi, cat);
    const odd = auto.actuators.find((a) => a.role !== 'drive')!;
    expect(odd).toBeTruthy();
    const forced = buildRig(hi, cat, { roles: { [odd.instanceId]: 'drive' } });
    expect(forced.drive.motors).toBe(4);
  }, 30000);
});

describe.skipIf(!real)('Live Test wheels on goBILDA hub-shafts', () => {
  it('the 96 mm mecanum wheel ("…Bearing Supported Rollers") is a wheel, not a bearing', async () => {
    const { isBearing } = await import('./rig');
    for (const k of ['3213-3606-0002', '3213-3606-0002-R', '3213-3606-0003', '3213-3606-0003-L']) expect(isBearing(cat[k]), k).toBe(false);
    expect(isBearing(cat['1611-0514-4008'])).toBe(true);
  });

  it.each([
    ['GripForce 104 mm', ['3625-0202-0104', '3625-0202-0104-R']],
    ['96 mm (bearing-supported rollers)', ['3213-3606-0002', '3213-3606-0002-R']],
  ] as [string, [string, string]][])('a %s mecanum wheel bolted to a 2110 hub-shaft turns with it — also drawn a hair off the flange, or with no screws drawn', (_n, wheelSkus) => {
    const base = linkedMec({ motorDx: 24, wheelT: '2303-4008-0040', motorT: '2303-4008-0020', hubShaft: true, wheels: wheelSkus });
    const wheels = base.filter((i) => cat[i.sku].category === 'Wheels');
    const axisOf = (w: PlacedInstance) => new Vector3(1, 0, 0).applyQuaternion(new Quaternion(...w.quaternion)).normalize();
    const nearWheel = (i: PlacedInstance, w: PlacedInstance) => V(i.position).distanceTo(V(w.position)) < 40;
    const variants: [string, (l: PlacedInstance[]) => PlacedInstance[]][] = [
      ['snapped + screwed', (l) => l],
      ['0.7 mm gap, screwed', (l) => l.map((i) => (wheels.some((w) => w.instanceId === i.instanceId) ? { ...i, position: V(i.position).addScaledVector(axisOf(i), Math.sign(i.position[2]) * 0.7).toArray() as [number, number, number] } : i))],
      ['no screws', (l) => l.filter((i) => !(isHardware(cat[i.sku]) && wheels.some((w) => nearWheel(i, w))))],
      ['1 mm into the flange, no screws', (l) => l.filter((i) => !(isHardware(cat[i.sku]) && wheels.some((w) => nearWheel(i, w)))).map((i) => (wheels.some((w) => w.instanceId === i.instanceId) ? { ...i, position: V(i.position).addScaledVector(axisOf(i), -Math.sign(i.position[2]) * 1).toArray() as [number, number, number] } : i))],
    ];
    for (const [name, f] of variants) {
      const list = f(base.map((i) => ({ ...i })));
      const rig = buildRig(list, cat);
      const bodyOf = (id: string) => rig.bodies.find((b) => b.parts.some((p) => p.instanceId === id))!;
      expect(rig.drive.motors, `${name}: ${rig.actuators.map((a) => a.role + ':' + a.label).join(', ')} | ${rig.notes.join(' | ')}`).toBe(4);
      for (const w of wheels) {
        const hs = list.filter((i) => i.sku === '2110-0608-0002').sort((a, b) => V(a.position).distanceTo(V(w.position)) - V(b.position).distanceTo(V(w.position)))[0];
        expect(bodyOf(w.instanceId).id, name).toBe(bodyOf(hs.instanceId).id);
      }
      // every screw rides with a part it passes through: the wheel screws turn with the wheel, the motor screws stay on the frame
      if (name !== 'no screws' && !name.startsWith('1 mm'))
        for (const sc of list.filter((i) => /^2800-/.test(i.sku))) {
          const b = bodyOf(sc.instanceId);
          const o = V(sc.position), dd = new Vector3(0, -1, 0).applyQuaternion(new Quaternion(...sc.quaternion));
          const through = (p: PlacedInstance) => worldSnaps(p, cat[p.sku]).some((w) => {
            const r = w.pos.clone().sub(o), t = r.dot(dd);
            return w.snap.type === 'm4_hole' && r.addScaledVector(dd, -t).length() < 0.6 && t > -0.5 && t < 7.5;
          });
          const onWheel = wheels.some((w) => through(list.find((x) => x.instanceId === w.instanceId)!));
          if (onWheel) expect(b.drive, `${name}: screw ${sc.instanceId} on a wheel`).toBeTruthy();
          // and no screw turns with a moving part it doesn't pass through
          if (b.drive) expect(b.parts.some((p) => p.instanceId !== sc.instanceId && !isHardware(p.part) && through(list.find((x) => x.instanceId === p.instanceId)!)), `${name}: screw ${sc.instanceId} rides with ${b.label}`).toBe(true);
        }
    }
  }, 90000);
});

describe.skipIf(!real)('Live Test wheels that touch a powered hub', () => {
  it('a wheel 1.2 mm off its hub with no screws drawn still turns with the hub: 4 drive motors, and it drives', async () => {
    const base = linkedMec({ motorDx: 24, wheelT: '2303-4008-0040', motorT: '2303-4008-0020' });
    const wheels = base.filter((i) => cat[i.sku].category === 'Wheels');
    const axisOf = (w: PlacedInstance) => new Vector3(1, 0, 0).applyQuaternion(new Quaternion(...w.quaternion)).normalize();
    const list = base
      .filter((i) => !(isHardware(cat[i.sku]) && wheels.some((w) => V(i.position).distanceTo(V(w.position)) < 40)))
      .map((i) => (wheels.includes(i) ? { ...i, position: V(i.position).addScaledVector(axisOf(i), Math.sign(i.position[2]) * Math.sign(axisOf(i).z) * 1.2).toArray() as [number, number, number] } : i));
    const rig = buildRig(list, cat);
    expect(rig.drive.motors, `${rig.actuators.map((a) => a.role + ':' + a.label).join(', ')} | ${rig.notes.join(' | ')}`).toBe(4);
    for (const w of wheels) expect(rig.bodies.find((b) => b.parts.some((p) => p.instanceId === w.instanceId))!.drive).toBeTruthy();
    const f = await drive(list, { fwd: 1 });
    expect(f.along).toBeGreaterThan(0.5);
  });

  it('a powered wheel that isn’t counted as a drive wheel says why, in plain words', () => {
    const list = mecanumRobot((x, z) => Math.sign(x) * Math.sign(z) === -1);
    const auto = buildRig(list, cat);
    const m = auto.actuators[0];
    const rig = buildRig(list, cat, { roles: { [m.instanceId]: 'spinner' } });
    expect(rig.notes.join(' ')).toMatch(/isn’t counted as a drive wheel: you set .* to “Intake” under Motor roles/);
    expect(auto.notes.join(' ')).not.toMatch(/isn’t counted as a drive wheel|can’t turn/);
  });
});


describe.skipIf(!real)('Live Test: no flinging', () => {
  it('balls stuck inside the robot come out gently, and never shove the robot around', async () => {
    const R = await loadRapier();
    const rig = buildRig(buildExampleRobot(cat), cat);
    const sim = new Sim(R, rig, cat, () => null);
    for (let i = 0; i < 30; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
    const p0 = sim.chassis.translation();
    const start = new Vector3(p0.x, p0.y, p0.z);
    const c = sim.com.clone().applyMatrix4(sim.chassisMatrix());
    // six balls dropped right into the frame (overlapping it deeply), and one wedged under a wheel
    for (let k = 0; k < 6; k++) sim.addElement(k % 2 ? 'nectarRed' : 'pollen', c.clone().add(new Vector3((k - 2.5) * 0.03, 0, 0)));
    let fastest = 0, spin = 0;
    for (let i = 0; i < 240; i++) {
      sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
      for (const e of sim.elements) {
        const v = e.body.linvel();
        fastest = Math.max(fastest, Math.hypot(v.x, v.y, v.z));
      }
      const w = sim.chassis.angvel();
      spin = Math.max(spin, Math.hypot(w.x, w.y, w.z));
    }
    const p1 = sim.chassis.translation();
    expect(fastest, 'balls are not shot out').toBeLessThan(3);
    expect(new Vector3(p1.x, p1.y, p1.z).distanceTo(start), 'the robot is not pushed').toBeLessThan(0.02);
    expect(spin, 'or spun').toBeLessThan(0.5);
    sim.dispose();
  });

  it('a ball rolling across the tiles slows down and stops (rolling resistance)', async () => {
    const R = await loadRapier();
    const sim = new Sim(R, buildRig(buildExampleRobot(cat), cat), cat, () => null);
    const e = sim.addElement('pollen', new Vector3(-0.8, 0.04, -0.8));
    for (let i = 0; i < 30; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
    e.body.setLinvel({ x: 1.2, y: 0, z: 0 }, true);
    e.body.setAngvel({ x: 0, y: 0, z: -1.2 / e.r }, true);
    const x0 = e.body.translation().x;
    for (let i = 0; i < 6 * 120; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
    const v = e.body.linvel();
    expect(Math.hypot(v.x, v.z), 'it stopped').toBeLessThan(0.02);
    const went = e.body.translation().x - x0;
    // v² / 2a with a ≈ 0.6 m/s² (and a little sliding at the start): about a metre, not across the whole field
    expect(went).toBeGreaterThan(0.6);
    expect(went).toBeLessThan(1.6);
    sim.dispose();
  });
});

describe.skipIf(!real)('Live Test servos', () => {
  // a goBILDA Compact ServoBlock (hub-shaft) holding a 2000 Series Dual Mode servo, a 72 mm gecko wheel on its hub
  const servoBlock = (): PlacedInstance[] => {
    const I = (instanceId: string, sku: string, position: number[], q: number[]): PlacedInstance => ({ instanceId, sku, position: position as [number, number, number], quaternion: q as [number, number, number, number], hidden: false, ghosted: false });
    return [
      I('BLOCK', '3217-0001-2501', [0, 0, 0], [0, 0, 0, 1]),
      I('SERVO', '2000-0025-0003', [0, 14, -12], [0, -0.7071068, 0, 0.7071068]),
      I('WHEEL', '3613-0014-0072', [0, 35, -12], [-0.5, -0.5, 0.5, 0.5]),
    ];
  };
  it('a ServoBlock is the servo’s mount, not its output: the wheel on the hub spins, the block stays put', () => {
    const rig = buildRig(servoBlock(), cat);
    const s = rig.actuators.find((a) => a.instanceId === 'SERVO')!;
    const bodyOf = (id: string) => rig.bodies.find((b) => b.parts.some((p) => p.instanceId === id))!;
    expect(bodyOf('BLOCK').id, 'block rides with the servo housing').toBe(bodyOf('SERVO').id);
    expect(bodyOf('WHEEL').id).not.toBe(bodyOf('BLOCK').id);
    expect(bodyOf('WHEEL').drive?.actuator).toBe(s.id);
    // a Dual Mode servo turning a roller: continuous rotation by default
    expect(s.continuous).toBe(true);
    expect(s.role).toBe('spinner');
    expect(s.label).toMatch(/Servo roller/);
  });
  it('a wheel screwed onto the ServoBlock hub still turns with the servo (the hub screws aren’t the frame)', () => {
    const I = (instanceId: string, sku: string, position: number[], q: number[]): PlacedInstance => ({ instanceId, sku, position: position as [number, number, number], quaternion: q as [number, number, number, number], hidden: false, ghosted: false });
    const q = [0, -0.7071068, 0, 0.7071068];
    const list = [
      ...servoBlock(),
      I('S1', '2800-0004-0009', [0, 34.9, -23.31], q),
      I('S2', '2800-0004-0009', [11.31, 34.9, -12], q),
      I('S3', '2800-0004-0009', [0, 34.9, -0.69], q),
      I('S4', '2800-0004-0009', [-11.31, 34.9, -12], q),
    ];
    const rig = buildRig(list, cat);
    const s = rig.actuators.find((a) => a.instanceId === 'SERVO')!;
    const bodyOf = (id: string) => rig.bodies.find((b) => b.parts.some((p) => p.instanceId === id))!;
    expect(s.label).not.toMatch(/nothing attached/);
    expect(bodyOf('WHEEL').id).not.toBe(bodyOf('BLOCK').id);
    expect(bodyOf('WHEEL').drive?.actuator).toBe(s.id);
    expect(bodyOf('S1').id, 'the screws turn with the wheel').toBe(bodyOf('WHEEL').id);
  });
  it('a servo set to Position turns to the angle you dial, at its own speed; set to CR it spins', async () => {
    const list = servoBlock();
    const pos = buildRig(list, cat, { servoModes: { SERVO: 'position' } });
    const s = pos.actuators.find((a) => a.instanceId === 'SERVO')!;
    expect(s.continuous).toBe(false);
    expect(s.role).toBe('arm');
    expect(s.rangeDeg).toBe(300);
    const R = await loadRapier();
    const sim = new Sim(R, pos, cat, () => null);
    const at = () => sim.telemetry().angles[s.id];
    for (let i = 0; i < 12; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {}, target: { [s.id]: 90 } }, 1 / 120);
    const early = Math.abs(at());
    expect(early, 'still on its way (600°/s)').toBeLessThan(80);
    for (let i = 0; i < 120; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {}, target: { [s.id]: 90 } }, 1 / 120);
    expect(Math.abs(at())).toBeCloseTo(90, 0);
    // past its range it stops at the end (±150°)
    for (let i = 0; i < 240; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {}, target: { [s.id]: 400 } }, 1 / 120);
    expect(Math.abs(at())).toBeCloseTo(150, 0);
    sim.dispose();
    const cr = buildRig(list, cat, { servoModes: { SERVO: 'cr' } }).actuators.find((a) => a.instanceId === 'SERVO')!;
    expect(cr.continuous).toBe(true);
    expect(cr.role).toBe('spinner');
  });
});

describe.skipIf(!real)('Live Test custom parts', () => {
  // a 4 mm printed plate, modelled from a corner (as most STLs are): its origin is not its centre
  const T = 4, W = 120;
  const plateTris = (L: number) => {
    const a = [0, 0, 0], b = [L, T, W];
    const v = (i: number) => [i & 1 ? b[0] : a[0], i & 2 ? b[1] : a[1], i & 4 ? b[2] : a[2]];
    const out: number[] = [];
    for (const [p, q, r, s] of [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]) out.push(...v(p), ...v(q), ...v(r), ...v(p), ...v(r), ...v(s));
    return new Float32Array(out);
  };
  it('an uploaded part drawn from a corner sits where its mesh is, and a fast ball can’t sink into it', async () => {
    const { withMeshBounds } = await import('../../services/robotCheck');
    const { setVisual } = await import('../../services/assetLoader');
    const { Box3: B3, BufferGeometry, Float32BufferAttribute, MeshStandardMaterial } = await import('three');
    // laid flat across the top of the example robot's frame, the whole length of it
    const list = buildExampleRobot(cat);
    const boxes = list.flatMap((i) => {
      const p = cat[i.sku];
      return p.bounds && !isHardware(p) && p.category !== 'Wheels' ? [new B3(new Vector3(...p.bounds[0]), new Vector3(...p.bounds[1])).applyMatrix4(instanceMatrix(i))] : [];
    });
    const all = boxes.reduce((u, b) => u.union(b), new B3());
    const mid = all.getCenter(new Vector3());
    const L = Math.round(all.max.x - all.min.x);
    let top = -Infinity;
    // (on the screw heads too)
    for (const i of list) {
      const p = cat[i.sku];
      if (!p.bounds || p.category === 'Wheels') continue;
      const b = new B3(new Vector3(...p.bounds[0]), new Vector3(...p.bounds[1])).applyMatrix4(instanceMatrix(i));
      if (b.min.z < mid.z + W / 2 && b.max.z > mid.z - W / 2) top = Math.max(top, b.max.y);
    }
    const tri = plateTris(L);
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(tri, 3));
    g.computeBoundingBox();
    // saved by an older version: its size only, no bounds
    const plate: CatalogPart = { sku: '9000-4242-0001', name: 'Printed shelf', category: 'Custom', isCustom: true, dimensions: [L, T, W], massGrams: 30, priceUsd: 0, snapPoints: [] };
    setVisual(plate.sku, { meshes: [{ geometry: g, material: new MeshStandardMaterial() }], source: 'custom', bounds: g.boundingBox!.clone() });
    const c2 = withMeshBounds({ ...cat, [plate.sku]: plate });
    expect(c2[plate.sku].bounds).toEqual([[0, 0, 0], [L, T, W]]);
    // tilted up 35° like a ramp, its low edge resting on the frame
    const tilt = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), (35 * Math.PI) / 180);
    const origin = new Vector3(all.min.x, top - 0.5, mid.z - W / 2);
    const inst: PlacedInstance = { instanceId: 'SHELF', sku: plate.sku, position: origin.toArray() as [number, number, number], quaternion: [tilt.x, tilt.y, tilt.z, tilt.w], hidden: false, ghosted: false };
    const rig = buildRig0([...list, inst], c2);
    expect(rig.bodies.some((b) => b.parts.some((p) => p.instanceId === 'SHELF')), rig.notes.join(' | ')).toBe(true);
    expect(rig.notes.join(' ')).not.toMatch(/below the drive wheels|doesn’t touch the robot/);
    const R = await loadRapier();
    const sim = new Sim(R, rig, c2, (p) => (p.sku === plate.sku ? { triangles: tri } : null));
    for (let i = 0; i < 30; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
    const M = sim.chassisMatrix();
    const local = (x: number, y: number, z: number) => new Vector3(x, y, z).applyQuaternion(tilt).add(origin);
    const surf = local(120, T, W / 2).multiplyScalar(0.001).applyMatrix4(M);
    const up = local(120, T + 1, W / 2).multiplyScalar(0.001).applyMatrix4(M).sub(surf).normalize();
    // a ball flung at it by a transfer at 3.6 m/s (30 mm a step), 4 mm short of touching
    const e = sim.addElement('pollen', surf.clone().addScaledVector(up, 0.0356 * 0.95 + 0.004));
    let deepest = Infinity;
    for (let i = 0; i < 20; i++) {
      if (i < 2) e.body.setLinvel({ x: -up.x * 3.6, y: -up.y * 3.6, z: -up.z * 3.6 }, true);
      sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
      const p = e.body.translation();
      deepest = Math.min(deepest, new Vector3(p.x, p.y, p.z).sub(surf).dot(up));
    }
    expect(deepest, 'the ball stops on the plate (it doesn’t sink 2 cm in, or through)').toBeGreaterThan(0.0356 * 0.95 - 0.006);
    sim.dispose();
  });
});

describe.skipIf(!real)('Live Test swerve', () => {
  it('4 swerve modules (a servo steers each, a motor rolls each wheel): drives, strafes without turning, and turns on the spot', async () => {
    const frame = buildExampleRobot(cat).filter((i) => i.sku.startsWith('1120-'));
    const parts = frame.map((inst) => ({ instanceId: inst.instanceId, sku: inst.sku, part: cat[inst.sku], inst }));
    type B = ReturnType<typeof buildRig>['bodies'][number];
    type A = ReturnType<typeof buildRig>['actuators'][number];
    const bodies: B[] = [{ id: 0, parts, mass: parts.reduce((s, p) => s + p.part.massGrams, 0), parent: null, round: false, wheels: [], rollers: [], label: 'Chassis' }];
    const actuators: A[] = [];
    const corners = [[-144, -200], [144, -200], [-144, 200], [144, 200]];
    corners.forEach(([x, z], k) => {
      const c = new Vector3(x, 48, z);
      const sid = bodies.length;
      actuators.push({ id: actuators.length, kind: 'servo', instanceId: `S${k}`, name: 'servo', body: sid, role: 'steer', label: `Steer ${k + 1}`, freeRadS: 6, stallNm: 2.5 });
      bodies.push({ id: sid, parts: [], mass: 0, parent: 0, axis: new Vector3(0, 1, 0), pivot: c.clone(), drive: { actuator: actuators.length - 1, ratio: 1 }, round: false, wheels: [], rollers: [], label: 'Steer' });
      actuators.push({ id: actuators.length, kind: 'motor', instanceId: `M${k}`, name: 'motor', body: sid + 1, role: 'drive', label: `Drive ${k + 1}`, freeRadS: 32.7, stallNm: 2.4 });
      bodies.push({
        id: sid + 1, parts: [], mass: 0, parent: sid, axis: new Vector3(1, 0, 0), pivot: c.clone(), drive: { actuator: actuators.length - 1, ratio: 1 }, round: true, rollers: [], label: 'Drive',
        wheels: [{ instanceId: `W${k}`, info: { radius: 48, width: 30, mecanum: 0, omni: false, squish: 1, grip: 1 }, centre: c.clone(), axle: new Vector3(1, 0, 0), steer: sid }],
      });
    });
    const rig = { bodies, actuators, couplings: [], groundY: 0, mass: 6000, cog: new Vector3(0, 70, 0), drive: { kind: 'swerve' as const, wheels: 4, motors: 4 }, chains: [], notes: [], detached: [] };
    const R = await loadRapier();
    const run = (cmd: { fwd?: number; strafe?: number; turn?: number }, sec: number) => {
      const sim = new Sim(R, rig, cat, () => null);
      for (let i = 0; i < 60; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
      const p0 = sim.chassis.translation();
      const s0 = { x: p0.x, z: p0.z };
      for (let i = 0; i < sec * 120; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {}, ...cmd }, 1 / 120);
      const p = sim.chassis.translation(), q = sim.chassis.rotation();
      const { fwd, right } = sim.frontAxes();
      const d = { x: p.x - s0.x, z: p.z - s0.z };
      const out = { along: d.x * fwd.x + d.z * fwd.z, side: d.x * right.x + d.z * right.z, yaw: (2 * Math.atan2(q.y, q.w) * 180) / Math.PI };
      sim.dispose();
      return out;
    };
    const f = run({ fwd: 1 }, 1);
    expect(f.along).toBeGreaterThan(0.6);
    expect(Math.abs(f.yaw)).toBeLessThan(5);
    const s = run({ strafe: 1 }, 1.2);
    expect(Math.abs(s.side), JSON.stringify(s)).toBeGreaterThan(0.5);
    expect(Math.abs(s.yaw)).toBeLessThan(8);
    const t = run({ turn: 1 }, 0.8);
    expect(Math.abs(t.yaw), JSON.stringify(t)).toBeGreaterThan(30);
    expect(Math.hypot(t.along, t.side)).toBeLessThan(0.15);
  });
});

describe.skipIf(!real)('assembly library', () => {
  it('every assembly builds from real parts, fully fastened, relative to its base', async () => {
    const { ASSEMBLIES, assemblyParts, placeAssembly } = await import('../assemblies');
    for (const a of ASSEMBLIES) {
      const parts = assemblyParts(a, cat);
      expect(parts.length, a.id).toBeGreaterThan(3);
      expect(parts[0].position.every((v) => Math.abs(v) < 1e-6), `${a.id}: base at the origin`).toBe(true);
      expect(new Set(parts.map((p) => p.groupId)).size).toBe(1);
      expect(parts.some((p) => p.sku.startsWith('2800-')), `${a.id}: screwed together`).toBe(true);
      // placed somewhere else, turned: same shape
      const placed = placeAssembly(parts, [100, 50, -30], [0, Math.SQRT1_2, 0, Math.SQRT1_2], a.name);
      expect(placed[0].position).toEqual([100, 50, -30]);
      expect(new Set(placed.map((p) => p.instanceId)).size).toBe(parts.length);
    }
  });
  it('Live Test reads each mechanism: intake spins, flywheel shoots, the arm is an arm, the turret is a turret', async () => {
    const { ASSEMBLIES, assemblyParts, placeAssembly } = await import('../assemblies');
    const robot = buildExampleRobot(cat);
    const role = (id: string) => {
      const a = ASSEMBLIES.find((x) => x.id === id)!;
      // on top of the tank example's cross member (in the air beside it is fine: keepDetached)
      const list = [...robot, ...placeAssembly(assemblyParts(a, cat), [0, 300, 0], [0, 0, 0, 1], a.name)];
      const rig = buildRig(list, cat);
      return rig.actuators.filter((x) => x.role !== 'drive').map((x) => x.role);
    };
    expect(role('intake-gecko')).toEqual(['spinner']);
    expect(role('flywheel')).toEqual(['spinner']);
    expect(role('arm')).toEqual(['arm']);
    expect(role('turret')).toEqual(['turret']);
  });
});

describe.skipIf(!real)('match practice (BIOBUZZ scoring)', () => {
  it('runs AUTO → TELEOP, scores LEAVE, a HIVE TIP, up-CELL balls, an owned FLOWER and PARK; the robot is held between periods', async () => {
    const { Match, AUTO_LEN, TRANSITION_LEN, TELEOP_LEN, START } = await import('../../sim/match');
    const { gameLayout, FLOWERS, FLOWER, ZONES, HIVE } = await import('../../sim/field');
    const list = buildExampleRobot(cat, 'mecanum');
    const rig = buildRig(list, cat);
    const R = await loadRapier();
    const sim = new Sim(R, rig, cat, () => null, { field: 'game' });
    const m = new Match();
    m.start(sim, 'red', () => {
      for (const e of gameLayout()) sim.addElement(e.kind, e.p);
    });
    expect(m.phase).toBe('countdown');
    expect(m.enabled()).toBe(false);
    for (let i = 0; i < 360; i++) m.update(sim, 1 / 120);
    expect(m.phase).toBe('auto');
    expect(m.enabled()).toBe(true);
    // drive off the start line during AUTO (LEAVE)
    for (let i = 0; i < 120; i++) {
      sim.step({ fwd: -1, strafe: 0, turn: 0, act: {} }, 1 / 120);
      m.update(sim, 1 / 120);
    }
    m.update(sim, AUTO_LEN);
    expect(m.phase).toBe('transition');
    m.update(sim, TRANSITION_LEN);
    expect(m.phase).toBe('teleop');
    // a TIP of the red HIVE during TELEOP: 20
    sim.game!.hives[0].tips++;
    m.update(sim, 1 / 120);
    // 3 POLLEN in red's up CELL (2 each), a red NECTAR on top of a POLLEN in a FLOWER (owned: 2 per ball + bottom 5)
    sim.removeElements();
    const up = sim.game!.upCell('red');
    for (let k = 0; k < 3; k++) sim.addElement('pollen', up.clone().add(new (await import('three')).Vector3((k - 1) * 0.07, 0, 0)));
    const f = FLOWERS[0];
    const { Vector3 } = await import('three');
    sim.addElement('pollen', new Vector3(f.x, FLOWER.midY1 + 0.05, f.z));
    sim.addElement('nectarRed', new Vector3(f.x, FLOWER.midY1 + 0.15, f.z));
    for (let i = 0; i < 60; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
    // PARK: drop the robot in red's LOADING ZONE
    const L = ZONES.loading.red;
    sim.placeAt(new Vector3((L.x0 + L.x1) / 2 + 0.15, 0, (L.z0 + L.z1) / 2), new Vector3(1, 0, 0));
    for (let i = 0; i < 30; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
    m.update(sim, TELEOP_LEN);
    expect(m.phase).toBe('post');
    expect(m.enabled()).toBe(false);
    const s = m.final!.red;
    expect(s.leave).toBe(3);
    expect(s.teleTips).toBe(20);
    expect(s.cell, JSON.stringify(s)).toBe(6);
    expect(s.flower, JSON.stringify(s)).toBe(4);
    expect(s.bottom).toBe(5);
    expect(s.park).toBe(5);
    expect(s.total).toBe(3 + 20 + 6 + 4 + 5 + 5);
    void START;
    void HIVE;
    sim.dispose();
  });
  it('a defence robot drives in between you and your HIVE, and it is solid (you push it, it pushes back)', async () => {
    const { DefenseBot } = await import('../../sim/defenseBot');
    const list = buildExampleRobot(cat, 'tank');
    const rig = buildRig(list, cat);
    const R = await loadRapier();
    const sim = new Sim(R, rig, cat, () => null, { field: 'game' });
    sim.removeElements();
    const bot = new DefenseBot(sim, 'red');
    for (let i = 0; i < 360; i++) {
      bot.update(1 / 120);
      sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
    }
    const me = sim.com.clone().applyMatrix4(sim.chassisMatrix());
    const b = bot.pose().p;
    // red's robot (x ≈ −1.3) shoots at the red HIVE (x < 0 side of the frame): the blue bot sits between them
    expect(Math.hypot(b.x - me.x, b.z - me.z), `bot ${b.toArray()} me ${me.toArray()}`).toBeLessThan(1.0);
    expect(b.x).toBeGreaterThan(me.x);
    // drive into it: we don't go through it
    for (let i = 0; i < 240; i++) {
      bot.update(1 / 120);
      sim.step({ fwd: 1, strafe: 0, turn: 0, act: {} }, 1 / 120);
    }
    const me2 = sim.com.clone().applyMatrix4(sim.chassisMatrix());
    const b2 = bot.pose().p;
    expect(me2.x).toBeLessThan(b2.x);
    bot.dispose();
    sim.dispose();
  });
});

describe.skipIf(!real)('autonomous builder', () => {
  const run = async (kind: 'mecanum' | 'tank', steps: import('../../sim/auto').AutoStep[], sec = 12) => {
    const { AutoRunner, plan, robotPose } = await import('../../sim/auto');
    const list = buildExampleRobot(cat, kind);
    const rig = buildRig(list, cat);
    const R = await loadRapier();
    const sim = new Sim(R, rig, cat, () => null);
    sim.removeElements();
    for (let i = 0; i < 60; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
    const start = robotPose(sim);
    const want = plan({ steps }, start).at(-1)!.pose;
    const runner = new AutoRunner(sim, rig, { steps }, kind === 'mecanum');
    let t = 0;
    while (!runner.done && t < sec) {
      sim.step(runner.cmd(1 / 120), 1 / 120);
      t += 1 / 120;
    }
    const got = robotPose(sim);
    sim.dispose();
    return { want, got, t, done: runner.done };
  };
  const herr = (a: number, b: number) => Math.abs(((((a - b + 180) % 360) + 360) % 360) - 180);
  it('mecanum: drive, turn, strafe and drive-to-point end where the plan says (within 1.5 in / 4°)', async () => {
    const r = await run('mecanum', [
      { kind: 'drive', inches: 24, speed: 0.8 },
      { kind: 'turn', deg: 90, speed: 0.8 },
      { kind: 'strafe', inches: 12, speed: 0.8 },
      { kind: 'wait', seconds: 0.3 },
      { kind: 'goto', x: -10, y: 20, heading: 45, speed: 0.8 },
    ]);
    expect(r.done, JSON.stringify(r)).toBe(true);
    expect(Math.hypot(r.got.x - r.want.x, r.got.y - r.want.y), JSON.stringify(r)).toBeLessThan(1.5);
    expect(herr(r.got.h, r.want.h)).toBeLessThan(4);
  });
  it('tank: drives and turns to a point without strafing', async () => {
    const r = await run('tank', [
      { kind: 'drive', inches: 20, speed: 0.8 },
      { kind: 'goto', x: 0, y: 24, heading: 90, speed: 0.7 },
    ], 15);
    expect(r.done, JSON.stringify(r)).toBe(true);
    expect(Math.hypot(r.got.x - r.want.x, r.got.y - r.want.y), JSON.stringify(r)).toBeLessThan(2);
    expect(herr(r.got.h, r.want.h), JSON.stringify(r)).toBeLessThan(5);
  });
  it('exports a RoadRunner 1.0 OpMode with every move and mechanism', async () => {
    const { toJava } = await import('../../sim/auto');
    const j = toJava(
      { steps: [{ kind: 'drive', inches: 24, speed: 1 }, { kind: 'mech', label: 'Intake', power: 1, seconds: 1.5, wait: true }, { kind: 'turn', deg: -90, speed: 1 }, { kind: 'turret', deg: 45 }] },
      { x: -50, y: 0, h: 0 },
      { name: 'Red Auto', strafes: true, mechanisms: ['Intake'] },
    );
    expect(j).toContain('public class RedAuto extends LinearOpMode');
    expect(j).toContain('MecanumDrive drive = new MecanumDrive(hardwareMap, beginPose)');
    expect(j).toContain('.strafeToLinearHeading(new Vector2d(-26.0, 0.0), Math.toRadians(0.0))');
    expect(j).toContain('hardwareMap.get(DcMotorEx.class, "intake")');
    expect(j).toContain('.turnTo(Math.toRadians(-90.0))');
    expect(j).toContain('turretTo(45.0)');
  });
});

// ---------------------------------------------------------------- printed intake bars (user report, robot 403529)
describe.skipIf(!real)('passive intake bars on a pivot shaft, a cross shaft through their far ends', () => {
  // two printed bars (only 14 mm bearing holes, 224 mm apart) lying flat against the outside of two 7-hole channels,
  // each on a short REX shaft turning in bearings in its channel; a 432 mm shaft across their far ends
  const BAR: CatalogPart = {
    sku: '9000-1138-0001', name: 'Intake Bars 1.0', category: 'Custom', isCustom: true, dimensions: [248.96, 24.99, 5], massGrams: 25, priceUsd: 0,
    bounds: [[-124.478, -12.496, -2.5], [124.478, 12.496, 2.5]],
    snapPoints: ([[112, 'c1'], [-112, 'c2']] as const).flatMap(([x, h]) => [1, -1].map((s) => ({ id: `${h}${s > 0 ? 'a' : 'b'}`, type: 'bearing_14mm', position: [x, 0, 1.5 * s], normal: [0, 0, s], depth: 3, holeId: h }) as SnapPoint)),
  };
  const R = (q: number[]) => q as [number, number, number, number];
  const at = (id: string, sku: string, position: [number, number, number], q: number[]): PlacedInstance => ({ instanceId: id, sku, position, quaternion: R(q), hidden: false, ghosted: false });
  const h = Math.SQRT1_2;
  const list = (): PlacedInstance[] => [
    at('CH1', '1120-0007-0192', [-200, 144, 352], [0, 0, h, h]),
    at('CH2', '1120-0007-0192', [-200, 144, 40], [0, 0, h, h]),
    at('BAR1', BAR.sku, [-88, 168, 67], [0, 0, 0, 1]),
    at('BAR2', BAR.sku, [-88, 168, 325], [0, 0, 0, 1]),
    at('b1', '1611-0514-4008', [-200, 168, 69], [h, 0, 0, h]),
    at('b2', '1611-0514-4008', [-200, 168, 61], [-h, 0, 0, h]),
    at('b3', '1611-0514-4008', [-200, 168, 19], [0, h, h, 0]),
    at('S1', '2106-4008-0640', [-200, 168, 42], [0.707099, 0.003338, 0.003338, 0.707099]),
    at('CROSS', '2106-4008-4320', [24, 168, 210], [0.5, 0.5, 0.5, 0.5]),
    at('b4', '1611-0514-4008', [24, 168, 69], [h, 0, 0, h]),
    at('b5', '1611-0514-4008', [24, 168, 323], [0, h, -h, 0]),
    at('b6', '1611-0514-4008', [-200, 168, 323], [0, h, -h, 0]),
    at('b7', '1611-0514-4008', [-200, 168, 373], [0, h, -h, 0]),
    at('b8', '1611-0514-4008', [-200, 168, 331], [h, 0, 0, h]),
    at('S2', '2106-4008-0640', [-200, 168, 350], [-0.003338, -0.707099, 0.707099, 0.003338]),
    // the two channels are one frame (on the robot: bolted to its chassis)
    { ...at('TIE', 'ZT-100', [-200, 120, 196], [0, 0, 0, 1]), tie: { a: ['CH1', ''], b: ['CH2', ''] } },
  ];
  it('swing together as one free pivot (not held flat against the channels)', () => {
    const c = { ...cat, [BAR.sku]: BAR };
    const rig = buildRig(list(), c);
    const bodyOf = (id: string) => rig.bodies.find((b) => b.parts.some((p) => p.instanceId === id))!;
    const bar = bodyOf('BAR1');
    expect(bar.id, 'both bars are one piece (the cross shaft ties them)').toBe(bodyOf('BAR2').id);
    expect(bar.id).not.toBe(bodyOf('CH2').id);
    expect(bar.passive, rig.notes.join(' | ')).toBe(true);
    expect(Math.abs(bar.axis!.z)).toBeCloseTo(1, 3);
    expect(bar.pivot!.x).toBeCloseTo(-200, 0);
  });
});
