import { describe, expect, it } from 'vitest';
import type { PlacedInstance } from '../types/cad';
import { merge3 } from './merge';

const P = (id: string, x = 0, extra: Partial<PlacedInstance> = {}): PlacedInstance => ({ instanceId: id, sku: 'S', position: [x, 0, 0], quaternion: [0, 0, 0, 1], hidden: false, ghosted: false, ...extra });

describe('three-way merge of two people editing one build', () => {
  const base = [P('a'), P('b'), P('c')];
  it('keeps both sides: their move of A, my move of B, their new part, my new part, their delete of C', () => {
    const mine = [P('a'), P('b', 50), P('c'), P('m1')];
    const theirs = [P('a', 10), P('b'), P('t1')];
    const out = merge3(base, mine, theirs);
    const by = Object.fromEntries(out.map((i) => [i.instanceId, i.position[0]]));
    expect(by).toEqual({ a: 10, b: 50, t1: 0, m1: 0 });
  });
  it('the same part changed by both: mine wins; deleted by me and untouched by them: gone', () => {
    const out = merge3(base, [P('a', 5), P('b')], [P('a', 7), P('b'), P('c')]);
    expect(out.map((i) => [i.instanceId, i.position[0]])).toEqual([['a', 5], ['b', 0]]);
  });
  it('a part I deleted that they changed comes back (their edit is newer than my delete of the old version)', () => {
    const out = merge3(base, [P('a'), P('b')], [P('a'), P('b'), P('c', 3)]);
    expect(out.find((i) => i.instanceId === 'c')?.position[0]).toBe(3);
  });
  it('key order / undefined fields do not count as changes', () => {
    const b = [{ ...P('a'), groupId: undefined }];
    const m = [{ ghosted: false, hidden: false, quaternion: [0, 0, 0, 1], position: [0, 0, 0], sku: 'S', instanceId: 'a' } as PlacedInstance];
    expect(merge3(b, m, [P('a', 9)])[0].position[0]).toBe(9);
  });
});
