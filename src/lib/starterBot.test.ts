// goBILDA StarterBot (mecanum) example, built against the real goBILDA catalogue.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { Vector3 } from 'three';
import type { CatalogPart, SnapPoint } from '../types/cad';
import { BUILTIN_CATALOG, USING_REAL_CATALOG } from '../data/catalog';
import { buildExampleRobot, EXAMPLE_KINDS } from './example';
import { STARTERBOT_SKUS } from './starterBot';
import { robotBounds, sizeCheck } from './metrics';
import { ASSEMBLIES } from './assemblies';

const PARTS = 'public/parts';
const real = USING_REAL_CATALOG && existsSync(`${PARTS}/1120-0015-0384.json`);
const cat: Record<string, CatalogPart> = {};
if (real)
  for (const p of BUILTIN_CATALOG) {
    const f = `${PARTS}/${p.sku}.json`;
    cat[p.sku] = existsSync(f) ? { ...p, snapPoints: (JSON.parse(readFileSync(f, 'utf8')) as { snapPoints: SnapPoint[] }).snapPoints } : p;
  }

describe.skipIf(!real)('goBILDA StarterBot (mecanum)', () => {
  const bot = real ? buildExampleRobot(cat, 'starterbot') : [];
  const count = (sku: string) => bot.filter((i) => i.sku === sku).length;
  const S = STARTERBOT_SKUS;

  it('is listed as an example and in the assembly library', () => {
    expect(EXAMPLE_KINDS.some((k) => k.kind === 'starterbot')).toBe(true);
    expect(ASSEMBLIES.some((a) => a.id === 'drive-starterbot' && /StarterBot/.test(a.name))).toBe(true);
  });

  it('has the kit’s drive and intake parts (goBILDA assembly guide)', () => {
    for (const s of Object.values(S)) if (s !== S.NUT) expect(cat[s], s).toBeTruthy();
    expect(count(S.RAIL)).toBe(2); // 15-hole U-channels
    expect(count(S.LOW10)).toBe(2); // 10-hole low cross members
    expect(count(S.HUBSHAFT)).toBe(4);
    expect(count(S.MITER)).toBe(8);
    expect(count(S.MOTOR)).toBe(4); // 19.2:1 drive motors
    expect(count(S.MOTOR51)).toBe(1); // 50.9:1 intake motor
    expect(count(S.ROLLER)).toBe(16);
    expect(count(S.GECKO48)).toBe(7);
    expect(count(S.GECKO72)).toBe(2);
    expect(count(S.SERVO)).toBe(2);
    expect(count(S.SERVOBLOCK)).toBe(2);
    expect(count(S.GEAR100) + count(S.GEAR20)).toBe(2);
    expect(count(S.BATTERY)).toBe(1);
  });

  it('mecanum wheels: left-slant front-left + back-right (an X from above), all four on the floor', () => {
    const wheels = bot.filter((i) => i.sku === S.MEC_L || i.sku === S.MEC_R);
    expect(wheels).toHaveLength(4);
    for (const w of wheels) {
      const [x, y, z] = w.position;
      expect(y).toBeCloseTo(52, 3); // 104 mm wheel: axle at its radius
      expect(w.sku === S.MEC_L).toBe(x * z < 0);
    }
    // nothing else reaches below the floor
    expect(robotBounds(bot, cat).min.y).toBeGreaterThan(-0.5);
  });

  it('every drive miter pair meets at the axle (motor axis through the hub-shaft axis)', () => {
    const shafts = bot.filter((i) => i.sku === S.HUBSHAFT);
    const motors = bot.filter((i) => i.sku === S.MOTOR);
    for (const sh of shafts) {
      // the motor on the same rail nearest this axle
      const m = motors.filter((x) => Math.sign(x.position[2]) === Math.sign(sh.position[2])).sort((a, b) => Math.abs(a.position[0] - sh.position[0]) - Math.abs(b.position[0] - sh.position[0]))[0];
      // motor axis: the motor's local Y
      const q = m.quaternion;
      const d = new Vector3(0, 1, 0).applyQuaternion({ x: q[0], y: q[1], z: q[2], w: q[3] } as never);
      const o = new Vector3(...m.position);
      const axle = new Vector3(sh.position[0], sh.position[1], 156 * Math.sign(sh.position[2]));
      const off = axle.clone().sub(o);
      expect(off.clone().sub(d.clone().multiplyScalar(off.dot(d))).length()).toBeLessThan(1e-6);
    }
  });

  it('fits the 18" sizing cube', () => {
    const s = sizeCheck(robotBounds(bot, cat));
    expect(s.over, JSON.stringify(s.size)).toBe(false);
  });
});

describe.skipIf(!real)('StarterBot hardware', () => {
  it('the battery mount is bolted to the rail (4 × M4 + locknuts, as in the guide)', () => {
    const bot = buildExampleRobot(cat, 'starterbot');
    expect(bot.filter((i) => i.sku.startsWith('2800-')).length).toBeGreaterThanOrEqual(4);
    expect(bot.filter((i) => i.sku === STARTERBOT_SKUS.NUT).length).toBeGreaterThanOrEqual(4);
  });
});
