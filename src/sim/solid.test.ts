import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { solidBoxes } from './solid';
import { toothPlaneFromMesh } from '../lib/chain';

/** Triangles of an axis-aligned box (closed). */
function boxTris(min: number[], max: number[]) {
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [2, 3, 7], [2, 7, 6], [1, 2, 6], [1, 6, 5], [0, 4, 7], [0, 7, 3]];
  return f.flatMap((t) => t.flatMap((k) => v[k]));
}
const inside = (bs: ReturnType<typeof solidBoxes>, p: number[]) => bs.some((b) => b.min.every((m, k) => p[k] >= m - 1e-6) && b.max.every((m, k) => p[k] <= m + 1e-6));

describe('solid collision boxes', () => {
  it('a closed part is solid all the way through (a ball can’t sink into a hollow shell)', () => {
    const bs = solidBoxes(new Float32Array(boxTris([-40, -20, -10], [40, 20, 10])));
    expect(bs.length).toBeLessThanOrEqual(8);
    expect(inside(bs, [0, 0, 0])).toBe(true);
    expect(inside(bs, [39, 19, 9])).toBe(true);
    expect(inside(bs, [45, 0, 0])).toBe(false);
  });
  it('a thin plate stays thin, and a U-channel keeps its open inside', () => {
    const plate = solidBoxes(new Float32Array(boxTris([-150, -1.25, -24], [150, 1.25, 24])));
    for (const b of plate) expect(b.max[1] - b.min[1]).toBeLessThan(3);
    // U-channel 48 × 48, 2.5 mm walls, 200 long: base + two sides
    const u = new Float32Array([...boxTris([-100, -24, -24], [100, -21.5, 24]), ...boxTris([-100, -24, -24], [100, 24, -21.5]), ...boxTris([-100, -24, 21.5], [100, 24, 24])]);
    const bs = solidBoxes(u);
    expect(inside(bs, [0, 5, 0]), 'the channel’s inside is open').toBe(false);
    expect(inside(bs, [0, -23, 0])).toBe(true);
    expect(inside(bs, [0, 10, 23])).toBe(true);
    expect(bs.length).toBeLessThanOrEqual(20);
  });
});

describe('sprocket tooth plane', () => {
  it('a set-screw sprocket’s chain runs on its toothed plate, not the middle of plate + hub', () => {
    // tooth ring r = 14 at y ∈ [1, 4]; hub r = 8 at y ∈ [−6, 1]
    const pts: number[] = [];
    const ring = (r: number, y0: number, y1: number) => {
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2, b = ((k + 1) / 24) * Math.PI * 2;
        const p = (t: number, y: number) => [Math.cos(t) * r, y, Math.sin(t) * r];
        pts.push(...p(a, y0), ...p(b, y0), ...p(a, y1), ...p(b, y0), ...p(b, y1), ...p(a, y1));
      }
    };
    ring(14, 1, 4);
    ring(8, -6, 1);
    const y = toothPlaneFromMesh(new Float32Array(pts), new Vector3(0, 1, 0), new Vector3());
    expect(y).toBeCloseTo(2.5, 1);
  });
});
