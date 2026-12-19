import { describe, expect, it } from 'vitest';
import { Box3, Vector3 } from 'three';
import { SIZE_LIMIT_MM, sizeCheck } from './metrics';
import { heldBy, setLockCheck } from './locks';

describe('18-inch size check', () => {
  const box = (x: number, y: number, z: number) => new Box3(new Vector3(0, 0, 0), new Vector3(x, y, z));

  it('an empty robot is size zero and not over', () => {
    const r = sizeCheck(new Box3());
    expect(r.over).toBe(false);
    expect(r.axes).toEqual([]);
    expect(r.size.toArray()).toEqual([0, 0, 0]);
  });

  it('exactly 18 inches (and float noise on it) still fits', () => {
    expect(sizeCheck(box(SIZE_LIMIT_MM, SIZE_LIMIT_MM, SIZE_LIMIT_MM)).over).toBe(false);
    expect(sizeCheck(box(SIZE_LIMIT_MM + 1e-9, 100, 100)).over).toBe(false);
  });

  it('names each axis that is over, height labelled', () => {
    expect(sizeCheck(box(SIZE_LIMIT_MM + 1, 100, 100)).axes).toEqual(['X']);
    expect(sizeCheck(box(100, 500, 100)).axes).toEqual(['Y (height)']);
    const all = sizeCheck(box(500, 500, 500));
    expect(all.over).toBe(true);
    expect(all.axes).toEqual(['X', 'Y (height)', 'Z']);
    expect(all.size.toArray()).toEqual([500, 500, 500]);
  });
});

describe('soft part locks', () => {
  it('nobody holds anything until presence sets a check', () => {
    expect(heldBy('a')).toBeNull();
  });

  it('asks the current check, and the newest check wins', () => {
    const ann = { name: 'Ann', color: '#ff6a13' };
    setLockCheck((id) => (id === 'a' ? ann : null));
    expect(heldBy('a')).toEqual(ann);
    expect(heldBy('b')).toBeNull();
    setLockCheck(() => null);
    expect(heldBy('a')).toBeNull();
  });
});
