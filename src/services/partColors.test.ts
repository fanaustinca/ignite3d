// Parts whose colours come from the asset pipeline (one material per colour in the .glb), and the mesh cache key that
// makes browsers drop older uncoloured copies they kept in IndexedDB.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { meshCacheKey } from './assetLoader';
import type { CatalogPart } from '../types/cad';

function materials(sku: string): number[][] {
  const b = readFileSync(`public/parts/${sku}.glb`);
  const n = b.readUInt32LE(12);
  const j = JSON.parse(b.subarray(20, 20 + n).toString('utf8')) as { materials: { pbrMetallicRoughness: { baseColorFactor: number[] } }[] };
  return j.materials.map((m) => m.pbrMetallicRoughness.baseColorFactor);
}
const near = (cols: number[][], rgb: number[], tol = 0.08) => cols.some((c) => rgb.every((v, i) => Math.abs(c[i] - v) < tol));

describe('pipeline colours', () => {
  it('cached meshes from before the hub / battery colours are not reused', () => {
    expect(meshCacheKey({ sku: 'REV-31-1595' } as CatalogPart)).toBe('part-mesh-v4-REV-31-1595');
    expect(meshCacheKey({ sku: 'x', isCustom: true } as CatalogPart)).toBe('part-mesh-x');
  });

  it('REV hubs: black housing, ivory JST ports, orange panels', () => {
    if (!existsSync('public/parts/REV-31-1595.glb')) return;
    for (const sku of ['REV-31-1595', 'REV-31-1153']) {
      const c = materials(sku);
      expect(c.length).toBeGreaterThanOrEqual(6);
      expect(near(c, [0.84, 0.81, 0.72])).toBe(true); // JST
      expect(near(c, [0.89, 0.14, 0.015])).toBe(true); // orange (linear)
      expect(near(c, [0.012, 0.012, 0.014], 0.02)).toBe(true); // housing
    }
  });

  it('battery mount carries goBILDA’s nested battery: black wrap, white label, yellow band, red lead, yellow XT30', () => {
    if (!existsSync('public/parts/1209-0001-0001.glb')) return;
    const c = materials('1209-0001-0001');
    for (const rgb of [[0.018, 0.018, 0.02], [0.86, 0.86, 0.84], [0.93, 0.62, 0.02], [0.62, 0.03, 0.02], [0.85, 0.55, 0.05]]) expect(near(c, rgb, 0.03)).toBe(true);
    const cat = (JSON.parse(readFileSync('public/catalog.json', 'utf8')) as { parts: { sku: string; dimensions: number[] }[] }).parts;
    const d = cat.find((p) => p.sku === '1209-0001-0001')!.dimensions;
    // mount 48 × 20 × 128 + the 43.6 mm-tall pack above its floor, lead out of one end
    expect(d[0]).toBeCloseTo(48, 0);
    expect(d[1]).toBeGreaterThan(50);
    expect(d[2]).toBeGreaterThan(200);
  });
});
