// Placement helpers shared by the viewport ghost and the tests.
import { Vector3 } from 'three';
import type { CatalogPart, PlacedInstance, SnapPoint } from '../types/cad';
import { mateTransform, type WorldSnap } from './snap';

/**
 * Which of the 4 quarter-turns about the mating axis fits best: every ghost hole face that lands on an
 * opposed hole face of the target part scores +1 (faces pressed together), every one that lands on a face
 * pointing the same way scores -2 (the ghost's material would sit inside the target's).
 */
export function bestAlignment(anchor: SnapPoint, target: WorldSnap, part: CatalogPart, targetSnaps: WorldSnap[]) {
  return alignScores(anchor, target, part, targetSnaps).best;
}

/** Hole-face alignment score of each of the 4 quarter-turns of `anchor` mated on `target` (see bestAlignment). */
export function alignScores(anchor: SnapPoint, target: WorldSnap, part: CatalogPart, targetSnaps: WorldSnap[]) {
  const hk = (v: Vector3) => `${Math.round(v.x * 4)},${Math.round(v.y * 4)},${Math.round(v.z * 4)}`;
  const hash = new Map<string, Vector3[]>();
  for (const s of targetSnaps) {
    const k = hk(s.pos);
    const l = hash.get(k);
    if (l) l.push(s.normal);
    else hash.set(k, [s.normal]);
  }
  let best = 0;
  let bestN = -Infinity;
  const v = new Vector3();
  const n = new Vector3();
  for (let k = 0; k < 4; k++) {
    const m = mateTransform(anchor, target, (k * Math.PI) / 2);
    let score = 0;
    for (const s of part.snapPoints) {
      if (s.male) continue;
      v.set(...s.position).applyQuaternion(m.quaternion).add(m.position);
      const hit = hash.get(hk(v));
      if (!hit) continue;
      n.set(...s.normal).applyQuaternion(m.quaternion);
      for (const tn of hit) score += tn.dot(n) < -0.99 ? 1 : tn.dot(n) > 0.99 ? -2 : 0;
    }
    if (score > bestN) {
      bestN = score;
      best = k;
    }
  }
  return { best, score: bestN };
}

/** Parts with at most this many usable mating holes get every hole tried as the ghost's anchor (custom parts, brackets). */
export const RANK_ANCHORS_MAX = 64;

/**
 * Ghost anchors for a hovered target hole, best fit first: each compatible ghost hole at its best quarter-turn,
 * ranked by how many hole faces then press together (ties keep `anchors`' order). The ghost shows the first; Tab
 * steps down the list — so a part whose right hole is its 12th doesn't need 11 Tabs and a few R presses.
 * Parts with more anchors than RANK_ANCHORS_MAX keep `anchors`' order (too many to score while hovering).
 */
export function rankAnchors(anchors: SnapPoint[], target: WorldSnap, part: CatalogPart, targetSnaps: WorldSnap[]) {
  if (anchors.length > RANK_ANCHORS_MAX) return anchors.map((anchor, i) => ({ anchor, k: i === 0 ? bestAlignment(anchor, target, part, targetSnaps) : -1, score: 0 }));
  // ties (a part flipped over can press the same holes) go to the turn closest to how the part was drawn — an
  // uploaded part is usually modelled the way it mounts
  const drawn = (anchor: SnapPoint, k: number) => {
    const q = mateTransform(anchor, target, (k * Math.PI) / 2).quaternion;
    return 0.5 * (1 - (2 * Math.acos(Math.min(1, Math.abs(q.w)))) / Math.PI);
  };
  return anchors
    .map((anchor, i) => {
      const a = alignScores(anchor, target, part, targetSnaps);
      return { anchor, i, best: a.best, score: a.score + drawn(anchor, a.best) };
    })
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map(({ anchor, best, score }) => ({ anchor, k: best, score }));
}

/** Hole faces already pressed against another part's hole face (opposed) — nothing else can mount there. */
export function occupiedFaces(instances: PlacedInstance[], catalog: Record<string, CatalogPart>, snapsOf: (i: PlacedInstance, p: CatalogPart) => WorldSnap[]) {
  const hk = (v: Vector3) => `${Math.round(v.x * 4)},${Math.round(v.y * 4)},${Math.round(v.z * 4)}`;
  const by = new Map<string, WorldSnap[]>();
  for (const i of instances) {
    const part = catalog[i.sku];
    if (i.hidden || !part) continue;
    for (const s of snapsOf(i, part)) {
      if (s.snap.male) continue;
      const k = hk(s.pos);
      const l = by.get(k);
      if (l) l.push(s);
      else by.set(k, [s]);
    }
  }
  const out = new Set<WorldSnap>();
  for (const l of by.values())
    for (const a of l) for (const b of l) if (a.instanceId !== b.instanceId && a.normal.dot(b.normal) < -0.99) out.add(a);
  return out;
}

