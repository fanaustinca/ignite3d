// RoadRunner export: the generated OpMode must stay valid Java whatever the routine and mechanisms are called.
import { describe, expect, it } from 'vitest';
import { javaClassName, plan, toJava } from './auto';

describe('autonomous Java export', () => {
  it('makes a class name Java accepts', () => {
    expect(javaClassName('Red Auto')).toBe('RedAuto');
    expect(javaClassName('2025 Left')).toBe('Auto2025Left');
    expect(javaClassName('!!!')).toBe('IgniteAuto');
    const j = toJava({ steps: [] }, { x: 0, y: 0, h: 0 }, { name: '2025 "Left"', strafes: true, mechanisms: [] });
    expect(j).toContain('public class Auto2025Left extends LinearOpMode');
    expect(j).toContain('@Autonomous(name = "2025 \\"Left\\"")');
  });

  it('gives every mechanism its own valid variable, never one the OpMode already uses', () => {
    const steps = [
      { kind: 'mech' as const, label: 'Turret', power: 1, seconds: 1, wait: true },
      { kind: 'mech' as const, label: 'Drive', power: 1, seconds: 1, wait: false },
      { kind: 'mech' as const, label: '2nd Intake', power: 1, seconds: 1, wait: true },
      { kind: 'mech' as const, label: 'Shooter 1', power: 1, seconds: 1, wait: true },
      { kind: 'mech' as const, label: 'Shooter-1', power: 1, seconds: 1, wait: true },
      { kind: 'turret' as const, deg: 30 },
    ];
    const j = toJava({ steps }, { x: 0, y: 0, h: 0 }, { name: 'A', strafes: false, mechanisms: ['Turret', 'Drive', '2nd Intake', 'Shooter 1', 'Shooter-1'] });
    const fields = [...j.matchAll(/private DcMotorEx (\w+);/g)].map((m) => m[1]);
    expect(fields).toEqual(['turret2', 'drive2', 'm2ndIntake', 'shooter1', 'shooter12', 'turret']);
    expect(new Set(fields).size).toBe(fields.length);
    expect(fields.every((f) => /^[A-Za-z_]\w*$/.test(f))).toBe(true);
    // the variables used are the ones declared, each one assigned from its own hardware name
    expect(j).toContain('turret2 = hardwareMap.get(DcMotorEx.class, "turret")');
    expect(j).toContain('m2ndIntake = hardwareMap.get(DcMotorEx.class, "2nd_intake")');
    expect(j).toContain('() -> drive2.setPower(1.0)');
    expect(j).toContain('() -> shooter12.setPower(0)');
    expect(j).not.toMatch(/\bdrive\.setPower/);
  });

  it('keeps plain names as they were', () => {
    const j = toJava({ steps: [{ kind: 'mech', label: 'Intake', power: 1, seconds: 1, wait: true }] }, { x: 0, y: 0, h: 0 }, { name: 'Blue', strafes: true, mechanisms: ['Intake'] });
    expect(j).toContain('private DcMotorEx intake;');
    expect(j).toContain('intake = hardwareMap.get(DcMotorEx.class, "intake")');
    expect(j).not.toContain('turret');
  });

  it('plans drive / strafe / turn / goto by dead reckoning', () => {
    const p = plan(
      { steps: [{ kind: 'drive', inches: 10, speed: 1 }, { kind: 'turn', deg: 90, speed: 1 }, { kind: 'strafe', inches: 5, speed: 1 }, { kind: 'turn', deg: 180, speed: 1 }, { kind: 'goto', x: 1, y: 2, heading: 3, speed: 1 }] },
      { x: 0, y: 0, h: 0 },
    ).map((s) => s.pose);
    const r = (v: { x: number; y: number; h: number }) => [v.x, v.y, v.h].map((n) => Math.round(n * 1000) / 1000 + 0);
    expect(p.map(r)).toEqual([
      [0, 0, 0],
      [10, 0, 0],
      [10, 0, 90],
      [15, 0, 90], // strafe right while facing +Y = +X
      [15, 0, -90], // 270 wraps to -90
      [1, 2, 3],
    ]);
  });
});
