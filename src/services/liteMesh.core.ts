// Lighter drawing meshes: the shipped goBILDA meshes are tessellated very finely (a 48 mm wheel is 256k triangles), far
// past what can be seen. Welding the flat-shading seams and simplifying to within 0.05 mm of the real surface cuts the
// heaviest parts 10-20x with no visible change. Only drawing (and picking) uses these; collisions / checks / exports
// keep the exact mesh.
import { MeshoptSimplifier } from 'meshoptimizer';

export interface LiteIn {
  position: Float32Array;
  normal: Float32Array;
  index: Uint32Array | null;
}
export interface LiteOut {
  position: Float32Array;
  normal: Float32Array;
  index: Uint32Array;
}

/** How far (mm) a simplified surface may stray from the real one. */
export const LITE_ERROR_MM = 0.05;
/** Meshes smaller than this aren't worth it. */
export const LITE_MIN_TRIS = 3000;
/** A corner's real normal must be within ~25° of its new face to be kept. */
const SMOOTH_COS = Math.cos((25 * Math.PI) / 180);

export const liteReady = MeshoptSimplifier.ready;

export function simplifyLite({ position, normal, index }: LiteIn, error = LITE_ERROR_MM): LiteOut | null {
  const nv = position.length / 3;
  const idx = index ?? Uint32Array.from({ length: nv }, (_, i) => i);
  if (idx.length / 3 < LITE_MIN_TRIS) return null;
  // weld vertices that share a position (the seams between flat-shaded faces would otherwise stop the simplifier)
  const weld = new Uint32Array(nv);
  const firstOf: number[] = [];
  // open-addressing hash on the position rounded to 0.1 µm (string keys are several times slower)
  const q = 1e4;
  const size = 1 << Math.ceil(Math.log2(nv * 2 + 2));
  const table = new Int32Array(size).fill(-1);
  const key = new Int32Array(3);
  for (let i = 0; i < nv; i++) {
    key[0] = Math.round(position[3 * i] * q);
    key[1] = Math.round(position[3 * i + 1] * q);
    key[2] = Math.round(position[3 * i + 2] * q);
    let h = (Math.imul(key[0], 73856093) ^ Math.imul(key[1], 19349663) ^ Math.imul(key[2], 83492791)) & (size - 1);
    for (;;) {
      const w = table[h];
      if (w < 0) {
        table[h] = firstOf.length;
        weld[i] = firstOf.length;
        firstOf.push(i);
        break;
      }
      const o = firstOf[w];
      if (
        Math.round(position[3 * o] * q) === key[0] &&
        Math.round(position[3 * o + 1] * q) === key[1] &&
        Math.round(position[3 * o + 2] * q) === key[2]
      ) {
        weld[i] = w;
        break;
      }
      h = (h + 1) & (size - 1);
    }
  }
  const wpos = new Float32Array(firstOf.length * 3);
  firstOf.forEach((o, w) => wpos.set(position.subarray(3 * o, 3 * o + 3), 3 * w));
  const widx = new Uint32Array(idx.length);
  for (let i = 0; i < idx.length; i++) widx[i] = weld[idx[i]];
  const [simp] = MeshoptSimplifier.simplify(widx, wpos, 3, 0, error, ['ErrorAbsolute']);
  if (simp.length > idx.length * 0.75) return null;
  // the original vertices behind each welded one (they differ only in normal)
  const start = new Uint32Array(firstOf.length + 1);
  for (let i = 0; i < nv; i++) start[weld[i] + 1]++;
  for (let w = 0; w < firstOf.length; w++) start[w + 1] += start[w];
  const fill = start.slice(0, firstOf.length);
  const group = new Uint32Array(nv);
  for (let i = 0; i < nv; i++) group[fill[weld[i]]++] = i;
  // each corner keeps the real normal (from the original vertex there) that best fits its new face: sharp CAD edges
  // stay sharp, round surfaces stay smooth
  const outOf = new Map<number, number>();
  const opos: number[] = [];
  const onrm: number[] = [];
  const oidx = new Uint32Array(simp.length);
  for (let t = 0; t < simp.length; t += 3) {
    const a = simp[t], b = simp[t + 1], c = simp[t + 2];
    const ux = wpos[3 * b] - wpos[3 * a], uy = wpos[3 * b + 1] - wpos[3 * a + 1], uz = wpos[3 * b + 2] - wpos[3 * a + 2];
    const vx = wpos[3 * c] - wpos[3 * a], vy = wpos[3 * c + 1] - wpos[3 * a + 1], vz = wpos[3 * c + 2] - wpos[3 * a + 2];
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    const fl = Math.hypot(fx, fy, fz) || 1;
    for (let k = 0; k < 3; k++) {
      const w = simp[t + k];
      let best = group[start[w]], bd = -Infinity;
      for (let j = start[w]; j < start[w + 1]; j++) {
        const o = group[j];
        const d = normal[3 * o] * fx + normal[3 * o + 1] * fy + normal[3 * o + 2] * fz;
        if (d > bd) {
          bd = d;
          best = o;
        }
      }
      // no real normal there fits this face (a long triangle across a flat face ending on a curved rim): flat-shade it
      if (bd < SMOOTH_COS * fl) {
        oidx[t + k] = opos.length / 3;
        opos.push(wpos[3 * w], wpos[3 * w + 1], wpos[3 * w + 2]);
        onrm.push(fx / fl, fy / fl, fz / fl);
        continue;
      }
      let out = outOf.get(best);
      if (out === undefined) {
        out = opos.length / 3;
        outOf.set(best, out);
        opos.push(position[3 * best], position[3 * best + 1], position[3 * best + 2]);
        onrm.push(normal[3 * best], normal[3 * best + 1], normal[3 * best + 2]);
      }
      oidx[t + k] = out;
    }
  }
  return { position: new Float32Array(opos), normal: new Float32Array(onrm), index: oidx };
}
