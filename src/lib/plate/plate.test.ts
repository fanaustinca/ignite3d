// v2.2: polyurethane plates (sketch -> outline + hole pattern, bending) and zip ties.
import { beforeEach, describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import type { CatalogPart, PlacedInstance, Quat, Vec3 } from '../../types/cad';
import { DEFAULT_PLATE, applyDims, dimValue, parsePlateSku, plateModulus, plateRegions, plateRigidity, plateShore, platePart, plateSku, regionHoles, validPlate, type PlateSpec } from './spec';
import { fieldPoint, solveBend } from './bend';
import { plateMesh } from './mesh';
import { updatePlates, plateConstraints } from './state';
import { plateShape, setPlateShape, plateShapeIds } from './registry';
import { mateTransform, toQuat, toVec3, worldSnaps, v3 } from '../snap';
import { anchorAxes, hingeFit, movingBody, planZiptie, rigidFit, tieInstance } from '../ziptie';
import { snapsFromRecipe } from '../../geometry/recipe';
import { m4, prism, rect } from '../../data/builders';
import { useCadStore } from '../../store/useCadStore';
import { decodeBuild, encodeBuild } from '../share';
import { buildRig } from '../drive/rig';

const spec = (p: Partial<PlateSpec> = {}): PlateSpec => ({ ...DEFAULT_PLATE, ...p });
const I = (instanceId: string, sku: string, position: Vec3 = [0, 0, 0], quaternion: Quat = [0, 0, 0, 1], extra: Partial<PlacedInstance> = {}): PlacedInstance => ({ instanceId, sku, position, quaternion, hidden: false, ghosted: false, ...extra });

/** a rigid aluminium bar (length L along X, 24 wide, 3 thick) with M4 holes every 8 mm on its centre line */
function bar(sku: string, L: number): CatalogPart {
  const holes = Array.from({ length: Math.floor(L / 8) - 1 }, (_, k) => m4(-L / 2 + 8 * (k + 1), 0));
  const recipe = { solids: [prism('y', 0, 3, rect(-L / 2, -12, L / 2, 12), { holes, color: '#c4c8ce' })] };
  return { sku, name: `Test bar ${L}`, category: 'Structure', massGrams: 10, priceUsd: 1, snapPoints: snapsFromRecipe(recipe), procedural: recipe, dimensions: [L, 3, 24], bounds: [[-L / 2, 0, -12], [L / 2, 3, 12]] };
}

/** Put `inst`'s snap `sid` onto world snap `target` (mated, like the place tool). */
function mateOnto(inst: PlacedInstance, part: CatalogPart, sid: string, target: { pos: Vector3; normal: Vector3; up: Vector3 }): PlacedInstance {
  const s = part.snapPoints.find((x) => x.id === sid)!;
  const t = mateTransform(s, target);
  return { ...inst, position: toVec3(t.position), quaternion: toQuat(t.quaternion) };
}
const snapW = (inst: PlacedInstance, part: CatalogPart, sid: string) => worldSnaps(inst, part).find((s) => s.snap.id === sid)!;
/** id of the plate's M4 hole nearest sketch point (x, y), on its top (+Y) or bottom face */
function holeAt(part: CatalogPart, x: number, y: number, face: 'top' | 'bottom' = 'bottom') {
  let best = '', bd = Infinity;
  for (const s of part.snapPoints) {
    if (s.type !== 'm4_hole' || (face === 'top') !== s.normal[1] > 0) continue;
    const d = Math.hypot(s.position[0] - x, -s.position[2] - y);
    if (d < bd) {
      bd = d;
      best = s.id;
    }
  }
  return best;
}

beforeEach(() => {
  for (const id of plateShapeIds()) setPlateShape(id, null);
});

describe('plate sketch -> part', () => {
  it('the SKU carries the whole spec and rebuilds the same plate', () => {
    const s = spec({ shapes: [{ id: 'a', kind: 'rect', x: 0, y: 0, w: 120, h: 72, r: 4 }, { id: 'b', kind: 'circle', x: 60, y: 0, d: 72 }], bend: 70, name: 'Intake ramp' });
    const sku = plateSku(s);
    expect(sku.startsWith('PU-')).toBe(true);
    expect(parsePlateSku(sku)!.shapes).toEqual(s.shapes);
    expect(plateSku(parsePlateSku(sku)!)).toBe(sku); // stable
    const p = platePart(sku)!;
    expect(p.plate!.spec.bend).toBe(70);
    expect(p.name).toMatch(/Intake ramp: Polyurethane Sheet 1\/8″/);
    // 120 x 72 box + a 72 circle at its end: 156 mm long
    expect(p.dimensions![0]).toBeCloseTo(156, 0);
    expect(p.dimensions![2]).toBeCloseTo(72, 0);
    expect(p.dimensions![1]).toBeCloseTo(3.175, 3);
    expect(p.massGrams).toBeGreaterThan(0);
  });

  it('a hand-edited or cut-off plate SKU is no plate (and never throws)', async () => {
    const { compressToEncodedURIComponent } = await import('lz-string');
    const raw = (d: unknown) => `PU-${compressToEncodedURIComponent(JSON.stringify(d))}`;
    const good = { v: 1, shapes: [{ id: 'a', kind: 'rect', x: 0, y: 0, w: 96, h: 48 }], pattern: 'gobilda', t: 3.175, bend: 50, color: '#e8a33a' };
    expect(platePart(raw(good))).not.toBeNull();
    for (const bad of [
      { ...good, shapes: [{ id: 'a', kind: 'poly' }] },
      { ...good, shapes: [{ id: 'a', kind: 'rect', x: 0, y: 0, w: null, h: 48 }] },
      { ...good, shapes: [{ id: 'a', kind: 'star', x: 0, y: 0 }] },
      { ...good, shapes: [null] },
      { ...good, dims: { a: 1 } },
      { ...good, dims: [null] },
    ]) {
      expect(() => platePart(raw(bad))).not.toThrow();
      expect(platePart(raw(bad))).toBeNull();
    }
    expect(platePart('PU-garbage')).toBeNull();
    expect(platePart(plateSku(DEFAULT_PLATE).slice(0, 30))).toBeNull();
  });

  it('adds shapes together and cuts holes out of them', () => {
    const joined = plateRegions(spec({ shapes: [{ id: 'a', kind: 'rect', x: 0, y: 0, w: 100, h: 20 }, { id: 'b', kind: 'rect', x: 0, y: 0, w: 20, h: 100 }] }));
    expect(joined).toHaveLength(1); // a plus sign: one piece
    const cut = plateRegions(spec({ shapes: [{ id: 'a', kind: 'rect', x: 0, y: 0, w: 100, h: 100 }, { id: 'c', kind: 'circle', x: 0, y: 0, d: 40, cut: true }] }));
    expect(cut[0].holes).toHaveLength(1);
    expect(validPlate(spec({ shapes: [{ id: 'a', kind: 'rect', x: 0, y: 0, w: 20, h: 20 }, { id: 'b', kind: 'rect', x: 100, y: 0, w: 20, h: 20 }] }))).toMatch(/separate pieces/);
    expect(validPlate(spec({ shapes: [{ id: 'a', kind: 'rect', x: 0, y: 0, w: 20, h: 20, cut: true }] }))).toMatch(/at least one/);
    // a cut-out shows up as a hole in the part (no snap), and no pattern hole lands in it
    const p = platePart(plateSku(spec({ shapes: [{ id: 'a', kind: 'rect', x: 0, y: 0, w: 144, h: 96 }, { id: 'c', kind: 'rect', x: 0, y: 0, w: 48, h: 48, cut: true }] })))!;
    const polyHoles = p.procedural!.solids[0].holes!.filter((h) => h.shape === 'poly');
    expect(polyHoles).toHaveLength(1);
    for (const s of p.snapPoints) expect(Math.abs(s.position[0]) > 24 + 2 || Math.abs(s.position[2]) > 24 + 2).toBe(true);
  });

  it('punches the goBILDA pattern (14 mm bores on 24 mm, 4×M4 around each) or plain M4 on 8 mm', () => {
    const reg = plateRegions(spec({ shapes: [{ id: 'a', kind: 'rect', x: 0, y: 0, w: 96, h: 48 }] }))[0];
    const g = regionHoles(reg, 'gobilda');
    const bores = g.filter((h) => h.big);
    // bores at x = −24, 0, 24 (±48 too close to the edge) on y = 0
    expect(bores.map((b) => b.x).sort((a, b) => a - b)).toEqual([-24, 0, 24]);
    for (const b of bores) for (const [dx, dy] of [[8, 8], [-8, 8], [8, -8], [-8, -8]]) expect(g.some((h) => !h.big && h.x === b.x + dx && h.y === b.y + dy)).toBe(true);
    // every hole has material around it
    for (const h of g) expect(Math.abs(h.x) + (h.big ? 7 : 2.15) + 1.6 <= 48 + 1e-9 && Math.abs(h.y) + (h.big ? 7 : 2.15) + 1.6 <= 24 + 1e-9).toBe(true);
    const m = regionHoles(reg, 'm4');
    expect(m.every((h) => !h.big && h.x % 8 === 0 && h.y % 8 === 0)).toBe(true);
    expect(m.length).toBe(11 * 5);
    expect(regionHoles(reg, 'none')).toHaveLength(0);
    // the part: M4 holes are m4_hole snaps, bores bearing_14mm, one per face
    const p = platePart(plateSku(spec({ shapes: [{ id: 'a', kind: 'rect', x: 0, y: 0, w: 96, h: 48 }] })))!;
    expect(p.snapPoints.filter((s) => s.type === 'bearing_14mm')).toHaveLength(6);
    expect(p.snapPoints.filter((s) => s.type === 'm4_hole').length).toBe(2 * (g.length - 3));
  });

  it('driving dimensions move shapes to an exact distance (like Onshape)', () => {
    const s = spec({
      shapes: [
        { id: 'a', kind: 'rect', x: 0, y: 0, w: 60, h: 60 },
        { id: 'b', kind: 'circle', x: 37, y: 11, d: 30 },
      ],
      dims: [
        { id: 'd1', a: 'a', b: 'b', axis: 'x', value: 40 },
        { id: 'd2', a: 'origin', b: 'b', axis: 'y', value: 0 },
      ],
    });
    const out = applyDims(s);
    const b = out.find((x) => x.id === 'b')!;
    expect(b.kind === 'circle' && b.x).toBeCloseTo(40, 9);
    expect(b.kind === 'circle' && b.y).toBeCloseTo(0, 9);
    expect(dimValue(out, s.dims![0])).toBeCloseTo(40, 9);
    const straight = applyDims({ ...s, dims: [{ id: 'd', a: 'a', b: 'b', axis: 'd', value: 50 }] });
    expect(dimValue(straight, { id: 'd', a: 'a', b: 'b', axis: 'd', value: 50 })).toBeCloseTo(50, 9);
  });

  it('bendiness maps to a polyurethane stiffness', () => {
    expect(plateModulus(1)).toBeCloseTo(300, 6);
    expect(plateModulus(100)).toBeCloseTo(2, 6);
    expect(plateShore(50)).toBe('90A');
    expect(plateRigidity({ t: 6.35, bend: 50 })).toBeGreaterThan(plateRigidity({ t: 3.175, bend: 50 }) * 7.9);
  });
});

describe('bending physics', () => {
  const strip = (bend: number, t = 6.35) => {
    const s = spec({ pattern: 'none', t, bend, shapes: [{ id: 'a', kind: 'rect', x: 50, y: 0, w: 100, h: 40 }] });
    return { s, regions: plateRegions(s), D: plateRigidity(s) };
  };
  // clamped for x <= 20 (flat), pulled down at x = 80 by a tie anchored 100 mm below
  const cantilever = (bend: number) => {
    const { s, regions, D } = strip(bend);
    const f = solveBend({ regions, t: s.t, D, clamps: [{ target: (x, z) => (x <= 20 ? [x, s.t / 2, z] : null) }], ties: [{ x: 80, z: 0, to: [80, -100, 0], gap: 0.5, stiffness: 20, maxForce: 60 }] });
    return { f, D, s };
  };
  it('a stiff strip deflects like a cantilever beam (F L³ / 3EI) under a tie at full pull', () => {
    const { f, D, s } = cantilever(1);
    const defl = s.t / 2 - fieldPoint(f, 80, 0)[1];
    const analytic = (60 * 60 ** 3) / (3 * D * 40);
    expect(defl).toBeGreaterThan(analytic * 0.75);
    expect(defl).toBeLessThan(analytic * 1.05);
    expect(f.ties[0].force).toBeCloseTo(60, 3); // the tie can't close it: pulls as hard as it can
    expect(f.ties[0].gap).toBeGreaterThan(50);
    // the clamped part stays exactly where it was
    const q = fieldPoint(f, 10, 0);
    expect(Math.hypot(q[0] - 10, q[1] - s.t / 2, q[2])).toBeLessThan(1e-6);
  });
  it('a bendier sheet bends further, and the sheet never stretches', () => {
    const d = [1, 30, 60, 95].map((b) => {
      const { f, s } = cantilever(b);
      // arc length from the clamp edge to the tie stays 60 mm
      let L = 0;
      let p = fieldPoint(f, 20, 0);
      for (let x = 21; x <= 80; x++) {
        const q = fieldPoint(f, x, 0);
        L += Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
        p = q;
      }
      expect(L).toBeGreaterThan(59.3);
      expect(L).toBeLessThan(60.4);
      return s.t / 2 - fieldPoint(f, 80, 0)[1];
    });
    for (let k = 1; k < d.length; k++) expect(d[k]).toBeGreaterThan(d[k - 1]);
  });
  it('a floppy sheet is pulled all the way: the tie closes', () => {
    const { s, regions, D } = strip(95, 1.5875);
    const f = solveBend({ regions, t: s.t, D, clamps: [{ target: (x, z) => (x <= 20 ? [x, s.t / 2, z] : null) }], ties: [{ x: 80, z: 0, to: [50, -30, 0], gap: 1, stiffness: 20, maxForce: 60 }] });
    expect(f.ties[0].gap).toBeLessThan(0.5);
    expect(f.ties[0].force).toBeLessThan(60);
  });
  it('the drawn mesh faces outward and matches the flat part when nothing bends it', () => {
    const p = platePart(plateSku(spec()))!;
    const flat = plateMesh(p, null);
    const { f } = cantilever(60);
    const bent = plateMesh(platePart(plateSku(strip(60).s))!, f);
    for (const m of [flat, bent]) {
      let bad = 0;
      const a = new Vector3(), b = new Vector3(), c = new Vector3(), n = new Vector3();
      for (let i = 0; i < m.position.length; i += 9) {
        a.fromArray(m.position, i);
        b.fromArray(m.position, i + 3);
        c.fromArray(m.position, i + 6);
        const g = b.clone().sub(a).cross(c.clone().sub(a));
        if (g.lengthSq() < 1e-10) continue;
        n.fromArray(m.normal, i);
        if (g.normalize().dot(n) < 0.2) bad++;
      }
      expect(bad).toBe(0);
    }
    const ys = Array.from({ length: flat.position.length / 3 }, (_, i) => flat.position[3 * i + 1]);
    expect(Math.min(...ys)).toBeCloseTo(0, 6);
    expect(Math.max(...ys)).toBeCloseTo(3.175, 6);
  });
});

describe('plates in a robot', () => {
  const BAR = bar('TEST-BAR-96', 96);
  const POST = bar('TEST-POST-48', 48);
  const plateP = platePart(plateSku(spec({ pattern: 'm4', bend: 80, shapes: [{ id: 'a', kind: 'rect', x: 0, y: 0, w: 200, h: 48 }] })))!;
  const catalog: Record<string, CatalogPart> = { [BAR.sku]: BAR, [POST.sku]: POST, [plateP.sku]: plateP };

  /** plate flat at y = 10; a bar screwed under its left end (x −128 … −32); a post 40 mm below the right end */
  function scene() {
    const plate = I('plate', plateP.sku, [0, 10, 0]);
    const under = holeAt(plateP, -40, 0, 'bottom');
    const target = snapW(plate, plateP, under);
    let b = I('bar', BAR.sku);
    // bar's top face hole at its x = +40 onto the plate's bottom hole at x = −40 -> bar spans x −128 … −32
    const barTop = BAR.snapPoints.find((s) => s.normal[1] > 0 && Math.abs(s.position[0] - 40) < 1e-6)!.id;
    b = mateOnto(b, BAR, barTop, target);
    const post = I('post', POST.sku, [88, -40, 0]);
    return { plate, bar: b, post };
  }

  it('lies flat where a solid part is screwed on, and that part is found as a clamp', () => {
    const { plate, bar: b } = scene();
    // the bar landed under the plate, holes lined up
    expect(b.position[1]).toBeCloseTo(10 - 3, 6);
    updatePlates([plate, b], catalog);
    expect(plateConstraints('plate')!.clamps.map((c) => c.by)).toEqual(['bar']);
    // nothing pulls it: it stays flat
    expect(plateShape('plate')!.field.flat).toBe(true);
  });

  it('a zip tie at the free end bends the sheet down to the post; the screwed end stays flat on the bar', () => {
    const { plate, bar: b, post } = scene();
    const tie = tieInstance('tie1', ['plate', holeAt(plateP, 88, 0, 'bottom')], ['post', POST.snapPoints.find((s) => s.normal[1] > 0 && Math.abs(s.position[0]) < 1e-6)!.id], new Vector3());
    const list = [plate, b, post, tie];
    updatePlates(list, catalog);
    const sh = plateShape('plate')!;
    expect(sh.field.flat).toBe(false);
    // the tied hole came down most of the 47 mm to the post (floppy 1/8″ sheet, 60 N tie)
    const tied = snapW(plate, plateP, holeAt(plateP, 88, 0, 'bottom'));
    expect(tied.pos.y).toBeLessThan(-15);
    // every plate hole over the bar is still exactly on a bar hole (flat there, not lifted)
    // (the bar runs x −128 … −32 under the sheet, its holes −120 … −40)
    for (const s of worldSnaps(plate, plateP).filter((x) => x.snap.normal[1] < 0 && x.pos.x < -39)) {
      const m = worldSnaps(b, BAR).find((r) => r.pos.distanceTo(s.pos) < 0.05);
      if (Math.abs(s.pos.z) < 1) expect(m).toBeTruthy();
      expect(Math.abs(s.pos.y - 10)).toBeLessThan(0.05);
    }
    // the bent holes tilt with the sheet (normal no longer straight down)
    expect(tied.normal.y).toBeGreaterThan(-0.99);
  });

  it('a zip tie cannot pull the sheet through a part in the way: it bends over it', () => {
    const { plate, bar: b, post } = scene();
    const BLOCK: CatalogPart = { sku: 'TEST-BLOCK', name: 'Test block', category: 'Structure', massGrams: 10, priceUsd: 1, snapPoints: [], dimensions: [40, 30, 60], bounds: [[0, -30, -30], [40, 0, 30]] };
    const cat = { ...catalog, [BLOCK.sku]: BLOCK };
    const tie = () => tieInstance('tie1', ['plate', holeAt(plateP, 88, 0, 'bottom')], ['post', POST.snapPoints.find((s) => s.normal[1] > 0 && Math.abs(s.position[0]) < 1e-6)!.id], new Vector3());
    const lowest = () => {
      const m = plateMesh(plateP, plateShape('plate')!.field).position;
      let y = Infinity;
      for (let i = 0; i < m.length; i += 3) if (m[i] > 0 && m[i] < 40) y = Math.min(y, m[i + 1] + 10);
      return y;
    };
    // without the block the sheet drops well below its top (y 0) over x 0 … 40
    updatePlates([plate, b, post, tie()], cat);
    expect(lowest()).toBeLessThan(-5);
    // with it, the sheet rests on it
    updatePlates([plate, b, post, tie(), I('block', BLOCK.sku)], cat);
    expect(lowest()).toBeGreaterThan(-0.05);
    expect(lowest()).toBeLessThan(4);
    // and the tie is left short of its hole (it can't pull the sheet through)
    expect(plateShape('plate')!.field.ties[0].gap).toBeGreaterThan(1);
  });

  it('zip ties in different places bend it differently', () => {
    const { plate, bar: b, post } = scene();
    const postTop = POST.snapPoints.find((s) => s.normal[1] > 0 && Math.abs(s.position[0]) < 1e-6)!.id;
    const shapeWith = (x: number, y: number, z: number) => {
      for (const id of plateShapeIds()) setPlateShape(id, null);
      const p2 = { ...post, position: [x, y, z] as Vec3 };
      updatePlates([plate, b, p2, tieInstance('t', ['plate', holeAt(plateP, x, -z, 'bottom')], ['post', postTop], new Vector3())], catalog);
      return worldSnaps(plate, plateP).filter((s) => s.snap.normal[1] < 0).map((s) => s.pos.y);
    };
    const a = shapeWith(88, -40, 0);
    const c = shapeWith(40, -30, 16);
    const diff = a.reduce((m, y, i) => Math.max(m, Math.abs(y - c[i])), 0);
    expect(diff).toBeGreaterThan(5);
  });

  it('a solid part screwed on where the sheet is bent flattens it under that part', () => {
    const { plate, bar: b, post } = scene();
    const postTop = POST.snapPoints.find((s) => s.normal[1] > 0 && Math.abs(s.position[0]) < 1e-6)!.id;
    const tie = tieInstance('tie1', ['plate', holeAt(plateP, 88, 0, 'bottom')], ['post', postTop], new Vector3());
    updatePlates([plate, b, post, tie], catalog);
    // a short bar mated (like the place tool) onto the curved sheet's top, over x 40 … 72
    const hole = holeAt(plateP, 48, 0, 'top');
    const tgt = snapW(plate, plateP, hole);
    const bottomHole = POST.snapPoints.find((s) => s.normal[1] < 0 && Math.abs(s.position[0] + 8) < 1e-6)!.id;
    const onTop = mateOnto(I('top', POST.sku), POST, bottomHole, tgt);
    updatePlates([plate, b, post, tie, onTop], catalog);
    expect(plateConstraints('plate')!.clamps.map((c) => c.by).sort()).toEqual(['bar', 'top']);
    // under it, the sheet's holes line up with the bar's (it's flat on the bar)
    const topSnaps = worldSnaps(onTop, POST).filter((s) => s.snap.normal[1] < 0);
    const plateTop = worldSnaps(plate, plateP).filter((s) => s.snap.normal[1] > 0);
    let matched = 0;
    for (const s of topSnaps) if (plateTop.some((p) => p.pos.distanceTo(s.pos) < 0.3)) matched++;
    expect(matched).toBeGreaterThanOrEqual(4);
  });
});

describe('zip ties', () => {
  const BAR = bar('TEST-BAR-96', 96);
  const BASE = bar('TEST-BASE-192', 192);
  const catalog: Record<string, CatalogPart> = { [BAR.sku]: BAR, [BASE.sku]: BASE };
  const topHole = (p: CatalogPart, x: number) => p.snapPoints.find((s) => s.normal[1] > 0 && Math.abs(s.position[0] - x) < 1e-6)!.id;
  const botHole = (p: CatalogPart, x: number) => p.snapPoints.find((s) => s.normal[1] < 0 && Math.abs(s.position[0] - x) < 1e-6)!.id;

  it('rigid fits: one tie translates, two ties turn the part (a channel tied twice sits slanted)', () => {
    const a = [new Vector3(0, 0, 0), new Vector3(10, 0, 0), new Vector3(0, 5, 3)];
    const q = new Quaternion().setFromAxisAngle(new Vector3(0.3, 1, 0.2).normalize(), 0.7);
    const t = new Vector3(5, -2, 9);
    const b = a.map((p) => p.clone().applyQuaternion(q).add(t));
    const f = rigidFit(a, b);
    for (let k = 0; k < 3; k++) expect(a[k].clone().applyQuaternion(f.q).add(f.t).distanceTo(b[k])).toBeLessThan(1e-6);
    const one = rigidFit([a[0]], [b[0]]);
    expect(one.q.angleTo(new Quaternion())).toBeLessThan(1e-9);
    const ang = hingeFit([new Vector3(10, 0, 0)], [new Vector3(0, 0, -10)], new Vector3(), new Vector3(0, 1, 0));
    expect(ang).toBeCloseTo(Math.PI / 2, 9);
  });

  it('a loose bar is pulled up to the base; tied at both ends to holes at different heights it ends up slanted', () => {
    const base = I('base', BASE.sku, [0, 0, 0]);
    const tall = I('tall', BAR.sku, [34, 30, 0]); // a bar raised 30 mm at one side
    const loose = I('loose', BAR.sku, [0, 80, 40]);
    let list = [base, tall, loose];
    // tie 1: loose bar's left hole -> base hole at x = −40
    const p1 = planZiptie(list, { ...catalog }, ['loose', botHole(BAR, -40)], ['base', topHole(BASE, -40)]);
    expect(p1.ok && p1.mode).toBe('free');
    list = list.map((i) => (p1.moves[i.instanceId] ? { ...i, ...p1.moves[i.instanceId] } : i));
    expect(p1.gaps[0]).toBeLessThan(1);
    const t1 = tieInstance('t1', ['loose', botHole(BAR, -40)], ['base', topHole(BASE, -40)], new Vector3());
    list.push(t1);
    // tie 2: its right hole -> the raised bar's hole at x = 70 + 0 (30 mm up)
    const p2 = planZiptie(list, catalog, ['loose', botHole(BAR, 40)], ['tall', topHole(BAR, 0)]);
    expect(p2.mode).toBe('free');
    list = list.map((i) => (p2.moves[i.instanceId] ? { ...i, ...p2.moves[i.instanceId] } : i));
    const moved = list.find((i) => i.instanceId === 'loose')!;
    // slanted: its long axis now rises toward the raised bar
    const ax = new Vector3(1, 0, 0).applyQuaternion(new Quaternion(...moved.quaternion));
    expect(ax.y).toBeGreaterThan(0.15);
    // both ties are short now (least-squares: lengths can't both be exact when the spans differ)
    expect(Math.max(...p2.gaps)).toBeLessThan(12);
  });

  it('never stronger than screws: screwed in two places it stays put; screwed through one hole it swings about it', () => {
    const base = I('base', BASE.sku, [0, 0, 0]);
    // a bar lying on the base, holes lined up (screwed: coincident opposed hole faces)
    const onBase = mateOnto(I('bar', BAR.sku), BAR, botHole(BAR, -40), snapW(base, BASE, topHole(BASE, -40)));
    const other = I('other', BAR.sku, [0, 0, 60]);
    const instances = [base, onBase, other];
    // holes that only line up hold nothing: it's free
    expect(anchorAxes(instances, catalog, movingBody(instances, catalog, 'bar'))).toHaveLength(0);
    // two screws: it stays put (a zip tie is never stronger than screws)
    const screw = (id: string, x: number): PlacedInstance => I(id, '2800-0004-0010', [snapW(onBase, BAR, topHole(BAR, x)).pos.x, 3, snapW(onBase, BAR, topHole(BAR, x)).pos.z]);
    const screwed = [...instances, screw('s1', -40), screw('s2', -24)];
    const body = movingBody(screwed, catalog, 'bar');
    expect(body.has('s1') && body.has('s2')).toBe(false); // the screws hold both parts: they don't ride along
    expect(anchorAxes(screwed, catalog, body)).toHaveLength(2);
    const plan = planZiptie(screwed, catalog, ['bar', topHole(BAR, 40)], ['other', topHole(BAR, 40)]);
    expect(plan.mode).toBe('fixed');
    expect(Object.keys(plan.moves)).toHaveLength(0);
    // one screw: it can swing
    expect(planZiptie([...instances, screw('s1', -40)], catalog, ['bar', topHole(BAR, 40)], ['other', topHole(BAR, 40)]).mode).toBe('hinge');
  });

  it('screwed through a single hole, a tie swings the part about that screw', () => {
    // a short "base" with one hole: build a 16 mm bar (one hole at x = 0)
    const ONE = bar('TEST-ONE', 16);
    const cat2 = { ...catalog, [ONE.sku]: ONE };
    const pivot = I('pivot', ONE.sku, [0, 0, 0]);
    const arm = mateOnto(I('arm', BAR.sku), BAR, botHole(BAR, -40), snapW(pivot, ONE, topHole(ONE, 0)));
    const post = I('post', BAR.sku, [0, 3, 60], toQuat(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2)));
    const list = [pivot, arm, post, I('screw', '2800-0004-0010', [0, 6, 0])];
    expect(anchorAxes(list, cat2, movingBody(list, cat2, 'arm')).length).toBe(1);
    const plan = planZiptie(list, cat2, ['arm', topHole(BAR, 40)], ['post', topHole(BAR, 0)]);
    expect(plan.mode).toBe('hinge');
    const m = plan.moves.arm;
    // still on its pivot hole
    const after = { ...arm, ...m };
    expect(snapW(after, BAR, botHole(BAR, -40)).pos.distanceTo(snapW(pivot, ONE, topHole(ONE, 0)).pos)).toBeLessThan(1e-4);
    // and swung toward the post
    expect(snapW(after, BAR, topHole(BAR, 40)).pos.distanceTo(snapW(post, BAR, topHole(BAR, 0)).pos)).toBeLessThan(snapW(arm, BAR, topHole(BAR, 40)).pos.distanceTo(snapW(post, BAR, topHole(BAR, 0)).pos) - 20);
  });

  it('pulled down onto another part, it swings about where it touches (ends up slanted)', () => {
    const low = I('low', BASE.sku, [0, 0, 0]);
    // a block 40 mm up under one end of the loose bar
    const high = I('high', BAR.sku, [0, 40, 120], toQuat(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2)));
    // collides: any point of the loose bar's underside inside the high bar's box (x 72 … 96 wide? -> world box)
    const box = { x0: -12, x1: 12, y1: 43, z0: 120 - 48, z1: 120 + 48 };
    const looseHigh = I('loose', BAR.sku, [0, 90, 84], toQuat(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2)));
    const collides = (moves: Record<string, { position: Vec3; quaternion: Quat }>) => {
      const m = moves.loose;
      const q = new Quaternion(...m.quaternion);
      for (let x = -48; x <= 48; x += 2) {
        const p = new Vector3(x, 0, 0).applyQuaternion(q).add(new Vector3(...m.position));
        if (p.x > box.x0 && p.x < box.x1 && p.z > box.z0 && p.z < box.z1 && p.y < box.y1 - 0.01) return { point: p.setY(box.y1) };
      }
      return null;
    };
    // tie the loose bar's far end (its x = +40, which points to −z after the turn: world z ≈ 44) down to the low base
    const list = [low, high, looseHigh];
    const lHole = botHole(BAR, 40);
    const end = snapW(looseHigh, BAR, lHole).pos;
    const tgt = BASE.snapPoints.filter((s) => s.normal[1] > 0).sort((a, b) => Math.abs(a.position[0] - end.x) - Math.abs(b.position[0] - end.x))[0];
    const plan = planZiptie(list, catalog, ['loose', lHole], ['low', tgt.id], collides);
    expect(plan.mode).toBe('free');
    const m = plan.moves.loose;
    const after = { ...looseHigh, ...m };
    // the tied end came most of the way down…
    expect(snapW(after, BAR, lHole).pos.y).toBeLessThan(end.y - 40);
    // …while the other end rests on the high bar: it's slanted, not dropped flat
    const ax = new Vector3(1, 0, 0).applyQuaternion(new Quaternion(...m.quaternion));
    expect(Math.abs(ax.y)).toBeGreaterThan(0.25);
    expect(collides(plan.moves)).toBeNull();
  });

  it('stops where the part would hit something', () => {
    const base = I('base', BASE.sku, [0, 0, 0]);
    const loose = I('loose', BAR.sku, [0, 60, 0]);
    // a wall at y = 30 (anything moved below y = 33 collides)
    const collides = (moves: Record<string, { position: Vec3; quaternion: Quat }>) => Object.values(moves).some((m) => m.position[1] < 33);
    const plan = planZiptie([base, loose], catalog, ['loose', botHole(BAR, 0)], ['base', topHole(BASE, 0)], collides);
    expect(plan.stoppedAt).toBeLessThan(1);
    expect(plan.moves.loose.position[1]).toBeGreaterThanOrEqual(33);
    expect(plan.moves.loose.position[1]).toBeLessThan(34);
  });

  it('the store: Ziptie tool clicks, copies carry ties, deleting a part drops its ties, share links keep them', () => {
    const st = useCadStore.getState();
    useCadStore.setState({ catalog: { ...st.catalog, ...catalog }, instances: [], selection: [] });
    useCadStore.setState({ instances: [I('base', BASE.sku), I('loose', BAR.sku, [0, 50, 0])] });
    st.set({ tool: 'ziptie' });
    useCadStore.getState().ziptieClick('loose', botHole(BAR, 0));
    expect(useCadStore.getState().tiePick?.instanceId).toBe('loose');
    useCadStore.getState().ziptieClick('base', topHole(BASE, 0));
    let s = useCadStore.getState();
    const tie = s.instances.find((i) => i.tie)!;
    expect(tie.tie).toEqual({ a: ['loose', botHole(BAR, 0)], b: ['base', topHole(BASE, 0)] });
    expect(s.instances.find((i) => i.instanceId === 'loose')!.position[1]).toBeCloseTo(3.2, 1); // pulled down onto the base
    // share link round trip
    const back = decodeBuild(encodeBuild(s.instances))!;
    const bt = back.find((i) => i.tie)!;
    expect(back.find((i) => i.instanceId === bt.tie!.a[0])!.sku).toBe(BAR.sku);
    expect(bt.tie!.b[1]).toBe(topHole(BASE, 0));
    // duplicating both parts + the tie keeps the copy tied to the copies; duplicating one part alone leaves the tie out
    s.select(['base', 'loose', tie.instanceId]);
    useCadStore.getState().duplicateSelected();
    s = useCadStore.getState();
    const ties = s.instances.filter((i) => i.tie);
    expect(ties).toHaveLength(2);
    expect(ties[1].tie!.a[0]).not.toBe('loose');
    expect(s.instances.some((i) => i.instanceId === ties[1].tie!.a[0])).toBe(true);
    s.select(['loose']);
    useCadStore.getState().removeSelected();
    expect(useCadStore.getState().instances.filter((i) => i.tie)).toHaveLength(1);
    useCadStore.setState({ instances: [], tool: 'select' });
  });

  it('Live Test: zip-tied parts are one piece, the strap itself is not a body', () => {
    const base = I('base', BASE.sku);
    const loose = I('loose', BAR.sku, [0, 40, 0]); // floating, not touching
    const tie = tieInstance('tie', ['loose', botHole(BAR, 0)], ['base', topHole(BASE, 0)], new Vector3());
    const rig = buildRig([base, loose, tie], catalog, { keepDetached: true });
    const ids = rig.bodies.map((b) => b.parts.map((p) => p.instanceId));
    expect(ids.flat()).not.toContain('tie');
    expect(ids.some((l) => l.includes('base') && l.includes('loose'))).toBe(true);
    // without the tie they're separate
    const apart = buildRig([base, loose], catalog, { keepDetached: true }).bodies.map((b) => b.parts.map((p) => p.instanceId));
    expect(apart.some((l) => l.includes('base') && l.includes('loose'))).toBe(false);
  });

  it('the store: a plate placed in the scene gets bent by its tie', () => {
    const pp = platePart(plateSku(spec({ pattern: 'm4', bend: 90, shapes: [{ id: 'a', kind: 'rect', x: 0, y: 0, w: 160, h: 48 }] })))!;
    const st = useCadStore.getState();
    useCadStore.setState({ catalog: { ...st.catalog, ...catalog }, instances: [] });
    const plate = I('pl', pp.sku, [0, 10, 0]);
    const b = mateOnto(I('b', BAR.sku), BAR, BAR.snapPoints.find((s) => s.normal[1] > 0 && Math.abs(s.position[0] - 40) < 1e-6)!.id, snapW(plate, pp, holeAt(pp, -32, 0, 'bottom')));
    const low = I('low', BAR.sku, [72, -30, 0]);
    // screwed to the bar (a plate only resting on it would just be pulled over)
    const sp = snapW(plate, pp, holeAt(pp, -32, 0, 'top')).pos;
    const screw = I('sc', '2800-0004-0010', [sp.x, sp.y, sp.z]);
    // (the plate's catalogue entry is made from its SKU by the store)
    useCadStore.setState({ instances: [plate, b, low, screw] });
    expect(useCadStore.getState().catalog[pp.sku]).toBeTruthy();
    const v0 = useCadStore.getState().plateVersion;
    useCadStore.getState().set({ tool: 'ziptie' });
    useCadStore.getState().ziptieClick('pl', holeAt(pp, 72, 0, 'bottom'));
    useCadStore.getState().ziptieClick('low', topHole(BAR, 0));
    const s = useCadStore.getState();
    expect(s.plateVersion).toBeGreaterThan(v0);
    expect(s.instances.find((i) => i.instanceId === 'pl')!.position).toEqual([0, 10, 0]); // held by the bar: it bends, not moves
    expect(snapW(plate, pp, holeAt(pp, 72, 0, 'bottom')).pos.y).toBeLessThan(0);
    useCadStore.setState({ instances: [], tool: 'select' });
  });
});

void v3;
