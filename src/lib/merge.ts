// Three-way merge of two people's edits to the same build, part by part (live multiplayer CAD).
// `base` is the version both started from; a part only one side changed takes that side's version; added parts from
// both sides are kept; a part one side deleted and the other left alone is deleted. When both changed the same part,
// `mine` wins (the person merging just made that edit and sees it stick).
import type { PlacedInstance } from '../types/cad';

const canon = (v: unknown): string =>
  v === null || typeof v !== 'object' ? JSON.stringify(v) ?? 'undefined' : Array.isArray(v) ? `[${v.map(canon).join(',')}]` : `{${Object.keys(v as object).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(',')}}`;
export const sameInstance = (a: PlacedInstance | undefined, b: PlacedInstance | undefined) => (a === b ? true : !a || !b ? false : canon(a) === canon(b));

export function merge3(base: PlacedInstance[], mine: PlacedInstance[], theirs: PlacedInstance[]): PlacedInstance[] {
  return merge3Report(base, mine, theirs).list;
}

/** merge3, plus the parts both sides changed differently (`mine` was kept for those). */
export function merge3Report(base: PlacedInstance[], mine: PlacedInstance[], theirs: PlacedInstance[]): { list: PlacedInstance[]; conflicts: string[] } {
  const conflicts: string[] = [];
  const B = new Map(base.map((i) => [i.instanceId, i]));
  const M = new Map(mine.map((i) => [i.instanceId, i]));
  const T = new Map(theirs.map((i) => [i.instanceId, i]));
  const pick = (id: string): PlacedInstance | undefined => {
    const b = B.get(id), m = M.get(id), t = T.get(id);
    const mChanged = !sameInstance(b, m), tChanged = !sameInstance(b, t);
    if (!mChanged) return t;
    if (!tChanged) return m;
    if (!sameInstance(m, t)) conflicts.push(id);
    return m ?? t; // both changed: mine (a part I deleted that they moved stays deleted only if they didn't touch it)
  };
  const out: PlacedInstance[] = [];
  const seen = new Set<string>();
  // their order first (what's on everyone else's screen), then parts only I have
  for (const list of [theirs, mine]) {
    for (const i of list) {
      if (seen.has(i.instanceId)) continue;
      seen.add(i.instanceId);
      const v = pick(i.instanceId);
      if (v) out.push(v);
    }
  }
  return { list: out, conflicts };
}

/** Did a merge change anything compared to `list`? */
export function sameBuild(a: PlacedInstance[], b: PlacedInstance[]) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) if (!sameInstance(a[k], b[k])) return false;
  return true;
}
