// Limelight 3A smart camera in Live Test: what it sees (its own field of view, from its lens) and a color-blob
// pipeline run on those pixels, reporting tx / ty / ta like Limelight OS.
//
// Specs: docs.limelightvision.io, "Limelight 3A Quick-Start" + "Hardware Comparison":
//   OV5647 color rolling shutter, 640x480 @ 90 FPS, Field of View H:54.5° V:42°,
//   footprint 72.11 × 48.11 mm, 16.80 mm thick, 0.20 lb, 4x #10 THRU, 4x M3, 6x M4 threaded mounting holes.
import { Matrix4, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import type { PlacedInstance } from '../types/cad';
import { instanceMatrix } from '../lib/snap';

export const LIMELIGHT_SKUS = new Set(['LL-3A']);
export const isLimelight = (sku: string) => LIMELIGHT_SKUS.has(sku);

export const LIMELIGHT_3A = {
  hFovDeg: 54.5,
  vFovDeg: 42,
  res: [640, 480] as const,
  fps: 90,
  /** the lens centre in the part frame (mm): on the front face (y = 16.8), 5 mm off the hole-pattern centre */
  lens: [0, 16.8, -5] as const,
};
/** image aspect from the FOV (tan ratio), ≈ 4:3 like its 640×480 sensor */
export const LL_ASPECT = Math.tan(((LIMELIGHT_3A.hFovDeg / 2) * Math.PI) / 180) / Math.tan(((LIMELIGHT_3A.vFovDeg / 2) * Math.PI) / 180);

// part frame: the lens looks along +Y; upright, the LIMELIGHT logo on the front reads under the lens, so image up is
// part −Z and image right is part −X. A three.js camera looks down its −Z with +Y up:
// camera X = part −X, camera Y = part −Z, camera Z = part −Y
const CAM_IN_PART = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(new Vector3(-1, 0, 0), new Vector3(0, 0, -1), new Vector3(0, -1, 0)));

export function limelightCamera() {
  // near 5 mm: it sits right against whatever it's bolted to
  return new PerspectiveCamera(LIMELIGHT_3A.vFovDeg, LL_ASPECT, 0.005, 30);
}

/**
 * Put `cam` at the Limelight's lens. `bodyWorld`: the pose of the rig body it rides on (metres, as Sim.bodyWorld);
 * `inst`: the camera's placement in CAD (mm, in that body's frame); `mm`: metres per mm.
 */
export function poseLimelight(cam: PerspectiveCamera, bodyWorld: Matrix4, inst: Pick<PlacedInstance, 'position' | 'quaternion'>, mm: number) {
  const im = instanceMatrix(inst);
  const lens = new Vector3(...LIMELIGHT_3A.lens).applyMatrix4(im).multiplyScalar(mm).applyMatrix4(bodyWorld);
  const bq = new Quaternion();
  bodyWorld.decompose(new Vector3(), bq, new Vector3());
  const iq = new Quaternion(...inst.quaternion);
  cam.position.copy(lens);
  cam.quaternion.copy(bq).multiply(iq).multiply(CAM_IN_PART);
  cam.updateMatrixWorld(true);
  return cam;
}

export type Pipeline = 'pollen' | 'nectarRed' | 'nectarBlue';
export const PIPELINES: { k: Pipeline; label: string; hue: [number, number]; sat: number; val: number }[] = [
  { k: 'pollen', label: 'Yellow (POLLEN)', hue: [38, 68], sat: 0.45, val: 0.35 },
  { k: 'nectarRed', label: 'Red NECTAR', hue: [-14, 12], sat: 0.5, val: 0.25 },
  { k: 'nectarBlue', label: 'Blue NECTAR', hue: [205, 235], sat: 0.5, val: 0.25 },
];

export interface Blob {
  /** bounding box, pixels (top-left origin) */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** centroid, pixels */
  cx: number;
  cy: number;
  area: number;
  /** Limelight's numbers: degrees off the crosshair (right / up = +) and % of the image */
  tx: number;
  ty: number;
  ta: number;
}

function hsv(r: number, g: number, b: number) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 1e-6) {
    if (mx === r) h = 60 * (((g - b) / d) % 6);
    else if (mx === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  if (h < 0) h += 360;
  return [h, mx > 0 ? d / mx : 0, mx] as const;
}

/**
 * Color pipeline: HSV threshold, then 4-connected blobs (largest first). `px`: RGBA rows, BOTTOM row first (as WebGL
 * reads them back); w × h pixels. Blobs smaller than `minArea` px are dropped.
 */
export function findBlobs(px: Uint8Array, w: number, h: number, pipe: Pipeline, minArea = 4): Blob[] {
  const p = PIPELINES.find((q) => q.k === pipe)!;
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = ((h - 1 - y) * w + x) * 4; // flip to top-left origin
      const [hh, s, v] = hsv(px[i] / 255, px[i + 1] / 255, px[i + 2] / 255);
      const hue = p.hue[0] < 0 && hh > 180 ? hh - 360 : hh;
      if (s >= p.sat && v >= p.val && hue >= p.hue[0] && hue <= p.hue[1]) mask[y * w + x] = 1;
    }
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  const blobs: Blob[] = [];
  const tanH = Math.tan(((LIMELIGHT_3A.hFovDeg / 2) * Math.PI) / 180), tanV = Math.tan(((LIMELIGHT_3A.vFovDeg / 2) * Math.PI) / 180);
  for (let s = 0; s < w * h; s++) {
    if (!mask[s] || seen[s]) continue;
    let x0 = w, y0 = h, x1 = 0, y1 = 0, sx = 0, sy = 0, n = 0;
    stack.push(s);
    seen[s] = 1;
    while (stack.length) {
      const k = stack.pop()!;
      const x = k % w, y = (k - x) / w;
      n++;
      sx += x;
      sy += y;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (const j of [x > 0 ? k - 1 : -1, x < w - 1 ? k + 1 : -1, y > 0 ? k - w : -1, y < h - 1 ? k + w : -1])
        if (j >= 0 && mask[j] && !seen[j]) {
          seen[j] = 1;
          stack.push(j);
        }
    }
    if (n < minArea) continue;
    const cx = sx / n + 0.5, cy = sy / n + 0.5;
    // pinhole: normalised image coords -> angles off the optical axis
    const nx = (cx / w) * 2 - 1, ny = 1 - (cy / h) * 2;
    blobs.push({
      x0, y0, x1: x1 + 1, y1: y1 + 1, cx, cy, area: n,
      tx: (Math.atan(nx * tanH) * 180) / Math.PI,
      ty: (Math.atan(ny * tanV) * 180) / Math.PI,
      ta: (100 * n) / (w * h),
    });
  }
  return blobs.sort((a, b) => b.area - a.area);
}

/** the Limelight 3A instances of a robot, by rig body */
export function limelightsOf(bodies: { id: number; parts: { inst: PlacedInstance }[] }[]) {
  const out: { body: number; inst: PlacedInstance }[] = [];
  for (const b of bodies) for (const p of b.parts) if (isLimelight(p.inst.sku)) out.push({ body: b.id, inst: p.inst });
  return out;
}
