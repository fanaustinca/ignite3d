// The "Pollinator" test robot (tests/fixtures/pollinator.build.json): a full FTC robot that exercises the snap /
// fasten / chain / tubing / custom-part / Live Test code paths together. Each test pins a bug it turned up.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { Vector3 } from 'three';
import type { CatalogPart, PlacedInstance, SnapPoint } from '../../types/cad';
import { BUILTIN_CATALOG, USING_REAL_CATALOG } from '../../data/catalog';
import { buildRig } from './rig';
import { planJointFasteners } from '../../store/useCadStore';
import { CHAIN_PARTS } from '../chain';
import { tubingPart } from '../tubing';
import { mateTransform, worldSnaps } from '../snap';
import { rankAnchors } from '../placement';
import { loadRapier, Sim } from '../../sim/engine';

const PARTS = 'public/parts';
const FIX = 'tests/fixtures/pollinator.build.json';
const real = USING_REAL_CATALOG && existsSync(`${PARTS}/1504-0032-0040.json`) && existsSync(FIX);
const cat: Record<string, CatalogPart> = {};
let list: PlacedInstance[] = [];
if (real) {
  for (const p of BUILTIN_CATALOG) {
    const f = `${PARTS}/${p.sku}.json`;
    cat[p.sku] = existsSync(f) ? { ...p, snapPoints: (JSON.parse(readFileSync(f, 'utf8')) as { snapPoints: SnapPoint[] }).snapPoints } : p;
  }
  const fx = JSON.parse(readFileSync(FIX, 'utf8')) as { instances: PlacedInstance[]; custom: CatalogPart[] };
  list = fx.instances;
  for (const c of fx.custom) cat[c.sku] = c;
  for (const c of CHAIN_PARTS) cat[c.sku] = c;
  for (const i of list) if (i.sku.startsWith('ST-') && !cat[i.sku]) cat[i.sku] = tubingPart(i.sku)!;
}
const MOTOR = '5203-2402-0019';

describe.skipIf(!real)('Pollinator test robot', () => {
  it('upright drive motors on 1504 pattern spacers drive their miter-geared wheels (the spacers are the mount, not the output)', () => {
    const rig = buildRig(list, cat);
    expect(rig.drive.kind, rig.notes.join(' | ')).toBe('mecanum');
    expect(rig.drive.motors).toBe(4);
    expect(rig.notes.join(' ')).not.toMatch(/can’t turn|no motor drives it/);
    expect(rig.couplings.filter((c) => c.kind === 'miter').length).toBe(4);
  });

  it('drive labels follow the robot’s front (toward the intake, +X here), and the fast roller past the intake is the Shooter', () => {
    const rig = buildRig(list, cat);
    const at = (label: string) => {
      const a = rig.actuators.find((x) => x.label === label);
      expect(a, `${label} in ${rig.actuators.map((x) => x.label).join(', ')}`).toBeTruthy();
      return list.find((i) => i.instanceId === a!.instanceId)!.position;
    };
    // forward = +X (intake side), right = +Z
    const fl = at('Drive front-left'), br = at('Drive back-right');
    expect(fl[0]).toBeGreaterThan(0);
    expect(fl[2]).toBeLessThan(0);
    expect(br[0]).toBeLessThan(0);
    expect(br[2]).toBeGreaterThan(0);
    expect(rig.actuators.filter((a) => a.role === 'spinner').map((a) => a.label).sort()).toEqual(['Intake', 'Shooter', 'Transfer']);
  });

  it('Fasten Joint never puts a nut or screw head between a pattern spacer and the motor standing on it', () => {
    const added = planJointFasteners(list, cat, null, 4).added;
    const motors = list.filter((i) => i.sku === MOTOR && Math.abs(i.position[1] - 72) < 20);
    expect(motors.length).toBe(4);
    for (const m of motors) {
      // spacers sit between the rail flange (y 72) and the motor face; only the motor's own 4 screws may come through
      const inStack = added.filter((a) => Math.hypot(a.position[0] - m.position[0], a.position[2] - m.position[2]) < 18 && a.position[1] > 72.5 && a.position[1] < m.position[1] + 0.5);
      expect(inStack.map((a) => a.sku)).toEqual([]);
      const screws = added.filter((a) => a.sku.startsWith('2800-') && Math.abs(Math.abs(a.position[0] - m.position[0]) - 8) < 0.1 && Math.abs(Math.abs(a.position[2] - m.position[2]) - 8) < 0.1);
      expect(screws.length, 'the motor is screwed down through both spacers').toBe(4);
      expect(screws.every((s) => s.position[1] < 72), 'heads under the rail flange').toBe(true);
    }
  });

  it('…and when the spacers are bolted to the rail but the motor sits turned on them, the spacer-to-rail screws are not put where the motor face covers them', async () => {
    const { Quaternion } = await import('three');
    // turn each drive motor 45° about its shaft: its 16 mm pattern no longer meets the spacers' holes, which now line
    // up with the rail flange's hole circle instead (the case that put nuts inside the motor before)
    const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 4);
    const spacers = list.filter((i) => i.sku === '1504-0032-0040');
    const turned = list.map((i) => (spacers.includes(i) ? { ...i, quaternion: new Quaternion(...i.quaternion).premultiply(turn).toArray() as [number, number, number, number] } : i));
    const added = planJointFasteners(turned, cat, null, 4).added;
    for (const m of turned.filter((i) => i.sku === MOTOR && Math.abs(i.position[1] - 72) < 20)) {
      const inStack = added.filter((a) => Math.hypot(a.position[0] - m.position[0], a.position[2] - m.position[2]) < 18 && a.position[1] > 72.5 && a.position[1] < m.position[1] + 0.5);
      expect(inStack.map((a) => a.sku), 'no nut / head between the spacers and the motor face').toEqual([]);
    }
  });

  it('the printed hood snaps the right way up on the first try: its 8 tab holes on both walls beat 8 holes on one wall turned 90°', () => {
    const hood = cat['9000-7001-0001'];
    const placed = list.find((i) => i.sku === hood.sku)!;
    const wall = list.find((i) => i.sku === '1120-0014-0360' && i.position[2] < 0)!;
    const target = worldSnaps(wall, cat[wall.sku]).find((w) => w.snap.type === 'm4_hole' && w.pos.distanceTo(new Vector3(-164, 72, -80)) < 0.05 && w.normal.y < -0.99)!;
    expect(target).toBeTruthy();
    const all = list.filter((i) => i.sku !== hood.sku && cat[i.sku]).flatMap((i) => worldSnaps(i, cat[i.sku]));
    const ranked = rankAnchors(hood.snapPoints, target, hood, all);
    const m = mateTransform(ranked[0].anchor, target, (ranked[0].k * Math.PI) / 2);
    expect(m.position.distanceTo(new Vector3(...placed.position))).toBeLessThan(0.05);
    expect(Math.abs(m.quaternion.w)).toBeCloseTo(1, 4);
  });

  it('Live Test: a POLLEN in front is picked up, carried back and shot up off the hood', async () => {
    const rig = buildRig(list, cat);
    const R = await loadRapier();
    const meshes = JSON.parse(readFileSync('tests/fixtures/pollinator.meshes.json', 'utf8')) as Record<string, number[]>;
    const sim = new Sim(R, rig, cat, (p) => (meshes[p.sku] ? { triangles: new Float32Array(meshes[p.sku]) } : null));
    const act: Record<number, number> = {};
    for (const a of rig.actuators) if (a.role === 'spinner') act[a.id] = sim.inSign[a.id] ?? 1;
    for (let i = 0; i < 60; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
    const M = sim.chassisMatrix();
    const fw = sim.frontAxes().fwd.clone().transformDirection(M);
    const at = sim.com.clone().applyMatrix4(M).addScaledVector(fw, 0.32);
    at.y = 0.0356;
    const el = sim.addElement('pollen', at);
    let peak = 0, minAlong = Infinity;
    for (let i = 0; i < 480; i++) {
      sim.step({ fwd: i < 200 ? 0.25 : 0, strafe: 0, turn: 0, act }, 1 / 120);
      const p = el.body.translation();
      peak = Math.max(peak, p.y);
      const local = new Vector3(p.x, p.y, p.z).applyMatrix4(sim.chassisMatrix().clone().invert());
      minAlong = Math.min(minAlong, local.x);
    }
    sim.dispose();
    expect(minAlong, 'the ball went in under the intake and back to the shooter (CAD x < -0.03 m)').toBeLessThan(-0.03);
    expect(peak, 'shot up off the hood').toBeGreaterThan(0.15);
  }, 60000);
});

describe.skipIf(!real)('printed parts and turret bases that just sit on something', () => {
  // (a user's turret: the goBILDA turret rested on blocks with its holes 3 mm off theirs and no screws drawn, and a
  // printed turret top sat on the turntable with its holes between the turntable's — so the whole turret hung off the
  // one shooter shaft through the printed top, and fell)
  it('a turret base resting on a plate rides with it, and a printed top resting on the turntable turns with it', async () => {
    const { Quaternion } = await import('three');
    const TUR = '3208-0004-0001', PL = '1116-0040-0072';
    const top: CatalogPart = {
      sku: '9000-0000-0042', name: 'Printed turret top', category: 'Custom', isCustom: true, massGrams: 60, priceUsd: 2,
      bounds: [[-150, 10.3, -55], [-42, 60, 55]],
      snapPoints: [
        ...[-1, 1].flatMap((sx) => [-1, 1].map((sz, k) => ({ id: `t${sx}${k}`, type: 'm4_hole' as const, position: [-96 + sx * 43, 10.3, sz * 43] as [number, number, number], normal: [0, -1, 0] as [number, number, number] }))),
        // the shooter shaft runs through it
        ...[-1, 1].map((sz) => ({ id: `b${sz}`, type: 'bearing_14mm' as const, position: [-96, 40, sz * 55] as [number, number, number], normal: [0, 0, sz] as [number, number, number] })),
      ],
    };
    const c2 = { ...cat, [top.sku]: top };
    const I = (instanceId: string, sku: string, position: [number, number, number]): PlacedInstance => ({ instanceId, sku, position, quaternion: [0, 0, 0, 1], hidden: false, ghosted: false });
    // (two plates bolted face to face: the robot the turret stands on)
    const shaftQ = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), new Vector3(0, 0, 1)).toArray() as [number, number, number, number];
    const insts = [I('plate', PL, [-64, -11.25, 4]), I('plate2', PL, [-64, -13.75, 4]), I('tur', TUR, [0, 0, 0]), I('top', top.sku, [0, 0, 0]), { ...I('shaft', '2106-4008-1200', [-96, 40, 0]), quaternion: shaftQ }];
    const rig = buildRig(insts, c2, { keepDetached: true });
    const body = (id: string) => rig.bodies.find((b) => b.parts.some((p) => p.instanceId === id))!;
    expect(body('tur#base').id, 'the base sits on the plate').toBe(body('plate').id);
    expect(body('top').id, 'the printed top turns with the turntable').toBe(body('tur#ring').id);
    expect(body('top').passive).toBeFalsy();
    expect(body('tur#ring').parent).toBe(body('plate').id);
    // Turn turret (CAD): what rides on the turntable turns about the turret axis, the base / plate stay
    const { turretRiders, turnTurretMap } = await import('../turretPose');
    const r = turretRiders(insts, c2, 'tur')!;
    expect([...r.ids].sort()).toEqual(['shaft', 'top']);
    const map = turnTurretMap(insts, r, 90);
    expect(map.plate).toBeUndefined();
    const topPos = map.top.position;
    // the top's origin (turret origin) swings round the ring centre (x −96) by 90°
    expect(Math.hypot(topPos[0] - -96, topPos[2])).toBeCloseTo(96, 3);
  });
});
