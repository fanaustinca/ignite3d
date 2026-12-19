// Limelight 3A: official FOV, its camera at the lens looking out of the front face, and the color pipeline.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { findBlobs, LIMELIGHT_3A, limelightCamera, LL_ASPECT, poseLimelight } from './limelight';

describe('Limelight 3A', () => {
  it('uses the FOV from docs.limelightvision.io (H 54.5°, V 42°, 640×480)', () => {
    expect(LIMELIGHT_3A.hFovDeg).toBe(54.5);
    expect(LIMELIGHT_3A.vFovDeg).toBe(42);
    const cam = limelightCamera();
    expect(cam.fov).toBe(42);
    // horizontal FOV out of the camera's aspect
    const h = (2 * Math.atan(Math.tan((cam.fov * Math.PI) / 360) * cam.aspect) * 180) / Math.PI;
    expect(h).toBeCloseTo(54.5, 6);
    expect(LL_ASPECT).toBeGreaterThan(1.3);
    expect(LL_ASPECT).toBeLessThan(1.37);
  });

  it('sits at the lens and looks out of the front face (+Y in the part frame), image up = part −Z (logo under the lens)', () => {
    const cam = limelightCamera();
    // camera bolted lying on its back (lens up), 100 mm forward, on a body at the origin
    poseLimelight(cam, new Matrix4(), { position: [100, 0, 0], quaternion: [0, 0, 0, 1] }, 0.001);
    expect(cam.position.x).toBeCloseTo(0.1, 6);
    expect(cam.position.y).toBeCloseTo(0.0168, 6);
    expect(cam.position.z).toBeCloseTo(-0.005, 6);
    const look = new Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    expect(look.y).toBeCloseTo(1, 6);
    const up = new Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
    expect(up.z).toBeCloseTo(-1, 6);
    // mounted facing forward (+X world) on a body that's turned 90° about Y: looks along world −Z
    const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), new Vector3(1, 0, 0));
    const body = new Matrix4().makeRotationY(Math.PI / 2).setPosition(1, 0, 0);
    poseLimelight(cam, body, { position: [0, 50, 0], quaternion: [q.x, q.y, q.z, q.w] }, 0.001);
    const l2 = new Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    expect(l2.z).toBeCloseTo(-1, 6);
  });

  it('color pipeline finds a yellow ball, with tx/ty off the crosshair and ta in % of the image', () => {
    const w = 40, h = 30;
    const px = new Uint8Array(w * h * 4);
    // grey background, a yellow 6×4 block right of centre and above it (image rows: top-left origin)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = ((h - 1 - y) * w + x) * 4; // WebGL rows: bottom first
        const yellow = x >= 28 && x < 34 && y >= 4 && y < 8;
        px.set(yellow ? [242, 207, 29, 255] : [90, 92, 96, 255], i);
      }
    const blobs = findBlobs(px, w, h, 'pollen');
    expect(blobs).toHaveLength(1);
    const b = blobs[0];
    expect([b.x0, b.y0, b.x1, b.y1]).toEqual([28, 4, 34, 8]);
    expect(b.tx).toBeGreaterThan(10); // right
    expect(b.ty).toBeGreaterThan(5); // up
    expect(b.ta).toBeCloseTo((100 * 24) / (w * h), 6);
    expect(findBlobs(px, w, h, 'nectarBlue')).toHaveLength(0);
  });

  it('is in the catalogue with its real size, mass and mounting holes', () => {
    if (!existsSync('public/parts/LL-3A.json')) return;
    const cat = JSON.parse(readFileSync('public/catalog.json', 'utf8')) as { parts: { sku: string; dimensions: number[]; massGrams: number; category: string }[] };
    const p = cat.parts.find((x) => x.sku === 'LL-3A')!;
    expect(p.category).toBe('Electronics');
    expect(p.massGrams).toBeCloseTo(90.7, 1); // 0.20 lb
    const [a, b, c] = p.dimensions;
    expect(a).toBeGreaterThan(71.5); // 72.11 × 16.80 × 48.11 mm
    expect(a).toBeLessThan(73);
    expect(b).toBeCloseTo(16.8, 0);
    expect(c).toBeGreaterThan(47.5);
    expect(c).toBeLessThan(49);
    const snaps = (JSON.parse(readFileSync('public/parts/LL-3A.json', 'utf8')) as { snapPoints: { type: string; position: number[]; normal: number[] }[] }).snapPoints;
    // 6 M4 tapped on the back (8 mm grid), 4 #10 thru (both faces)
    const back = snaps.filter((s) => s.normal[1] < -0.99 && Math.abs(s.position[1]) < 0.01);
    expect(back.length).toBe(10);
    for (const s of back) expect((Math.abs(s.position[0]) % 8) + (Math.abs(s.position[2]) % 4)).toBeCloseTo(0, 3);
  });
});
