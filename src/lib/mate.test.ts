// Mate faces tool + turn by any angle: custom parts at odd angles without hole snapping.
import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { useCadStore } from '../store/useCadStore';
import type { CatalogPart, PlacedInstance, Quat } from '../types/cad';
import { meshPieces } from '../sim/engine';

const get = () => useCadStore.getState();
const P: CatalogPart = { sku: 'T-BLOCK', name: 'Test Block', category: 'Custom', isCustom: true, massGrams: 10, priceUsd: 1, snapPoints: [], bounds: [[-10, -10, -10], [10, 10, 10]] };
const inst = (id: string, position: [number, number, number], quaternion: Quat = [0, 0, 0, 1]): PlacedInstance => ({ instanceId: id, sku: 'T-BLOCK', position, quaternion, hidden: false, ghosted: false });

describe('Mate faces', () => {
  it('puts the picked face flat on a face at any angle, then R / Turn spin it about that face', () => {
    useCadStore.setState({ catalog: { ...get().catalog, [P.sku]: P } });
    // B is turned 30° about Z: its +X face points (cos30, sin30, 0)
    const qb = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 6);
    get().setInstances([inst('A', [0, 0, 0]), inst('B', [100, 50, 0], qb.toArray() as Quat)]);
    const nB = new Vector3(1, 0, 0).applyQuaternion(qb);
    const pB = new Vector3(100, 50, 0).addScaledVector(nB, 10);
    get().mateFaces({ instanceId: 'A', point: [10, 0, 0], normal: [1, 0, 0] }, { point: pB.toArray() as [number, number, number], normal: nB.toArray() as [number, number, number] });
    const a = get().instances.find((i) => i.instanceId === 'A')!;
    const qa = new Quaternion(...a.quaternion);
    // A's +X face now faces into B's +X face, and its centre sits 10 mm out from B's face
    expect(new Vector3(1, 0, 0).applyQuaternion(qa).dot(nB)).toBeCloseTo(-1, 6);
    const faceA = new Vector3(10, 0, 0).applyQuaternion(qa).add(new Vector3(...a.position));
    expect(faceA.distanceTo(pB)).toBeLessThan(1e-6);
    expect(a.snapAxis).toBeTruthy();
    // turn 7° about the mated face: the face stays on B
    get().select(['A']);
    get().rotateSelected(7);
    const a2 = get().instances.find((i) => i.instanceId === 'A')!;
    const q2 = new Quaternion(...a2.quaternion);
    expect(new Vector3(1, 0, 0).applyQuaternion(q2).dot(nB)).toBeCloseTo(-1, 6);
    const face2 = new Vector3(10, 0, 0).applyQuaternion(q2).add(new Vector3(...a2.position));
    expect(face2.distanceTo(pB)).toBeLessThan(1e-6);
    expect(new Vector3(0, 1, 0).applyQuaternion(q2).angleTo(new Vector3(0, 1, 0).applyQuaternion(qa)) * (180 / Math.PI)).toBeCloseTo(7, 4);
  });
});

describe('Live Test colliders for printed parts', () => {
  it('splits a mesh into its closed convex blocks (touching blocks stay separate solids)', () => {
    const cube = (x0: number): number[] => {
      const c = (x: number, y: number, z: number) => [x0 + x, y, z];
      const q = (a: number[], b: number[], d: number[], e: number[]) => [...a, ...b, ...d, ...a, ...d, ...e];
      const v = [c(0, 0, 0), c(1, 0, 0), c(1, 1, 0), c(0, 1, 0), c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)];
      return [...q(v[0], v[3], v[2], v[1]), ...q(v[4], v[5], v[6], v[7]), ...q(v[0], v[1], v[5], v[4]), ...q(v[2], v[3], v[7], v[6]), ...q(v[1], v[2], v[6], v[5]), ...q(v[0], v[4], v[7], v[3])];
    };
    const tris = new Float32Array([...cube(0), ...cube(1)]); // two unit cubes face to face
    const ps = meshPieces(tris);
    const solids = ps.filter((p) => p.convex);
    expect(solids.length).toBe(2);
  });
});

describe('robot size', () => {
  it('a wheel turned on its own axle still measures its diameter (not its turned bounding box)', async () => {
    const { robotBounds } = await import('./metrics');
    const W: CatalogPart = { sku: 'T-WHEEL', name: 'Test Wheel 104mm', category: 'Wheels', massGrams: 100, priceUsd: 1, snapPoints: [], bounds: [[-19, -52, -52], [19, 52, 52]] };
    // axle (local X) along world Z, then turned 45° about it
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 4).multiply(new Quaternion().setFromUnitVectors(new Vector3(1, 0, 0), new Vector3(0, 0, 1)));
    const b = robotBounds([{ instanceId: 'w', sku: 'T-WHEEL', position: [0, 0, 0], quaternion: q.toArray() as Quat, hidden: false, ghosted: false }], { 'T-WHEEL': W });
    expect(b.max.x - b.min.x).toBeCloseTo(104, 3);
    expect(b.max.y - b.min.y).toBeCloseTo(104, 3);
    expect(b.max.z - b.min.z).toBeCloseTo(38, 3);
  });
});
