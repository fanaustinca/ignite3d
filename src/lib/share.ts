// Zero-backend share links: the build is compressed into the URL hash (#build=...).
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from 'lz-string';
import type { BuildFile, PlacedInstance, Quat, Vec3 } from '../types/cad';
import { APP_VERSION } from '../version';

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

type Row = [string, number, number, number, number, number, number, number, number, number];

export function encodeBuild(instances: PlacedInstance[]): string {
  const skus = [...new Set(instances.map((i) => i.sku))];
  const groups = [...new Set(instances.map((i) => i.groupId).filter(Boolean))] as string[];
  // groups kept inside merged groups ride along too (ids after the top-level ones)
  const innerIds = [...new Set(instances.flatMap((i) => (i.innerGroups ?? []).map((g) => g.id)))].filter((g) => !groups.includes(g));
  const rows = instances.map((i) => [
    skus.indexOf(i.sku),
    ...i.position.map(r3),
    ...i.quaternion.map(r6),
    (i.hidden ? 1 : 0) | (i.ghosted ? 2 : 0),
    i.groupId ? groups.indexOf(i.groupId) : -1,
  ]);
  // group names ride along (older links have none)
  const names = groups.map((g) => instances.find((i) => i.groupId === g)?.groupName ?? '');
  const innerNames = innerIds.map((g) => instances.flatMap((i) => i.innerGroups ?? []).find((x) => x.id === g)?.name ?? '');
  const gi: Record<number, number[]> = {};
  instances.forEach((i, k) => {
    if (i.innerGroups?.length) gi[k] = i.innerGroups.map((g) => groups.length + innerIds.indexOf(g.id));
  });
  // Shaft tool bindings: row -> [shaft row, x, y, z, qx, qy, qz, qw] (older links have none)
  const idx = new Map(instances.map((i, k) => [i.instanceId, k]));
  const b: Record<number, number[]> = {};
  instances.forEach((i, k) => {
    const s = i.bound && idx.get(i.bound.shaft);
    if (i.bound && s !== undefined) b[k] = [s, ...i.bound.p.map(r3), ...i.bound.q.map(r6)];
  });
  // zip ties: row -> [row of hole A's part, snap A, row of hole B's part, snap B]
  const t: Record<number, (number | string)[]> = {};
  instances.forEach((i, k) => {
    const a = i.tie && idx.get(i.tie.a[0]), c = i.tie && idx.get(i.tie.b[0]);
    if (i.tie && a !== undefined && c !== undefined) t[k] = [a, i.tie.a[1], c, i.tie.b[1]];
  });
  return compressToEncodedURIComponent(JSON.stringify({ v: 1, s: skus, r: rows, ...(names.some(Boolean) || innerIds.length ? { g: [...names, ...innerNames] } : {}), ...(Object.keys(b).length ? { b } : {}), ...(Object.keys(gi).length ? { gi } : {}), ...(Object.keys(t).length ? { t } : {}) }));
}

export function decodeBuild(code: string): PlacedInstance[] | null {
  try {
    const json = decompressFromEncodedURIComponent(code);
    if (!json) return null;
    const d = JSON.parse(json) as { v: number; s: string[]; r: number[][]; g?: string[]; b?: Record<string, number[]>; gi?: Record<string, number[]>; t?: Record<string, (number | string)[]> };
    if (d.v !== 1 || !Array.isArray(d.r)) return null;
    const gids = new Map<number, string>();
    // a cut-off or hand-edited link can carry rows with no part or no numbers: those are left out (null until the end,
    // so the row numbers the bindings / ties / inner groups use stay right)
    const ok = (row: unknown): row is number[] =>
      Array.isArray(row) && typeof d.s?.[row[0]] === 'string' && row.slice(1, 8).length === 7 && row.slice(1, 8).every(Number.isFinite);
    const out: (PlacedInstance | null)[] = d.r.map((row, k) => {
      if (!ok(row)) return null;
      const [si, x, y, z, qx, qy, qz, qw, flags, g] = row;
      if (g >= 0 && !gids.has(g)) gids.set(g, `g${g}-${Math.random().toString(36).slice(2, 8)}`);
      return {
        instanceId: `s${k}-${Math.random().toString(36).slice(2, 10)}`,
        sku: d.s[si],
        position: [x, y, z] as Vec3,
        // (an all-zero rotation would squash the part to a point: read it as no rotation)
        quaternion: (Math.hypot(qx, qy, qz, qw) < 1e-6 ? [0, 0, 0, 1] : [qx, qy, qz, qw]) as Quat,
        hidden: !!(flags & 1),
        ghosted: !!(flags & 2),
        groupId: g >= 0 ? gids.get(g) : undefined,
        groupName: g >= 0 && d.g?.[g] ? d.g[g] : undefined,
      };
    });
    for (const [k, v] of Object.entries(d.gi ?? {})) {
      const it = out[Number(k)];
      if (!it) continue;
      it.innerGroups = v.map((g) => {
        if (!gids.has(g)) gids.set(g, `g${g}-${Math.random().toString(36).slice(2, 8)}`);
        return { id: gids.get(g)!, name: d.g?.[g] || 'Group' };
      });
    }
    for (const [k, v] of Object.entries(d.b ?? {})) {
      const it = out[Number(k)], sh = out[v[0]];
      if (it && sh) it.bound = { shaft: sh.instanceId, p: [v[1], v[2], v[3]], q: [v[4], v[5], v[6], v[7]] };
    }
    for (const [k, v] of Object.entries(d.t ?? {})) {
      const it = out[Number(k)], a = out[Number(v[0])], c = out[Number(v[2])];
      if (it && a && c) it.tie = { a: [a.instanceId, String(v[1])], b: [c.instanceId, String(v[3])] };
    }
    return out.filter((i): i is PlacedInstance => !!i);
  } catch {
    return null;
  }
}

export function shareUrl(instances: PlacedInstance[]) {
  const base = location.href.split('#')[0];
  return `${base}#build=${encodeBuild(instances)}`;
}

export function readHashBuild(): PlacedInstance[] | null {
  const m = location.hash.match(/build=([^&]+)/);
  return m ? decodeBuild(m[1]) : null;
}

export function toBuildFile(instances: PlacedInstance[]): BuildFile {
  const groups: Record<string, string> = {};
  instances.forEach((i) => i.groupId && (groups[i.instanceId] = i.groupId));
  return { app: 'ignite3d', version: APP_VERSION, instances, groups };
}

export function fromBuildFile(data: unknown): PlacedInstance[] | null {
  const d = data as Partial<BuildFile> & { instances?: PlacedInstance[] };
  if (!d || !Array.isArray(d.instances)) return null;
  return d.instances.filter((i) => !!i && typeof i.sku === 'string' && Array.isArray(i.position) && Array.isArray(i.quaternion));
}

export type _Row = Row;
