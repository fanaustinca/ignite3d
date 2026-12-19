// Chain tool geometry on made-up sprockets: loop length, what can take a chain, link count, finding the sprockets again.
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { CHAIN_KINDS, TREAD_KINDS, chainInstance, chainLinks, checkChain, isChainSku, isTreadSku, kindsFor, loopLength, resolveChain, type Sprocket } from './chain';
import type { PlacedInstance } from '../types/cad';

const inst = (instanceId: string): PlacedInstance => ({ instanceId, sku: 'S', position: [0, 0, 0], quaternion: [0, 0, 0, 1], hidden: false, ghosted: false });
const spr = (id: string, c: [number, number, number], r = 20, extra: Partial<Sprocket> = {}): Sprocket => ({ inst: inst(id), kind: 'sprocket', c: new Vector3(...c), d: new Vector3(0, 0, 1), r, teeth: Math.round((2 * Math.PI * r) / 8), pitch: 8, ...extra });
const PLASTIC = CHAIN_KINDS[0].sku;

describe('chain geometry', () => {
  it('loop length: two equal sprockets = two straight runs + one full circle; bigger B adds wrap', () => {
    expect(loopLength(200, 20, 20)).toBeCloseTo(400 + 2 * Math.PI * 20, 6);
    expect(loopLength(200, 10, 30)).toBeGreaterThan(loopLength(200, 20, 20) - 1e-9);
    expect(loopLength(200, 10, 30)).toBeCloseTo(loopLength(200, 30, 10), 9); // symmetric
  });

  it('says why two sprockets cannot take a chain', () => {
    const a = spr('a', [0, 0, 0]);
    expect(checkChain(a, a).reason).toMatch(/different/);
    expect(checkChain(a, spr('b', [200, 0, 0], 20, { kind: 'pulley' })).reason).toMatch(/pulley/);
    expect(checkChain(a, spr('b', [200, 0, 0], 20, { pitch: 5 })).reason).toMatch(/pitch/);
    expect(checkChain(a, spr('b', [200, 0, 0], 20, { d: new Vector3(0, 1, 0) })).reason).toMatch(/parallel/);
    expect(checkChain(a, spr('b', [200, 0, 8])).reason).toMatch(/in line/);
    expect(checkChain(a, spr('b', [41, 0, 0])).reason).toMatch(/too close/);
  });

  it('roller chain: an even number of links, just long enough; a track can be odd', () => {
    const a = spr('a', [0, 0, 0]), b = spr('b', [203, 0, 0]);
    const c = checkChain(a, b);
    expect(c.ok).toBe(true);
    expect(c.links! % 2).toBe(0);
    const L = loopLength(203, 20, 20);
    expect(c.links! * 8).toBeGreaterThanOrEqual(L - 0.15 * 8);
    expect(c.slack).toBeCloseTo(c.links! * 8 - L, 9);
    expect(c.slack!).toBeLessThan(2 * 8);
    // a 24 mm pitch track: whatever count fits
    const t1 = spr('t1', [0, 0, 0], 40, { kind: 'track', pitch: 24 }), t2 = spr('t2', [0, 0, 0], 40, { kind: 'track', pitch: 24 });
    const counts = new Set<number>();
    for (let x = 300; x < 324; x += 3) counts.add(checkChain(t1, { ...t2, c: new Vector3(x, 0, 0) }).links! % 2);
    expect(counts.size).toBe(2);
  });

  it('a chain sits between its sprockets and finds them again (and loses them when one moves off its line)', () => {
    const a = spr('a', [10, 5, 3]), b = spr('b', [150, 90, 3]), other = spr('o', [400, 0, 3]);
    const ch = chainInstance(a, b, PLASTIC, 'ch');
    expect(ch.position).toEqual([80, 47.5, 3]);
    const r = resolveChain(ch, [other, b, a])!;
    expect([r.a.inst.instanceId, r.b.inst.instanceId].sort()).toEqual(['a', 'b']);
    expect(r.links).toBe(checkChain(a, b).links);
    expect(resolveChain(ch, [a, { ...b, c: new Vector3(150, 95, 3) }])).toBeNull();
    expect(resolveChain(ch, [a])).toBeNull();
    // a tread kind doesn't run on chain sprockets
    expect(resolveChain({ ...ch, sku: TREAD_KINDS[0].sku }, [a, b])).toBeNull();
  });

  it('links are evenly spaced round the loop, on the pitch circles at the ends', () => {
    const d = 160, r1 = 12, r2 = 30, n = 60;
    const pts = chainLinks({ r: r1 }, { r: r2 }, d, n);
    expect(pts).toHaveLength(n);
    const step = loopLength(d, r1, r2) / n;
    for (let k = 0; k < n; k++) {
      const p = pts[k].p, q = pts[(k + 1) % n].p;
      // chord ≤ arc step, and not much shorter even round the small sprocket
      expect(p.distanceTo(q)).toBeLessThanOrEqual(step + 1e-6);
      expect(p.distanceTo(q)).toBeGreaterThan(step * 0.95);
      expect(Math.abs(pts[k].dir.length() - 1)).toBeLessThan(1e-9);
      // never inside either pitch circle
      expect(p.distanceTo(new Vector3(-d / 2, 0, 0))).toBeGreaterThan(r1 - 1e-6);
      expect(p.distanceTo(new Vector3(d / 2, 0, 0))).toBeGreaterThan(r2 - 1e-6);
    }
  });

  it('knows its kinds', () => {
    expect(isChainSku(PLASTIC) && !isTreadSku(PLASTIC)).toBe(true);
    expect(isChainSku(TREAD_KINDS[0].sku) && isTreadSku(TREAD_KINDS[0].sku)).toBe(true);
    expect(isChainSku('1120-0001-0048')).toBe(false);
    expect(kindsFor({ kind: 'sprocket', pitch: 8 }, false).map((k) => k.sku)).toEqual(CHAIN_KINDS.map((k) => k.sku));
    expect(kindsFor({ kind: 'track', pitch: 24 }, true).every((k) => k.on === 'track')).toBe(true);
    expect(kindsFor({ kind: 'pulley', pitch: 3 }, true)).toEqual([]);
  });
});
