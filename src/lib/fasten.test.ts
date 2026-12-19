// Smart Fasten's pure helpers: screw length choice, spreading screws over a joint, one key per screw location.
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { axisKey, chooseScrew, spreadPick } from './fasten';
import { NUT_HEIGHT, SCREW_LENGTHS } from '../data/catalog';

describe('chooseScrew', () => {
  it('through-bolt: the shortest screw that clears the grip plus the nut', () => {
    expect(chooseScrew(4.8, false, 0)).toEqual({ length: SCREW_LENGTHS.find((L) => L >= 4.8 + NUT_HEIGHT) });
    expect(chooseScrew(5, false, 0)).toEqual({ length: 10 }); // exactly grip + nut fits
    expect(chooseScrew(5.01, false, 0)).toEqual({ length: 12 });
    expect(chooseScrew(100, false, 0)).toBeNull(); // nothing long enough
  });

  it('into a thread: at least 4 mm of thread (or all there is), never past the end of the tapped hole', () => {
    // 3 mm plate onto a blind tapped hole (≈ 6 mm of thread): 8 mm (5 in the thread) is the first that bites 4 mm
    expect(chooseScrew(3, true, 0)).toEqual({ length: 8 });
    // a deep standoff takes up to 12 mm of thread
    expect(chooseScrew(4.8, true, 40)).toEqual({ length: 10 });
    // an exact fit counts despite floating point
    expect(chooseScrew(6 - 1e-9, true, 0)?.length).toBe(10);
    // a shallow 2 mm tapped plate: a screw that only reaches 2 mm in is what fits
    expect(chooseScrew(6, true, 2)).toEqual({ length: 8 });
  });

  it('a crossing hole limits the thread engagement: shorter screw, with a warning', () => {
    const r = chooseScrew(6, true, 12, {}, 2.5)!;
    expect(r.length).toBe(8);
    expect(r.warning).toMatch(/crossing hole/);
    // no length lands between grip + 2 and grip + the limit
    expect(chooseScrew(6, true, 12, {}, 1)).toBeNull();
  });

  it('uses the lengths and nut height it is given', () => {
    expect(chooseScrew(4, false, 0, { lengths: [30, 7, 15], nutHeight: 3 })).toEqual({ length: 7 });
  });
});

describe('spreadPick', () => {
  const pts = [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(100, 0, 0), new Vector3(50, 0, 0), new Vector3(0, 100, 0)];
  const pos = (v: Vector3) => v;

  it('keeps everything when there is room', () => {
    expect(spreadPick(pts, pos, 5)).toEqual(pts);
    expect(spreadPick(pts, pos, 0)).toEqual([]);
  });

  it('picks points far apart, starting from the one farthest from the middle', () => {
    const two = spreadPick(pts, pos, 2);
    expect(two).toHaveLength(2);
    expect(two[0].distanceTo(two[1])).toBeGreaterThan(100);
    const three = spreadPick(pts, pos, 3);
    // never both of the two points 1 mm apart
    expect(three.includes(pts[0]) && three.includes(pts[1])).toBe(false);
  });

  it('counts screws already in the joint as picked', () => {
    const got = spreadPick(pts, pos, 1, [new Vector3(100, 0, 0)]);
    expect(got).toHaveLength(1);
    expect(got[0]).toBe(pts[4]); // farthest from the screw that is already there
  });

  it('stops when it runs out of items', () => {
    expect(spreadPick(pts.slice(0, 2), pos, 5, [new Vector3(9, 9, 9)])).toHaveLength(2);
  });
});

describe('axisKey', () => {
  it('is the same for the same screw spot (half-mm grid, any direction length) and differs by direction', () => {
    const d = new Vector3(0, 0, 1);
    expect(axisKey(new Vector3(10, 20, 30), d)).toBe(axisKey(new Vector3(10.1, 19.9, 30.2), d.clone().multiplyScalar(5)));
    expect(axisKey(new Vector3(10, 20, 30), d)).not.toBe(axisKey(new Vector3(10, 20, 30), d.clone().negate()));
    expect(axisKey(new Vector3(10, 20, 30), d)).not.toBe(axisKey(new Vector3(11, 20, 30), d));
  });
});
