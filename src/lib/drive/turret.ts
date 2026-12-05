// goBILDA Gear-Driven Turret (3208 series): one STEP with the fixed base, the rotating ring gear (+ its top plate)
// and the pinion all in it. Live Test splits it into three pieces so whatever is bolted to the ring turns with it,
// and a motor on the pinion drives the ring through the 2.75:1 gear.
import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import type { CatalogPart, SnapPoint } from '../../types/cad';

export type TurretPiece = 'base' | 'ring' | 'pinion';
export interface TurretGeom {
  /** Ring centre / pinion centre in the part frame (axes along +Y). */
  ring: Vector3;
  pinion: Vector3;
  ringR: number;
  pinionR: number;
  /** ω_ring = −ratio⁻¹ · ω_pinion */
  ratio: number;
}

export const isTurret = (p: CatalogPart) => /^3208-/.test(p.sku) && /gear-driven turret/i.test(p.name) && !!p.bounds;

export function turretGeom(p: CatalogPart): TurretGeom {
  const b = p.bounds!;
  const ratio = Number(/([\d.]+):1/.exec(p.name)?.[1]) || 2.75;
  // the round ring fills the part's depth (Z) at its +X / −X end, the pinion sits at the part origin on the other side
  const d = (b[1][2] - b[0][2]) / 2;
  const pinion = new Vector3(0, 0, 0);
  const ringAtMin = Math.abs(b[0][0]) > Math.abs(b[1][0]);
  const ring = new Vector3(ringAtMin ? b[0][0] + d : b[1][0] - d, 0, 0);
  const dist = ring.distanceTo(pinion);
  const pinionR = dist / (1 + ratio);
  return { ring, pinion, ringR: dist - pinionR, pinionR, ratio };
}

/** Which piece a point of the part (part frame, mm) belongs to. */
export function turretPieceAt(g: TurretGeom, x: number, y: number, z: number): TurretPiece {
  if (y > 1) {
    if (Math.hypot(x - g.pinion.x, z - g.pinion.z) < g.pinionR + 4) return 'pinion';
    if (Math.hypot(x - g.ring.x, z - g.ring.z) < g.ringR + 6) return 'ring';
  }
  return 'base';
}

const MASS: Record<TurretPiece, number> = { base: 0.55, ring: 0.35, pinion: 0.1 };

/** The three pieces as catalogue parts (same instance transform as the turret). */
export function splitTurret(p: CatalogPart): { piece: TurretPiece; part: CatalogPart }[] {
  const g = turretGeom(p);
  const b = p.bounds!;
  return (['base', 'ring', 'pinion'] as TurretPiece[]).map((piece) => {
    const snaps: SnapPoint[] = p.snapPoints.filter((s) => turretPieceAt(g, s.position[0], s.position[1] + 0.5 * s.normal[1], s.position[2]) === piece);
    let bounds: [[number, number, number], [number, number, number]] = [[b[0][0], b[0][1], b[0][2]], [b[1][0], 1, b[1][2]]];
    if (piece === 'ring') bounds = [[g.ring.x - g.ringR - 6, 1, -g.ringR - 6], [g.ring.x + g.ringR + 6, b[1][1], g.ringR + 6]];
    if (piece === 'pinion') {
      bounds = [[g.pinion.x - g.pinionR - 4, 1, -g.pinionR - 4], [g.pinion.x + g.pinionR + 4, b[1][1], g.pinionR + 4]];
      // the motor shaft / hub that turns the pinion locks in its centre
      for (const [y, n] of [[1, -1], [b[1][1], 1]] as const)
        snaps.push({ id: `turret-bore-${n}`, type: 'rex_8mm', position: [g.pinion.x, y, g.pinion.z], normal: [0, n, 0] });
    }
    const label = piece === 'base' ? 'base' : piece === 'ring' ? 'turntable' : 'pinion';
    return {
      piece,
      part: { ...p, sku: `${p.sku}#${piece}`, name: `Turret ${label} (${p.name})`, snapPoints: snaps, bounds, massGrams: p.massGrams * MASS[piece], splitOf: { sku: p.sku, piece } },
    };
  });
}

const posKey = (x: number, y: number, z: number) => `${Math.round(x * 100)},${Math.round(y * 100)},${Math.round(z * 100)}`;

/**
 * Which piece each corner of the full mesh belongs to. Whole solids go one way: the mesh is split into its connected
 * solids (each gear, plate, bearing of the STEP is its own, joined by shared vertex indices) and each solid goes to
 * the piece holding most of its area. Deciding triangle by triangle cut the big gear's teeth next to the pinion off
 * onto the pinion, so they turned with it.
 */
export interface PieceLabels {
  /** the mesh these were found on, and each of its vertices' piece */
  geo: BufferGeometry;
  vertex: string[];
  /** by position, for simplified copies of that mesh */
  at: Map<string, string>;
}
export function pieceLabels(geo: BufferGeometry, pieceAt: (x: number, y: number, z: number) => string): PieceLabels {
  const pos = geo.attributes.position;
  const idx = geo.index;
  const n = idx ? idx.count : pos.count;
  const tris = n / 3;
  const vi = (i: number) => (idx ? idx.getX(i) : i);
  // (no index: corners at the same spot are the same vertex)
  const vid = new Int32Array(pos.count);
  if (idx) for (let v = 0; v < pos.count; v++) vid[v] = v;
  else {
    const key = new Map<string, number>();
    for (let v = 0; v < pos.count; v++) {
      const k = posKey(pos.getX(v), pos.getY(v), pos.getZ(v));
      let id = key.get(k);
      if (id === undefined) key.set(k, (id = key.size));
      vid[v] = id;
    }
  }
  const parent = new Int32Array(pos.count).map((_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  for (let t = 0; t < tris; t++) {
    const a = find(vid[vi(3 * t)]);
    for (let c = 1; c < 3; c++) {
      const b = find(vid[vi(3 * t + c)]);
      if (a !== b) parent[b] = a;
    }
  }
  const votes = new Map<number, Map<string, number>>();
  const A = new Vector3(), B = new Vector3(), C = new Vector3();
  for (let t = 0; t < tris; t++) {
    A.fromBufferAttribute(pos, vi(3 * t));
    B.fromBufferAttribute(pos, vi(3 * t + 1));
    C.fromBufferAttribute(pos, vi(3 * t + 2));
    const label = pieceAt((A.x + B.x + C.x) / 3, (A.y + B.y + C.y) / 3, (A.z + B.z + C.z) / 3);
    const ar = B.clone().sub(A).cross(C.clone().sub(A)).length() / 2 + 1e-9;
    const r = find(vid[vi(3 * t)]);
    const v = votes.get(r) ?? votes.set(r, new Map()).get(r)!;
    v.set(label, (v.get(label) ?? 0) + ar);
  }
  const winner = new Map<number, string>();
  for (const [r, v] of votes) {
    let best = '', bv = -1;
    for (const [k, x] of v) if (x > bv) (bv = x), (best = k);
    winner.set(r, best);
  }
  const at = new Map<string, string>();
  const vertex = new Array<string>(pos.count);
  for (let v = 0; v < pos.count; v++) {
    const w = winner.get(find(vid[v])) ?? '';
    vertex[v] = w;
    if (w) at.set(posKey(pos.getX(v), pos.getY(v), pos.getZ(v)), w);
  }
  return { geo, vertex, at };
}

/**
 * Keep only one piece's triangles of a part mesh (part frame). `labels` (from the full mesh, see pieceLabels) also
 * splits its simplified drawing / shadow copies the same way: each triangle goes where most of its corners are.
 */
export function splitGeometry(geo: BufferGeometry, pieceAt: (x: number, y: number, z: number) => string, piece: string, labels = pieceLabels(geo, pieceAt)): BufferGeometry {
  const pos = geo.attributes.position;
  const nrm = geo.attributes.normal;
  const idx = geo.index;
  const n = idx ? idx.count : pos.count;
  const vi = (i: number) => (idx ? idx.getX(i) : i);
  const P: number[] = [], N: number[] = [];
  for (let t = 0; t < n / 3; t++) {
    let label: string | undefined;
    if (labels.geo === geo) label = labels.vertex[vi(3 * t)];
    else {
      const l = [0, 1, 2].map((c) => {
        const k = vi(3 * t + c);
        return labels.at.get(posKey(pos.getX(k), pos.getY(k), pos.getZ(k)));
      });
      label = l[0] === l[1] || l[0] === l[2] ? l[0] : l[1] === l[2] ? l[1] : undefined;
    }
    if (!label) {
      const a = vi(3 * t), b = vi(3 * t + 1), c = vi(3 * t + 2);
      label = pieceAt((pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3, (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3, (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3);
    }
    if (label !== piece) continue;
    for (let c = 0; c < 3; c++) {
      const k = vi(3 * t + c);
      P.push(pos.getX(k), pos.getY(k), pos.getZ(k));
      if (nrm) N.push(nrm.getX(k), nrm.getY(k), nrm.getZ(k));
    }
  }
  const out = new BufferGeometry();
  out.setAttribute('position', new BufferAttribute(new Float32Array(P), 3));
  if (nrm) out.setAttribute('normal', new BufferAttribute(new Float32Array(N), 3));
  else out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/** Which piece a point of the part's mesh belongs to (part frame). */
export const pieceOf = (p: CatalogPart) => {
  const g = turretGeom(p);
  return (x: number, y: number, z: number): string => turretPieceAt(g, x, y, z);
};
