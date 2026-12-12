// Version history + offline sync records.
//
// Version history: snapshots of a robot kept in this browser (IndexedDB), per cloud file (`cad:<code>`) or per local
// project (`p:<id>`). Taken automatically every few minutes of editing, before anything replaces the build (a restore,
// a teammate's version merged in after being offline), and on demand ("Save version"). Any version can be restored
// (as a normal edit, so it syncs and can be undone) or opened as a copy.
//
// Sync records: for each cloud file, the version this browser last synced with (the common ancestor of a three-way
// merge). It is what makes offline editing safe: edits made with no internet — even across reloads — are merged with
// whatever teammates saved meanwhile, part by part, instead of one side replacing the other.
import { createStore, del, get, set } from 'idb-keyval';
import { compressToUTF16, decompressFromUTF16 } from 'lz-string';
import type { PlacedInstance } from '../types/cad';

let db: ReturnType<typeof createStore> | null | undefined;
function store() {
  if (db === undefined)
    try {
      db = typeof indexedDB === 'undefined' ? null : createStore('ignite3d-history', 'kv');
    } catch {
      db = null;
    }
  return db;
}
/** in-memory copy (tests / IndexedDB blocked) */
const mem = new Map<string, unknown>();
async function kvGet<T>(k: string): Promise<T | undefined> {
  if (mem.has(k)) return mem.get(k) as T;
  const s = store();
  if (s)
    try {
      const v = await get<T>(k, s);
      if (v !== undefined) mem.set(k, v);
      return v;
    } catch {
      /* blocked */
    }
  try {
    const raw = localStorage.getItem(`ignite3d-hist:${k}`);
    if (raw) return JSON.parse(raw) as T;
  } catch {
    /* none */
  }
  return undefined;
}
async function kvSet(k: string, v: unknown) {
  mem.set(k, v);
  const s = store();
  let ok = false;
  if (s)
    try {
      await set(k, v, s);
      ok = true;
    } catch {
      /* blocked */
    }
  if (!ok)
    try {
      localStorage.setItem(`ignite3d-hist:${k}`, JSON.stringify(v));
    } catch {
      /* quota */
    }
}
async function kvDel(k: string) {
  mem.delete(k);
  const s = store();
  if (s) await del(k, s).catch(() => {});
  try {
    localStorage.removeItem(`ignite3d-hist:${k}`);
  } catch {
    /* ignore */
  }
}

const pack = (list: PlacedInstance[]) => compressToUTF16(JSON.stringify(list));
const unpack = (s: string): PlacedInstance[] | null => {
  try {
    const l = JSON.parse(decompressFromUTF16(s) || 'null');
    return Array.isArray(l) ? (l as PlacedInstance[]) : null;
  } catch {
    return null;
  }
};
/** cheap content fingerprint (identical consecutive versions are not stored twice) */
function fingerprint(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return `${s.length}:${(h >>> 0).toString(36)}`;
}

// ---------------------------------------------------------------- sync records (cloud files)

export interface SyncRecord {
  /** the cloud file's encoded data as last synced (same encoding as the cloud document) */
  data: string;
  rev: number;
  name: string;
  at: number;
  /** this browser has edits that haven't reached the cloud yet */
  dirty?: boolean;
  createdAt?: number;
}
export const getSyncRecord = (code: string) => kvGet<SyncRecord>(`sync:${code}`);
export const setSyncRecord = (code: string, r: SyncRecord) => kvSet(`sync:${code}`, r);
export const dropSyncRecord = (code: string) => kvDel(`sync:${code}`);

// ---------------------------------------------------------------- versions

export type VersionKind = 'auto' | 'manual' | 'before-restore' | 'offline-edits' | 'teammates' | 'merged' | 'opened';
export interface VersionMeta {
  id: string;
  at: number;
  kind: VersionKind;
  label: string;
  parts: number;
  fp: string;
}
interface VersionDoc extends VersionMeta {
  data: string;
}
const MAX_VERSIONS = 60;
const MAX_AUTO = 40;
const listKey = (key: string) => `versions:${key}`;
const docKey = (key: string, id: string) => `version:${key}:${id}`;

export async function listVersions(key: string): Promise<VersionMeta[]> {
  return (await kvGet<VersionMeta[]>(listKey(key))) ?? [];
}

/** one change to a history's list at a time (two saves at once would each overwrite the other's list) */
const queues = new Map<string, Promise<unknown>>();
function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  queues.set(
    key,
    run.catch(() => {}),
  );
  return run;
}

/** Store a version (skipped when it's identical to the newest one). Returns its meta, or null when skipped. */
export function addVersion(key: string, instances: PlacedInstance[], kind: VersionKind, label: string): Promise<VersionMeta | null> {
  return serial(key, () => addVersionNow(key, instances, kind, label));
}
async function addVersionNow(key: string, instances: PlacedInstance[], kind: VersionKind, label: string): Promise<VersionMeta | null> {
  const data = pack(instances);
  const fp = fingerprint(data);
  const list = await listVersions(key);
  if (list[0]?.fp === fp && kind === 'auto') return null;
  const meta: VersionMeta = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at: Date.now(), kind, label, parts: instances.length, fp };
  await kvSet(docKey(key, meta.id), { ...meta, data } satisfies VersionDoc);
  let next = [meta, ...list];
  // keep the newest MAX_AUTO automatic versions and everything else, up to MAX_VERSIONS in all
  const drop: VersionMeta[] = [];
  let autos = 0;
  next = next.filter((v) => {
    if (v.kind === 'auto' && ++autos > MAX_AUTO) return drop.push(v), false;
    return true;
  });
  while (next.length > MAX_VERSIONS) drop.push(next.pop()!);
  for (const v of drop) await kvDel(docKey(key, v.id));
  await kvSet(listKey(key), next);
  return meta;
}

export async function getVersion(key: string, id: string): Promise<PlacedInstance[] | null> {
  const d = await kvGet<VersionDoc>(docKey(key, id));
  return d ? unpack(d.data) : null;
}

export function renameVersion(key: string, id: string, label: string) {
  return serial(key, () => renameVersionNow(key, id, label));
}
async function renameVersionNow(key: string, id: string, label: string) {
  const list = await listVersions(key);
  await kvSet(
    listKey(key),
    list.map((v) => (v.id === id ? { ...v, label: label.trim().slice(0, 80) || v.label, kind: v.kind === 'auto' ? ('manual' as const) : v.kind } : v)),
  );
}

export function deleteVersion(key: string, id: string) {
  return serial(key, () => deleteVersionNow(key, id));
}
async function deleteVersionNow(key: string, id: string) {
  await kvDel(docKey(key, id));
  await kvSet(
    listKey(key),
    (await listVersions(key)).filter((v) => v.id !== id),
  );
}

/** (tests) forget the in-memory copies */
export function _resetHistoryMemory() {
  mem.clear();
}
