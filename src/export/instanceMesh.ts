// Parts whose shape depends on the copy: a bent polyurethane plate, a zip tie (drawn between its two holes).
// Exports write these copies as their own meshes (instance frame).
import type { CatalogPart, PlacedInstance } from '../types/cad';
import { plateShape } from '../lib/plate/registry';
import { plateMesh } from '../lib/plate/mesh';
import { tieGeometry, tiePath } from '../lib/ziptie';

/** Triangles (instance frame, xyz × 3 per triangle) of a copy that differs from its catalogue part, else null. */
export function instanceTriangles(inst: PlacedInstance, catalog: Record<string, CatalogPart>, byId: Map<string, PlacedInstance>): Float32Array | null {
  const part = catalog[inst.sku];
  if (!part) return null;
  if (part.plate) {
    const sh = plateShape(inst.instanceId);
    return sh && !sh.field.flat ? plateMesh(part, sh.field).position : null;
  }
  if (inst.tie) {
    const path = tiePath(inst, byId, catalog);
    if (!path) return new Float32Array(0);
    const g = tieGeometry(path).toNonIndexed();
    const t = Float32Array.from(g.getAttribute('position').array as ArrayLike<number>);
    g.dispose();
    // the strap is drawn in world space; the tie's own frame is a plain offset
    for (let i = 0; i < t.length; i += 3) {
      t[i] -= inst.position[0];
      t[i + 1] -= inst.position[1];
      t[i + 2] -= inst.position[2];
    }
    // (rotation: ties are always placed unrotated)
    return t;
  }
  return null;
}
