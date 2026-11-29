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

/** Keep only one piece's triangles of a part mesh (part frame). */
export function splitGeometry(geo: BufferGeometry, keep: (x: number, y: number, z: number) => boolean): BufferGeometry {
  const pos = geo.attributes.position;
  const nrm = geo.attributes.normal;
  const idx = geo.index;
  const n = idx ? idx.count : pos.count;
  const P: number[] = [], N: number[] = [];
  for (let i = 0; i < n; i += 3) {
    const a = idx ? idx.getX(i) : i, b = idx ? idx.getX(i + 1) : i + 1, c = idx ? idx.getX(i + 2) : i + 2;
    const cx = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3, cy = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3, cz = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
    if (!keep(cx, cy, cz)) continue;
    for (const k of [a, b, c]) {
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

export const pieceFilter = (p: CatalogPart, piece: string) => {
  const g = turretGeom(p);
  return (x: number, y: number, z: number) => turretPieceAt(g, x, y, z) === piece;
};
