// Live Test match practice on the BIOBUZZ field: 0:30 AUTO, 0:08 transition, 2:00 TELEOP, scored by the manual's
// Table 10-2 (LEAVE 3; PARK 5 / 5; HIVE TIP 20; ball in the up CELL 2; bottom NECTAR 5; ball in an owned FLOWER 2;
// GARDEN 1). The human player brings in one of the alliance's 5 NECTAR per TIP, and all of them in the last minute.
import { Vector3 } from 'three';
import { FLOWERS, inRect, ZONES, type Alliance } from './field';
import type { Sim } from './engine';

export const AUTO_LEN = 30, TRANSITION_LEN = 8, TELEOP_LEN = 120;
export type Phase = 'idle' | 'countdown' | 'auto' | 'transition' | 'teleop' | 'post';

export interface Score {
  leave: number;
  autoPark: number;
  autoTips: number;
  teleTips: number;
  cell: number;
  bottom: number;
  flower: number;
  garden: number;
  park: number;
  total: number;
}
export const SCORE_ROWS: [string, keyof Score][] = [
  ['LEAVE (auto)', 'leave'],
  ['PARK (auto)', 'autoPark'],
  ['HIVE TIPS (auto)', 'autoTips'],
  ['HIVE TIPS (teleop)', 'teleTips'],
  ['Balls in the up CELL', 'cell'],
  ['Bottom NECTAR bonus', 'bottom'],
  ['Owned FLOWER balls', 'flower'],
  ['GARDEN', 'garden'],
  ['PARK (teleop)', 'park'],
];

/** Where each alliance's robot starts: on its side of the HIVE frame, facing the middle. */
export const START = { red: { at: new Vector3(-1.3, 0, 0), dir: new Vector3(1, 0, 0) }, blue: { at: new Vector3(1.3, 0, 0), dir: new Vector3(-1, 0, 0) } };

export class Match {
  phase: Phase = 'idle';
  /** seconds into the current phase */
  t = 0;
  alliance: Alliance = 'red';
  private sc = { red: { leave: 0, autoPark: 0 }, blue: { leave: 0, autoPark: 0 } };
  private tips = { red: { auto: 0, tele: 0 }, blue: { auto: 0, tele: 0 } };
  private lastTips = [0, 0];
  /** NECTAR the human player still holds / may bring in now */
  private hp = { red: 5, blue: 5 };
  private unlocked = { red: 0, blue: 0 };
  private feedCd = 0;
  private startPos = new Vector3();
  final: { red: Score; blue: Score } | null = null;
  events: string[] = [];

  start(sim: Sim, alliance: Alliance, layout: () => void) {
    this.alliance = alliance;
    this.phase = 'countdown';
    this.t = 0;
    this.final = null;
    this.sc = { red: { leave: 0, autoPark: 0 }, blue: { leave: 0, autoPark: 0 } };
    this.tips = { red: { auto: 0, tele: 0 }, blue: { auto: 0, tele: 0 } };
    this.hp = { red: 5, blue: 5 };
    this.unlocked = { red: 0, blue: 0 };
    this.lastTips = [0, 0];
    this.events = [];
    sim.removeElements();
    sim.game?.reset();
    layout();
    sim.placeAt(START[alliance].at, START[alliance].dir);
    const c = this.robotCentre(sim);
    this.startPos.copy(c);
  }
  stop() {
    this.phase = 'idle';
  }
  /** The robot may move (driver or autonomous) */
  enabled() {
    return this.phase === 'auto' || this.phase === 'teleop';
  }
  running() {
    return this.phase !== 'idle' && this.phase !== 'post';
  }
  clock() {
    const f = (s: number) => {
      const c = Math.ceil(Math.max(0, s));
      return `${Math.floor(c / 60)}:${String(c % 60).padStart(2, '0')}`;
    };
    if (this.phase === 'countdown') return String(Math.max(1, Math.ceil(3 - this.t)));
    if (this.phase === 'auto') return f(AUTO_LEN - this.t);
    if (this.phase === 'transition') return f(TRANSITION_LEN - this.t);
    if (this.phase === 'teleop') return f(TELEOP_LEN - this.t);
    return '0:00';
  }
  /** TELEOP seconds left (endgame = last 20) */
  teleLeft() {
    return this.phase === 'teleop' ? TELEOP_LEN - this.t : this.phase === 'post' ? 0 : TELEOP_LEN;
  }

  private robotCentre(sim: Sim) {
    return sim.com.clone().applyMatrix4(sim.chassisMatrix()).setY(0);
  }
  /** PARK: any corner of the robot's footprint in the LOADING ZONE (as the BIOBUZZ sim scores it) */
  private robotInZone(sim: Sim, a: Alliance) {
    const b = sim.robotBox, M = sim.chassisMatrix();
    const pts = [this.robotCentre(sim)];
    for (const x of [b.min.x, b.max.x]) for (const z of [b.min.z, b.max.z]) pts.push(new Vector3(x, b.min.y, z).applyMatrix4(M));
    return pts.some((p) => inRect(p, ZONES.loading[a]));
  }

  /** Advance the match clock (call once per physics step). */
  update(sim: Sim, dt: number) {
    if (this.phase === 'idle' || this.phase === 'post') return;
    this.t += dt;
    // TIPS: counted in the period they happen in
    if (sim.game) {
      sim.game.hives.forEach((h, i) => {
        const n = h.tips - this.lastTips[i];
        if (n > 0 && (this.phase === 'auto' || this.phase === 'teleop' || this.phase === 'transition')) {
          const a = h.alliance;
          if (this.phase === 'auto') this.tips[a].auto += n;
          else this.tips[a].tele += n;
          this.unlocked[a] += n;
          this.events.push(`${a.toUpperCase()} HIVE TIPPED +20`);
        }
        this.lastTips[i] = h.tips;
      });
    }
    if (this.phase === 'countdown' && this.t >= 3 - 1e-6) this.next('auto');
    else if (this.phase === 'auto' && this.t >= AUTO_LEN - 1e-6) {
      // LEAVE: off the start; PARK: in the LOADING ZONE
      const moved = this.robotCentre(sim).distanceTo(this.startPos) > 0.08;
      if (moved) this.sc[this.alliance].leave += 3;
      if (this.robotInZone(sim, this.alliance)) this.sc[this.alliance].autoPark += 5;
      this.next('transition');
    } else if (this.phase === 'transition' && this.t >= TRANSITION_LEN - 1e-6) this.next('teleop');
    else if (this.phase === 'teleop' && this.t >= TELEOP_LEN - 1e-6) {
      this.final = this.totals(sim);
      this.next('post');
      this.events.push('MATCH END');
    }
    if (this.phase === 'teleop' && this.t - dt < TELEOP_LEN - 60 && this.t >= TELEOP_LEN - 60) this.events.push('1:00 — FLOWERS open, the human player brings in all their NECTAR');
    if (this.phase === 'teleop' && this.t - dt < TELEOP_LEN - 20 && this.t >= TELEOP_LEN - 20) this.events.push('ENDGAME — 0:20 left, PARK in your LOADING ZONE');
    this.feed(sim, dt);
  }
  private next(p: Phase) {
    this.phase = p;
    this.t = 0;
    this.events.push(p === 'auto' ? 'AUTO' : p === 'transition' ? 'DRIVERS, PICK UP CONTROLLERS' : p === 'teleop' ? 'TELEOP' : '');
  }
  /** Human player: one NECTAR into the LOADING ZONE per TIP; with a minute left, all that are left. */
  private feed(sim: Sim, dt: number) {
    this.feedCd -= dt;
    if (this.feedCd > 0 || !(this.phase === 'teleop' || this.phase === 'auto')) return;
    this.feedCd = 1.6;
    for (const a of ['red', 'blue'] as Alliance[]) {
      if (!this.hp[a]) continue;
      const lastMinute = this.phase === 'teleop' && this.t >= TELEOP_LEN - 60;
      if (!lastMinute && this.unlocked[a] <= 0) continue;
      const L = ZONES.loading[a];
      const kind = a === 'red' ? 'nectarRed' : 'nectarBlue';
      const crowd = sim.elements.filter((e) => e.kind === kind && inRect(e.body.translation(), L)).length;
      if (crowd >= 2) continue;
      this.hp[a]--;
      if (this.unlocked[a] > 0) this.unlocked[a]--;
      sim.addElement(kind, new Vector3(a === 'red' ? L.x0 + 0.08 : L.x1 - 0.08, 0.12, L.z0 + 0.1 + Math.random() * (L.z1 - L.z0 - 0.2)));
    }
  }

  /** Score both alliances as things stand now (Table 10-2). */
  totals(sim: Sim): { red: Score; blue: Score } {
    const balls = sim.elements.map((e) => {
      const t = e.body.translation();
      return { kind: e.kind, r: e.r, p: new Vector3(t.x, t.y, t.z) };
    });
    const end = { red: { cell: 0, flower: 0, bottom: 0, garden: 0, park: 0 }, blue: { cell: 0, flower: 0, bottom: 0, garden: 0, park: 0 } };
    const game = sim.game;
    for (const a of ['red', 'blue'] as Alliance[]) {
      if (game) end[a].cell = balls.filter((b) => game.inUpCell(a, b.p)).length * 2;
      end[a].garden = balls.filter((b) => b.p.y < 0.2 && inRect(b.p, ZONES.garden[a], b.r)).length;
    }
    if (game)
      for (const f of FLOWERS) {
        const inside = game.inFlower(f, balls);
        const nect = inside.filter((b) => b.kind !== 'pollen');
        if (!nect.length) continue;
        const owner: Alliance = nect[nect.length - 1].kind === 'nectarRed' ? 'red' : 'blue';
        const bottom: Alliance = nect[0].kind === 'nectarRed' ? 'red' : 'blue';
        end[owner].flower += inside.length * 2;
        end[bottom].bottom += 5;
      }
    // PARK counts at the end of the match (shown live during TELEOP)
    if ((this.phase === 'post' || this.phase === 'teleop') && this.robotInZone(sim, this.alliance)) end[this.alliance].park = 5;
    const out = {} as { red: Score; blue: Score };
    for (const a of ['red', 'blue'] as Alliance[]) {
      const s: Score = { leave: this.sc[a].leave, autoPark: this.sc[a].autoPark, autoTips: this.tips[a].auto * 20, teleTips: this.tips[a].tele * 20, ...end[a], total: 0 };
      s.total = SCORE_ROWS.reduce((x, [, k]) => x + s[k], 0);
      out[a] = s;
    }
    return out;
  }
}
