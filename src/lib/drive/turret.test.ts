// The goBILDA turret's single mesh is split into base / turntable / pinion for Live Test: whole solids, so the big
// gear's teeth next to the pinion stay on the turntable (they used to be cut off onto the pinion and turn with it).
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { BufferAttribute, BufferGeometry } from 'three';
import { BUILTIN_CATALOG, USING_REAL_CATALOG } from '../../data/catalog';
import { pieceLabels, pieceOf, splitGeometry, turretGeom } from './turret';

const GLB = 'public/parts/3208-0004-0001.glb';

async function turretMesh() {
  const b = readFileSync(GLB);
  const jl = b.readUInt32LE(12);
  const js = JSON.parse(b.subarray(20, 20 + jl).toString());
  const bin = b.subarray(20 + jl + 8);
  const pr = js.meshes[0].primitives[0];
  const ext = pr.extensions.KHR_draco_mesh_compression;
  const bv = js.bufferViews[ext.bufferView];
  const data = new Int8Array(bin.buffer, bin.byteOffset + (bv.byteOffset ?? 0), bv.byteLength);
  // (draco3d comes with three-stdlib)
  const draco3d = (await import('draco3d')).default as unknown as { createDecoderModule: (o: object) => Promise<any> };
  const M = await draco3d.createDecoderModule({});
  const dec = new M.Decoder(), buf = new M.DecoderBuffer(), mesh = new M.Mesh();
  buf.Init(data, data.length);
  expect(dec.DecodeBufferToMesh(buf, mesh).ok()).toBe(true);
  const nP = mesh.num_points(), nF = mesh.num_faces();
  const arr = new M.DracoFloat32Array();
  dec.GetAttributeFloatForAllPoints(mesh, dec.GetAttributeByUniqueId(mesh, ext.attributes.POSITION), arr);
  const P = new Float32Array(nP * 3);
  for (let i = 0; i < nP * 3; i++) P[i] = arr.GetValue(i);
  const I = new Uint32Array(nF * 3), fa = new M.DracoInt32Array();
  for (let f = 0; f < nF; f++) {
    dec.GetFaceFromMesh(mesh, f, fa);
    for (let k = 0; k < 3; k++) I[f * 3 + k] = fa.GetValue(k);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(P, 3));
  g.setIndex(new BufferAttribute(I, 1));
  return g;
}

describe.skipIf(!USING_REAL_CATALOG || !existsSync(GLB))('gear-driven turret mesh split', () => {
  it('the pinion piece is the pinion gear only — no teeth of the big gear go with it', async () => {
    const part = BUILTIN_CATALOG.find((p) => p.sku === '3208-0004-0001')!;
    const g = await turretMesh();
    const geo = turretGeom(part);
    const at = pieceOf(part);
    const labels = pieceLabels(g, at);
    const pin = splitGeometry(g, at, 'pinion', labels);
    const ring = splitGeometry(g, at, 'ring', labels);
    const base = splitGeometry(g, at, 'base', labels);
    // every triangle goes to exactly one piece
    const n = (x: BufferGeometry) => x.attributes.position.count / 3;
    expect(n(pin) + n(ring) + n(base)).toBe(g.index!.count / 3);
    // the pinion stays round its own axis, out to its tooth tips (the old split reached 8 mm into the big gear: −34 mm)
    const bb = pin.boundingBox!;
    expect(bb.min.x).toBeGreaterThan(-geo.pinionR - 3);
    expect(bb.max.x).toBeLessThan(geo.pinionR + 3);
    // and the big gear's teeth at the mesh point are on the turntable
    const p = ring.attributes.position;
    let atMesh = 0;
    for (let i = 0; i < p.count; i++) if (p.getY(i) > 1 && Math.hypot(p.getX(i) - (geo.ring.x + geo.ringR), p.getZ(i)) < 4) atMesh++;
    expect(atMesh).toBeGreaterThan(100);
  }, 60000);
});
