import { describe, expect, it } from 'vitest';
import { BoxGeometry, CylinderGeometry, Vector3 } from 'three';
import { liteReady, simplifyLite, LITE_ERROR_MM } from './liteMesh.core';

describe('lighter drawing meshes', () => {
  it('cuts a finely tessellated part down, keeping its surface and sharp edges', async () => {
    await liteReady;
    // a 48 mm wheel-like cylinder tessellated far finer than can be seen (flat-shaded seams on every cap edge)
    const g = new CylinderGeometry(24, 24, 16, 256, 40).toNonIndexed();
    g.computeVertexNormals();
    const pos = g.attributes.position.array as Float32Array;
    const out = simplifyLite({ position: Float32Array.from(pos), normal: Float32Array.from(g.attributes.normal.array as Float32Array), index: null })!;
    expect(out).not.toBeNull();
    const before = pos.length / 9, after = out.index.length / 3;
    expect(after).toBeLessThan(before / 5);
    // every vertex left still lies on the real surface
    for (let i = 0; i < out.position.length; i += 3) {
      const x = out.position[i], y = out.position[i + 1], z = out.position[i + 2];
      const r = Math.hypot(x, z);
      const onSide = Math.abs(r - 24) < 0.01 && Math.abs(y) <= 8.001;
      const onCap = Math.abs(Math.abs(y) - 8) < 0.01 && r <= 24.01;
      expect(onSide || onCap).toBe(true);
    }
    // the cap stays flat-shaded and the side smooth (normals come from the real ones)
    for (let i = 0; i < out.normal.length; i += 3) {
      const n = new Vector3(out.normal[i], out.normal[i + 1], out.normal[i + 2]);
      expect(Math.abs(n.length() - 1)).toBeLessThan(1e-3);
      expect(Math.abs(n.y) > 0.999 || Math.abs(n.y) < 0.02).toBe(true);
    }
    expect(LITE_ERROR_MM).toBeLessThanOrEqual(0.1);
  });

  it('leaves small meshes alone', async () => {
    await liteReady;
    const g = new BoxGeometry(10, 10, 10);
    expect(simplifyLite({ position: g.attributes.position.array as Float32Array, normal: g.attributes.normal.array as Float32Array, index: Uint32Array.from(g.index!.array) })).toBeNull();
  });
});
