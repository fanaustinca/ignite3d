// Solid collision shapes for Live Test: a part's mesh turned into a few boxes.
//
// A triangle mesh is a hollow shell: a ball pushed half way into a plate has nothing pushing it back out, and
// testing a ball against thousands of triangles every step is slow. Instead the mesh is voxelised (surface
// voxels, then everything the outside can't reach is filled), small holes are closed (a 2.8 in ball never fits
// a 14 mm hole), and the voxels are merged into as few boxes as possible. Boxes are solid, cheap and stable.

export interface SolidBox {
  min: [number, number, number];
  max: [number, number, number];
}

const cache = new WeakMap<Float32Array, SolidBox[]>();

/**
 * Boxes (part frame, mm) filling a part. `tri` is a flat triangle list (x, y, z per vertex). `maxBoxes` caps the
 * count: the voxel size grows until it fits.
 */
export function solidBoxes(tri: Float32Array, maxBoxes = 20): SolidBox[] {
  const hit = cache.get(tri);
  if (hit) return hit;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < tri.length; i += 3)
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], tri[i + k]);
      hi[k] = Math.max(hi[k], tri[i + k]);
    }
  const size = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  let out: SolidBox[] = [];
  if (!(size > 0)) return out;
  // start fine (~1/28 of the part, 3–8 mm) and coarsen until the box count fits
  let h = Math.min(8, Math.max(3, size / 28));
  for (let tries = 0; tries < 5; tries++) {
    out = voxelBoxes(tri, lo, hi, h);
    if (out.length <= maxBoxes) break;
    h *= 1.45;
  }
  cache.set(tri, out);
  return out;
}

function voxelBoxes(tri: Float32Array, lo: number[], hi: number[], h: number): SolidBox[] {
  // grid with a 2-cell border (room to flood the outside and to close holes)
  const P = 2;
  const nx = Math.max(1, Math.ceil((hi[0] - lo[0]) / h)) + 2 * P;
  const ny = Math.max(1, Math.ceil((hi[1] - lo[1]) / h)) + 2 * P;
  const nz = Math.max(1, Math.ceil((hi[2] - lo[2]) / h)) + 2 * P;
  const n = nx * ny * nz;
  if (n > 3_000_000) return [{ min: [lo[0], lo[1], lo[2]], max: [hi[0], hi[1], hi[2]] }];
  const id = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  const ox = lo[0] - P * h, oy = lo[1] - P * h, oz = lo[2] - P * h;
  // 1. surface: sample every triangle finely enough that no voxel it crosses is skipped
  const surf = new Uint8Array(n);
  // how far the surface actually reaches inside each cell (a 2.5 mm wall in an 8 mm cell stays 2.5 mm thick)
  const tight = new Float32Array(n * 6);
  const mark = (x: number, y: number, z: number) => {
    const i = Math.floor((x - ox) / h), j = Math.floor((y - oy) / h), k = Math.floor((z - oz) / h);
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return;
    const c = id(i, j, k), o = c * 6;
    if (!surf[c]) {
      surf[c] = 1;
      tight[o] = tight[o + 3] = x;
      tight[o + 1] = tight[o + 4] = y;
      tight[o + 2] = tight[o + 5] = z;
      return;
    }
    if (x < tight[o]) tight[o] = x;
    if (y < tight[o + 1]) tight[o + 1] = y;
    if (z < tight[o + 2]) tight[o + 2] = z;
    if (x > tight[o + 3]) tight[o + 3] = x;
    if (y > tight[o + 4]) tight[o + 4] = y;
    if (z > tight[o + 5]) tight[o + 5] = z;
  };
  for (let t = 0; t + 8 < tri.length; t += 9) {
    const ax = tri[t], ay = tri[t + 1], az = tri[t + 2];
    const bx = tri[t + 3], by = tri[t + 4], bz = tri[t + 5];
    const cx = tri[t + 6], cy = tri[t + 7], cz = tri[t + 8];
    const e = Math.max(Math.hypot(bx - ax, by - ay, bz - az), Math.hypot(cx - bx, cy - by, cz - bz), Math.hypot(ax - cx, ay - cy, az - cz));
    const m = Math.min(400, Math.max(1, Math.ceil(e / (h * 0.5))));
    for (let i = 0; i <= m; i++)
      for (let j = 0; j <= m - i; j++) {
        const u = i / m, v = j / m, w = 1 - u - v;
        mark(ax * w + bx * u + cx * v, ay * w + by * u + cy * v, az * w + bz * u + cz * v);
      }
  }
  // 2. close small holes: dilate then erode by one cell (a pattern hole is never a pocket a ball fits in)
  const dil = new Uint8Array(n);
  for (let z = 1; z < nz - 1; z++)
    for (let y = 1; y < ny - 1; y++)
      for (let x = 1; x < nx - 1; x++) {
        if (!surf[id(x, y, z)]) continue;
        for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) dil[id(x + dx, y + dy, z + dz)] = 1;
      }
  // 3. fill: flood the outside through empty (dilated) cells; whatever it can't reach is solid
  const outside = new Uint8Array(n);
  const stack: number[] = [0];
  outside[0] = 1;
  while (stack.length) {
    const c = stack.pop()!;
    const x = c % nx, y = Math.floor(c / nx) % ny, z = Math.floor(c / (nx * ny));
    const nb = [x > 0 ? c - 1 : -1, x < nx - 1 ? c + 1 : -1, y > 0 ? c - nx : -1, y < ny - 1 ? c + nx : -1, z > 0 ? c - nx * ny : -1, z < nz - 1 ? c + nx * ny : -1];
    for (const o of nb) {
      if (o < 0 || outside[o] || dil[o]) continue;
      outside[o] = 1;
      stack.push(o);
    }
  }
  // erode back: a cell stays solid unless it touches the outside (undoes the dilation's growth, keeps holes closed)
  const solid = new Uint8Array(n);
  for (let z = 1; z < nz - 1; z++)
    for (let y = 1; y < ny - 1; y++)
      for (let x = 1; x < nx - 1; x++) {
        const c = id(x, y, z);
        if (outside[c]) continue;
        let edge = false;
        if (!surf[c])
          for (let dz = -1; dz <= 1 && !edge; dz++) for (let dy = -1; dy <= 1 && !edge; dy++) for (let dx = -1; dx <= 1 && !edge; dx++) if (outside[id(x + dx, y + dy, z + dz)]) edge = true;
        if (!edge) solid[c] = 1;
      }
  // 4. greedy merge into boxes (x runs, then rows in y, then layers in z)
  const used = new Uint8Array(n);
  const boxes: SolidBox[] = [];
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++) {
        const c = id(x, y, z);
        if (!solid[c] || used[c]) continue;
        let x1 = x;
        while (x1 + 1 < nx && solid[id(x1 + 1, y, z)] && !used[id(x1 + 1, y, z)]) x1++;
        const rowOk = (yy: number, zz: number) => {
          for (let xx = x; xx <= x1; xx++) if (!solid[id(xx, yy, zz)] || used[id(xx, yy, zz)]) return false;
          return true;
        };
        let y1 = y;
        while (y1 + 1 < ny && rowOk(y1 + 1, z)) y1++;
        let z1 = z;
        const layerOk = (zz: number) => {
          for (let yy = y; yy <= y1; yy++) if (!rowOk(yy, zz)) return false;
          return true;
        };
        while (z1 + 1 < nz && layerOk(z1 + 1)) z1++;
        // a box with surface in it hugs that surface (thin walls stay thin, closed holes sit inside its span);
        // a box of pure fill (inside a solid part) is its cells
        const t = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
        for (let zz = z; zz <= z1; zz++)
          for (let yy = y; yy <= y1; yy++)
            for (let xx = x; xx <= x1; xx++) {
              const cc = id(xx, yy, zz);
              used[cc] = 1;
              if (!surf[cc]) continue;
              for (let k = 0; k < 3; k++) {
                t[k] = Math.min(t[k], tight[cc * 6 + k]);
                t[k + 3] = Math.max(t[k + 3], tight[cc * 6 + 3 + k]);
              }
            }
        const full = [ox + x * h, oy + y * h, oz + z * h, ox + (x1 + 1) * h, oy + (y1 + 1) * h, oz + (z1 + 1) * h];
        const b = t[0] === Infinity ? full : t;
        // never past the mesh's own extent
        const min: [number, number, number] = [Math.max(lo[0], b[0]), Math.max(lo[1], b[1]), Math.max(lo[2], b[2])];
        const max: [number, number, number] = [Math.min(hi[0], b[3]), Math.min(hi[1], b[4]), Math.min(hi[2], b[5])];
        // a flat sheet sampled exactly in its plane has zero thickness: give it a little
        for (let k = 0; k < 3; k++)
          if (max[k] - min[k] < 0.6) {
            const m = (max[k] + min[k]) / 2;
            min[k] = m - 0.3;
            max[k] = m + 0.3;
          }
        boxes.push({ min, max });
      }
  return boxes;
}
