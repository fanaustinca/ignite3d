// Autonomous builder: a routine is a list of steps (drive / strafe / turn by an amount, drive to a point on the field,
// run a mechanism, set a turret angle, wait). Live Test runs it on the robot's real physics (closed loop on the robot's
// pose, like a RoadRunner follower), the field map previews it by dead reckoning, and it exports as a RoadRunner 1.0
// Java OpMode to start the real code from.
//
// Field frame for routines: inches, origin at the field centre, +X toward the blue alliance wall, +Y toward the rear
// wall (Live Test's field metres: x = X·0.0254, z = −Y·0.0254). Heading: degrees, counter-clockwise from +X.
import { Vector3 } from 'three';
import type { Commands, Sim } from './engine';
import type { Rig } from '../lib/drive/rig';

export const IN = 0.0254;
export type AutoStep =
  | { kind: 'drive'; inches: number; speed: number }
  | { kind: 'strafe'; inches: number; speed: number }
  | { kind: 'turn'; deg: number; speed: number }
  | { kind: 'goto'; x: number; y: number; heading: number; speed: number }
  | { kind: 'mech'; label: string; power: number; seconds: number; wait: boolean }
  | { kind: 'turret'; deg: number }
  | { kind: 'wait'; seconds: number };
export interface AutoRoutine {
  steps: AutoStep[];
}

export interface Pose2 {
  x: number;
  y: number;
  /** degrees, CCW from +X */
  h: number;
}
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
const wrap = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;

/** The robot's pose on the field (inches / degrees), from the sim. */
export function robotPose(sim: Sim): Pose2 {
  const M = sim.chassisMatrix();
  // the middle of the drive wheels (what a skid-steer turns about, and what RoadRunner tracks), else the CoG
  const ws = sim.wheels.filter((w) => w.driven);
  const mid = ws.length ? ws.reduce((a, w) => a.add(w.c), new Vector3()).multiplyScalar(1 / ws.length) : sim.com.clone();
  const c = mid.applyMatrix4(M);
  const f = sim.frontAxes().fwd.clone().transformDirection(M);
  // field x → X, field z → −Y; heading CCW from +X seen from above (+Y up on the map)
  return { x: c.x / IN, y: -c.z / IN, h: deg(Math.atan2(-f.z, f.x)) };
}

/** Where each step ends (dead reckoning from `start`): the field map's preview and the Java export use this. */
export function plan(r: AutoRoutine, start: Pose2): { pose: Pose2; step: AutoStep | null }[] {
  const out: { pose: Pose2; step: AutoStep | null }[] = [{ pose: { ...start }, step: null }];
  let p = { ...start };
  for (const s of r.steps) {
    const fx = Math.cos(rad(p.h)), fy = Math.sin(rad(p.h));
    if (s.kind === 'drive') p = { ...p, x: p.x + fx * s.inches, y: p.y + fy * s.inches };
    else if (s.kind === 'strafe') p = { ...p, x: p.x + fy * s.inches, y: p.y - fx * s.inches }; // + = right
    else if (s.kind === 'turn') p = { ...p, h: wrap(p.h + s.deg) }; // + = CCW (left)
    else if (s.kind === 'goto') p = { x: s.x, y: s.y, h: s.heading };
    out.push({ pose: { ...p }, step: s });
  }
  return out;
}

/** Runs a routine on the sim: call `cmd(dt)` every physics step; null when it's done. */
export class AutoRunner {
  private i = -1;
  private t = 0;
  private target: Pose2 | null = null;
  private limit: number | null = null;
  /** a tank got to the point: now it only turns (turning on the spot moves its centre a little) */
  private arrived = false;
  private tank: 'face' | 'drive' | 'stop' | 'final' = 'face';
  private bg: { id: number; power: number; until: number }[] = [];
  private clock = 0;
  private turretDeg: Record<number, number> = {};
  done = false;
  /** which step is running (for the panel) */
  get step() {
    return this.i;
  }
  constructor(
    private sim: Sim,
    private rig: Rig,
    private routine: AutoRoutine,
    private canStrafe: boolean,
  ) {
    this.next();
  }
  private next() {
    this.i++;
    this.t = 0;
    this.target = null;
    this.limit = null;
    this.arrived = false;
    this.tank = 'face';
    if (this.i >= this.routine.steps.length) {
      this.done = true;
      return;
    }
    const s = this.routine.steps[this.i];
    const p = robotPose(this.sim);
    const fx = Math.cos(rad(p.h)), fy = Math.sin(rad(p.h));
    if (s.kind === 'drive') this.target = { x: p.x + fx * s.inches, y: p.y + fy * s.inches, h: p.h };
    else if (s.kind === 'strafe') this.target = { x: p.x + fy * s.inches, y: p.y - fx * s.inches, h: p.h };
    else if (s.kind === 'turn') this.target = { x: p.x, y: p.y, h: wrap(p.h + s.deg) };
    else if (s.kind === 'goto') this.target = { x: s.x, y: s.y, h: s.heading };
    else if (s.kind === 'mech') {
      const a = this.rig.actuators.find((x) => x.label === s.label);
      if (a) this.bg.push({ id: a.id, power: s.power * (a.role === 'spinner' ? this.sim.inSign[a.id] ?? 1 : 1), until: this.clock + s.seconds });
    } else if (s.kind === 'turret') {
      const a = this.rig.actuators.find((x) => x.role === 'turret');
      if (a) this.turretDeg[a.id] = s.deg;
    }
  }
  /** Commands for this physics step. */
  cmd(dt: number): Commands {
    this.clock += dt;
    this.t += dt;
    const act: Record<number, number> = {};
    this.bg = this.bg.filter((b) => b.until > this.clock);
    for (const b of this.bg) act[b.id] = b.power;
    const out: Commands = { fwd: 0, strafe: 0, turn: 0, act, target: { ...this.turretDeg } };
    if (this.done) return out;
    const s = this.routine.steps[this.i];
    if (s.kind === 'wait') {
      if (this.t >= s.seconds) this.next();
      return out;
    }
    if (s.kind === 'mech') {
      if (!s.wait || this.t >= s.seconds) this.next();
      return out;
    }
    if (s.kind === 'turret') {
      if (this.t >= 0.6) this.next();
      return out;
    }
    // drive moves: closed loop on the pose (gives up after a generous time, like a follower timeout)
    const tg = this.target!;
    const p = robotPose(this.sim);
    const dx = (tg.x - p.x) * IN, dy = (tg.y - p.y) * IN; // metres, field X / Y
    const dist = Math.hypot(dx, dy);
    const hErr = wrap(tg.h - p.h);
    const speed = 'speed' in s ? Math.max(0.1, Math.min(1, s.speed)) : 1;
    // (time limit set once when the step starts, from how far it has to go)
    if (this.limit === null) this.limit = (dist / 0.5 + Math.abs(hErr) / 90) / speed + 2.5;
    const est = this.limit;
    // (a tank stops chasing the point once it's within 4 cm, then turns on the spot to the heading)
    const near = this.canStrafe ? 0.02 : 0.04;
    if (dist < near) this.arrived = true;
    // (and nearly stopped: a robot that arrives at speed would coast past)
    const lv = this.sim.chassis.linvel(), av = this.sim.chassis.angvel();
    const still = Math.hypot(lv.x, lv.z) < 0.06 && Math.abs(av.y) < 0.25;
    if (((this.canStrafe ? dist < near : this.tank === 'final') && Math.abs(hErr) < 2 && still) || this.t > est) {
      this.next();
      return out;
    }
    // into the robot's frame: forward along its heading, right 90° clockwise of it
    const hr = rad(p.h);
    const ef = dx * Math.cos(hr) + dy * Math.sin(hr);
    const er = dx * Math.sin(hr) - dy * Math.cos(hr);
    const k = 1 / 0.25; // full power until ~25 cm out
    const sat = (v: number) => Math.max(-1, Math.min(1, v));
    // heading: proportional + damping on the turn rate (no overshoot loops); + turn = clockwise, + error = needs CCW
    const wy = av.y; // rad/s, + = CCW seen from above
    const turnTo = (errDeg: number, gain: number) => sat(-errDeg / gain + wy * 0.35);
    if (this.canStrafe) {
      out.fwd = sat(ef * k) * speed;
      out.strafe = sat(er * k) * speed;
      out.turn = turnTo(hErr, 25) * speed;
    } else {
      // tank: turn on the spot to face the point (or back onto it), drive straight to it, then turn to the heading
      const bearing = deg(Math.atan2(dy, dx));
      const fwdErr = wrap(bearing - p.h);
      const back = Math.abs(fwdErr) > 95;
      const fe = back ? wrap(fwdErr + 180) : fwdErr;
      if (this.tank === 'face' && (dist < near || this.arrived)) this.tank = 'stop';
      if (this.tank === 'face') {
        out.turn = turnTo(fe, 40) * speed;
        if (Math.abs(fe) < 4 && Math.abs(wy) < 0.4) this.tank = 'drive';
      } else if (this.tank === 'drive') {
        out.fwd = sat(ef * k) * speed;
        out.turn = turnTo(dist > 0.08 ? fe : 0, 40) * speed;
        if (Math.abs(ef) < near || dist < near) {
          this.arrived = true;
          this.tank = 'stop';
        } else if (Math.abs(fe) > 30 && dist > 0.15) this.tank = 'face';
      } else if (this.tank === 'stop') {
        // come to rest first: turning while still rolling carries it off the point
        if (still) this.tank = 'final';
      } else out.turn = turnTo(hErr, 40) * speed;
    }
    return out;
  }
}

const javaName = (label: string) => label.replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) => (c ? c.toUpperCase() : '')).replace(/^./, (c) => c.toLowerCase()) || 'motor';
/** Names the OpMode already uses (and Java words) that a mechanism's variable must not take. */
const TAKEN = ['drive', 'beginPose', 'hardwareMap', 'telemetry', 'gamepad1', 'gamepad2', 'abstract', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'final', 'finally', 'float', 'for', 'goto', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'long', 'native', 'new', 'package', 'private', 'protected', 'public', 'return', 'short', 'static', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient', 'try', 'void', 'volatile', 'while'];
/** One valid, distinct Java variable per mechanism label ("2nd Intake" -> m2ndIntake, a mechanism called Turret next to
 * the turret steps' own `turret` -> turret2). */
function javaNames(labels: string[], usesTurret: boolean) {
  const used = new Set([...TAKEN, ...(usesTurret ? ['turret'] : [])]);
  const out = new Map<string, string>();
  for (const l of labels) {
    let base = javaName(l);
    if (/^[0-9]/.test(base)) base = `m${base}`;
    let n = base;
    for (let k = 2; used.has(n); k++) n = `${base}${k}`;
    used.add(n);
    out.set(l, n);
  }
  return out;
}
/** A Java class name from the routine's name (letters and digits, not starting with a digit). */
export const javaClassName = (name: string) => {
  const c = name.replace(/[^A-Za-z0-9]/g, '') || 'IgniteAuto';
  return /^[0-9]/.test(c) ? `Auto${c}` : c;
};
/** text inside a Java string literal */
const javaStr = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ');
const hwName = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const f1 = (n: number) => (Math.round(n * 10) / 10).toFixed(1);

/** A RoadRunner 1.0 (Actions) autonomous OpMode for the routine: a starting point for the real robot. */
export function toJava(r: AutoRoutine, start: Pose2, opts: { name: string; strafes: boolean; mechanisms: string[] }) {
  const poses = plan(r, start);
  const lines: string[] = [];
  const mechs = [...new Set(r.steps.flatMap((s) => (s.kind === 'mech' ? [s.label] : [])))].filter((l) => opts.mechanisms.includes(l));
  const drive = opts.strafes ? 'MecanumDrive' : 'TankDrive';
  const usesTurret = r.steps.some((s) => s.kind === 'turret');
  const names = javaNames(mechs, usesTurret);
  const varOf = (label: string) => names.get(label) ?? javaName(label);
  r.steps.forEach((s, k) => {
    const p = poses[k + 1].pose;
    const v = `new Vector2d(${f1(p.x)}, ${f1(p.y)})`;
    if (s.kind === 'drive' || s.kind === 'strafe' || s.kind === 'goto') {
      if (opts.strafes) lines.push(`        .strafeToLinearHeading(${v}, Math.toRadians(${f1(p.h)}))`);
      else lines.push(`        .splineTo(${v}, Math.toRadians(${f1(p.h)}))`);
    } else if (s.kind === 'turn') lines.push(`        .turnTo(Math.toRadians(${f1(p.h)}))`);
    else if (s.kind === 'wait') lines.push(`        .waitSeconds(${f1(s.seconds)})`);
    else if (s.kind === 'mech') {
      const m = varOf(s.label);
      lines.push(`        .stopAndAdd(new InstantAction(() -> ${m}.setPower(${f1(s.power)})))`);
      if (s.wait) lines.push(`        .waitSeconds(${f1(s.seconds)})`, `        .stopAndAdd(new InstantAction(() -> ${m}.setPower(0)))`);
      else lines.push(`        .afterTime(${f1(s.seconds)}, new InstantAction(() -> ${m}.setPower(0)))`);
    } else if (s.kind === 'turret') lines.push(`        .stopAndAdd(new InstantAction(() -> turretTo(${f1(s.deg)})))`, `        .waitSeconds(0.6)`);
  });
  const cls = javaClassName(opts.name);
  return `package org.firstinspires.ftc.teamcode;

// Generated by Ignite3D (cad.sparkservos.org) from an autonomous routine tested in Live Test.
// RoadRunner 1.0 (Actions API). Poses are in inches / degrees on Ignite3D's field frame: origin at the field centre,
// +X toward the blue alliance wall, +Y toward the rear wall — check them against your own field coordinates, and tune
// your ${drive} (RoadRunner's tuning OpModes) before running this on a real robot.

import com.acmerobotics.roadrunner.InstantAction;
import com.acmerobotics.roadrunner.Pose2d;
import com.acmerobotics.roadrunner.Vector2d;
import com.acmerobotics.roadrunner.ftc.Actions;
import com.qualcomm.robotcore.eventloop.opmode.Autonomous;
import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import com.qualcomm.robotcore.hardware.DcMotorEx;

@Autonomous(name = "${javaStr(opts.name)}")
public class ${cls} extends LinearOpMode {
${mechs.map((m) => `    private DcMotorEx ${varOf(m)};`).join('\n')}${usesTurret ? '\n    private DcMotorEx turret;' : ''}

    @Override
    public void runOpMode() {
        Pose2d beginPose = new Pose2d(${f1(start.x)}, ${f1(start.y)}, Math.toRadians(${f1(start.h)}));
        ${drive} drive = new ${drive}(hardwareMap, beginPose);
${mechs.map((m) => `        ${varOf(m)} = hardwareMap.get(DcMotorEx.class, "${hwName(m)}");`).join('\n')}${usesTurret ? '\n        turret = hardwareMap.get(DcMotorEx.class, "turret");' : ''}

        waitForStart();
        if (isStopRequested()) return;

        Actions.runBlocking(drive.actionBuilder(beginPose)
${lines.join('\n') || '        .waitSeconds(0.1)'}
        .build());
    }${
      usesTurret
        ? `

    /** Turret to an angle (deg, 0 = as built). Set TICKS_PER_DEG for your motor + gear ratio. */
    private void turretTo(double deg) {
        final double TICKS_PER_DEG = 537.7 * 2.75 / 360.0;
        turret.setTargetPosition((int) Math.round(deg * TICKS_PER_DEG));
        turret.setMode(DcMotorEx.RunMode.RUN_TO_POSITION);
        turret.setPower(0.8);
    }`
        : ''
    }
}
`;
}

/** Saved routine (one per browser; the panel edits it). */
const KEY = 'ignite3d-auto-routine';
export function loadRoutine(): AutoRoutine {
  try {
    const r = JSON.parse(localStorage.getItem(KEY) ?? 'null') as AutoRoutine | null;
    if (r && Array.isArray(r.steps)) return r;
  } catch {
    /* none */
  }
  return { steps: [] };
}
export function saveRoutine(r: AutoRoutine) {
  try {
    localStorage.setItem(KEY, JSON.stringify(r));
  } catch {
    /* private mode */
  }
}
export const fieldToWorld = (x: number, y: number) => new Vector3(x * IN, 0, -y * IN);
