// Cloud save: CAD files stored in Firebase Firestore, one document per file, addressed by a 6-digit access code.
// Anyone with the code can open and edit; edits auto-save online and stream live to everyone who has it open.
// Codes are remembered in localStorage, so a code is typed once per browser; the last open file reopens on load.
import { create } from 'zustand';
import { compressToBase64, decompressFromBase64 } from 'lz-string';
import type { PlacedInstance } from '../types/cad';
import { useCadStore } from '../store/useCadStore';
import { fromBuildFile, toBuildFile } from '../lib/share';
import { CAD_COLLECTION, PARTS_COLLECTION, firebaseConfig } from '../config/firebase';
import { listCustomParts, customPartMesh, saveCustomPart } from './customParts';
import { fetchGlbVisual, forgetVisual } from './assetLoader';
import type { CatalogPart } from '../types/cad';
import { APP_VERSION } from '../version';
import { merge3, merge3Report, sameBuild } from '../lib/merge';
import { addVersion, dropSyncRecord, getSyncRecord, setSyncRecord } from './history';

export interface CloudDoc {
  data: string;
  name: string;
  parts: number;
  rev: number;
  by: string;
  updatedAt: number;
  createdAt: number;
  app: string;
  /** Custom parts the build uses: SKU -> content id in the `customParts` collection. */
  custom?: Record<string, string>;
}

/** A custom part stored online (immutable, addressed by a hash of its content). Mesh is split into base64 chunks. */
export interface CloudPartMeta {
  sku: string;
  part: string; // JSON of the CatalogPart (name, mass, snap points…)
  chunks: number;
  bytes: number;
  createdAt: number;
}

interface Backend {
  get(code: string): Promise<CloudDoc | null>;
  /** Create only if the code is still free; resolves false when it is taken. */
  create(code: string, doc: CloudDoc): Promise<boolean>;
  write(code: string, doc: CloudDoc): Promise<void>;
  watch(code: string, cb: (doc: CloudDoc | null) => void, onError: (e: unknown) => void): () => void;
  getPart(id: string): Promise<CloudPartMeta | null>;
  getChunk(id: string, i: number): Promise<string | null>;
  /** Write every chunk + the meta document in one atomic batch. */
  createPart(id: string, meta: CloudPartMeta, chunks: string[]): Promise<void>;
  /** Read-modify-write the file atomically (a save merges into whatever is there now). */
  transact(code: string, fn: (cur: CloudDoc | null) => CloudDoc | null): Promise<void>;
  /** Live presence: who has the file open, where their cursor is, what they have selected. */
  setPresence(code: string, sid: string, p: Presence | null): Promise<void>;
  watchPresence(code: string, cb: (list: (Presence & { sid: string })[]) => void, onError: (e: unknown) => void): () => void;
}

export interface Presence {
  name: string;
  color: string;
  /** 3D cursor (world mm) or null */
  cursor: number[] | null;
  /** selected instance ids (first 60) */
  sel: string[];
  at: number;
}

// ---------------------------------------------------------------- backends

const MOCK_KEY = 'ignite3d-cloud-mock';
/** Test / offline-dev backend: localStorage + the `storage` event, so two tabs sync like two computers. */
function mockBackend(): Backend {
  const k = (code: string) => `ignite3d-mockcad:${code}`;
  // (like a real server: unreachable while the browser is offline)
  const net = () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error('Failed to reach the server: the client is offline');
  };
  const read = (code: string): CloudDoc | null => {
    try {
      const s = localStorage.getItem(k(code));
      return s ? (JSON.parse(s) as CloudDoc) : null;
    } catch {
      return null;
    }
  };
  return {
    async get(code) {
      net();
      return read(code);
    },
    async create(code, doc) {
      net();
      if (read(code)) return false;
      localStorage.setItem(k(code), JSON.stringify(doc));
      return true;
    },
    async write(code, doc) {
      net();
      localStorage.setItem(k(code), JSON.stringify(doc));
    },
    watch(code, cb) {
      // offline: changes are missed, and the newest version arrives when the connection is back (as with Firestore)
      let missed = false;
      const on = (e: StorageEvent) => {
        if (e.key !== k(code)) return;
        if (navigator.onLine === false) missed = true;
        else cb(read(code));
      };
      const back = () => {
        if (missed) cb(read(code));
        missed = false;
      };
      window.addEventListener('storage', on);
      window.addEventListener('online', back);
      return () => {
        window.removeEventListener('storage', on);
        window.removeEventListener('online', back);
      };
    },
    async getPart(id) {
      const s = localStorage.getItem(`ignite3d-mockpart:${id}`);
      return s ? (JSON.parse(s) as CloudPartMeta) : null;
    },
    async getChunk(id, i) {
      return localStorage.getItem(`ignite3d-mockpart:${id}:${i}`);
    },
    async createPart(id, meta, chunks) {
      chunks.forEach((c, i) => localStorage.setItem(`ignite3d-mockpart:${id}:${i}`, c));
      localStorage.setItem(`ignite3d-mockpart:${id}`, JSON.stringify(meta));
    },
    async transact(code, fn) {
      net();
      // (a lock shared by every tab, so two "computers" saving at once read-merge-write one after the other, like a
      // Firestore transaction)
      const run = () => {
        const next = fn(read(code));
        if (next) localStorage.setItem(k(code), JSON.stringify(next));
      };
      if (navigator.locks) await navigator.locks.request(`ignite3d-mockcad:${code}`, async () => run());
      else run();
    },
    async setPresence(code, sid, p) {
      const key = `ignite3d-mockpres:${code}`;
      const all = JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, Presence>;
      if (p) all[sid] = p;
      else delete all[sid];
      localStorage.setItem(key, JSON.stringify(all));
    },
    watchPresence(code, cb) {
      const key = `ignite3d-mockpres:${code}`;
      const emit = () => cb(Object.entries(JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, Presence>).map(([sid, p]) => ({ ...p, sid })));
      const on = (e: StorageEvent) => e.key === key && emit();
      window.addEventListener('storage', on);
      emit();
      return () => window.removeEventListener('storage', on);
    },
  };
}

function firestoreBackend(): Backend {
  // the Firebase SDK is ~300 KB: only load it when a cloud file is actually used
  const sdk = (async () => {
    const [{ initializeApp, getApps }, fs] = await Promise.all([import('firebase/app'), import('firebase/firestore')]);
    const app = getApps()[0] ?? initializeApp(firebaseConfig);
    return { fs, db: fs.getFirestore(app) };
  })();
  const ref = async (code: string) => {
    const { fs, db } = await sdk;
    return { fs, db, r: fs.doc(db, CAD_COLLECTION, code) };
  };
  return {
    async get(code) {
      const { fs, r } = await ref(code);
      const s = await fs.getDoc(r);
      return s.exists() ? (s.data() as CloudDoc) : null;
    },
    async create(code, doc) {
      const { fs, db, r } = await ref(code);
      return fs.runTransaction(db, async (tx) => {
        if ((await tx.get(r)).exists()) return false;
        tx.set(r, doc);
        return true;
      });
    },
    async write(code, doc) {
      const { fs, r } = await ref(code);
      await fs.setDoc(r, doc);
    },
    watch(code, cb, onError) {
      let stop: (() => void) | null = null;
      let dead = false;
      ref(code).then(({ fs, r }) => {
        if (dead) return;
        stop = fs.onSnapshot(
          r,
          (s) => {
            if (s.metadata.hasPendingWrites) return; // our own write echoing back
            cb(s.exists() ? (s.data() as CloudDoc) : null);
          },
          onError,
        );
      }, onError);
      return () => {
        dead = true;
        stop?.();
      };
    },
    async getPart(id) {
      const { fs, db } = await sdk;
      const snap = await fs.getDoc(fs.doc(db, PARTS_COLLECTION, id));
      return snap.exists() ? (snap.data() as CloudPartMeta) : null;
    },
    async getChunk(id, i) {
      const { fs, db } = await sdk;
      const snap = await fs.getDoc(fs.doc(db, PARTS_COLLECTION, id, 'chunks', String(i)));
      return snap.exists() ? (snap.data() as { data: string }).data : null;
    },
    async createPart(id, meta, chunks) {
      const { fs, db } = await sdk;
      const b = fs.writeBatch(db);
      chunks.forEach((data, i) => b.set(fs.doc(db, PARTS_COLLECTION, id, 'chunks', String(i)), { data }));
      b.set(fs.doc(db, PARTS_COLLECTION, id), meta);
      await b.commit();
    },
    async transact(code, fn) {
      const { fs, db, r } = await ref(code);
      await fs.runTransaction(db, async (tx) => {
        const cur = await tx.get(r);
        const next = fn(cur.exists() ? (cur.data() as CloudDoc) : null);
        if (next) tx.set(r, next);
      });
    },
    async setPresence(code, sid, p) {
      const { fs, db } = await sdk;
      const d = fs.doc(db, CAD_COLLECTION, code, 'presence', sid);
      if (p) await fs.setDoc(d, p);
      else await fs.deleteDoc(d);
    },
    watchPresence(code, cb, onError) {
      let stop: (() => void) | null = null;
      let dead = false;
      sdk.then(({ fs, db }) => {
        if (dead) return;
        stop = fs.onSnapshot(
          fs.collection(db, CAD_COLLECTION, code, 'presence'),
          (q) => cb(q.docs.map((d) => ({ ...(d.data() as Presence), sid: d.id }))),
          onError,
        );
      }, onError);
      return () => {
        dead = true;
        stop?.();
      };
    },
  };
}

const mockOn = () => {
  try {
    return new URLSearchParams(location.search).has('cloudmock') || localStorage.getItem(MOCK_KEY) === '1';
  } catch {
    return false;
  }
};
export const cloudConfigured = () => mockOn() || !!(firebaseConfig.apiKey && firebaseConfig.projectId);
let backend: Backend | null = null;
const be = () => (backend ??= mockOn() ? mockBackend() : firestoreBackend());

// ---------------------------------------------------------------- encoding

export function encodeCad(instances: PlacedInstance[]) {
  return compressToBase64(JSON.stringify(toBuildFile(instances)));
}
export function decodeCad(data: string): PlacedInstance[] | null {
  try {
    return fromBuildFile(JSON.parse(decompressFromBase64(data) || 'null'));
  } catch {
    return null;
  }
}
export const isCode = (s: string) => /^\d{6}$/.test(s);
function newCode() {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return String(a[0] % 1_000_000).padStart(6, '0');
}
const MAX_BYTES = 950_000; // Firestore documents are capped at 1 MiB

// ---------------------------------------------------------------- state

export type CloudStatus = 'off' | 'connecting' | 'saving' | 'saved' | 'error' | 'offline';
export interface Remembered {
  code: string;
  name: string;
  at: number;
}
export interface CloudState {
  code: string | null;
  name: string;
  status: CloudStatus;
  error: string | null;
  savedAt: number | null;
  /** Someone else changed the file and it was pulled in. */
  remoteAt: number | null;
  remembered: Remembered[];
  /** The local build that was on screen before a cloud file replaced it. */
  stash: PlacedInstance[] | null;
  /** Edits made here that haven't reached the cloud yet (offline, or a save failed). */
  unsynced: boolean;
}

const LS_CODES = 'ignite3d-cloud-codes';
const LS_ACTIVE = 'ignite3d-cloud-active';
const LS_STASH = 'ignite3d-cloud-stash';
const lsGet = <T,>(k: string, d: T): T => {
  try {
    const s = localStorage.getItem(k);
    return s ? (JSON.parse(s) as T) : d;
  } catch {
    return d;
  }
};
const lsSet = (k: string, v: unknown) => {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* quota / blocked */
  }
};

export const useCloudStore = create<CloudState>()(() => ({
  code: null,
  name: '',
  status: 'off',
  error: null,
  savedAt: null,
  remoteAt: null,
  remembered: lsGet<Remembered[]>(LS_CODES, []),
  stash: lsGet<PlacedInstance[] | null>(LS_STASH, null),
  unsynced: false,
}));
const setC = (p: Partial<CloudState>) => useCloudStore.setState(p);

function remember(code: string, name: string) {
  const list = [{ code, name, at: Date.now() }, ...useCloudStore.getState().remembered.filter((r) => r.code !== code)].slice(0, 30);
  lsSet(LS_CODES, list);
  setC({ remembered: list });
}
export function forgetCode(code: string) {
  const list = useCloudStore.getState().remembered.filter((r) => r.code !== code);
  lsSet(LS_CODES, list);
  setC({ remembered: list });
  if (useCloudStore.getState().code === code) leaveCloud();
  else void dropSyncRecord(code);
}

// ---------------------------------------------------------------- custom parts

const CHUNK = 700_000; // base64 chars per chunk document (Firestore documents are capped at 1 MiB)
const MAX_PART_BYTES = 6_000_000; // one batch commit is capped at 10 MiB
function toB64(buf: ArrayBuffer) {
  const u = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(b64: string) {
  const s = atob(b64);
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u.buffer;
}
async function contentId(partJson: string, glb: ArrayBuffer) {
  const enc = new TextEncoder().encode(partJson);
  const all = new Uint8Array(enc.length + glb.byteLength);
  all.set(enc);
  all.set(new Uint8Array(glb), enc.length);
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', all));
  return [...h.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
/** Custom parts uploaded (or confirmed online) this session: SKU -> {id, json} so unchanged parts are not re-hashed. */
const uploaded = new Map<string, { id: string; json: string; bytes?: number }>();
const tooBig = new Set<string>();

/** Make sure every custom part used by the build is online. Returns SKU -> content id. */
async function uploadUsedCustomParts(instances: PlacedInstance[]): Promise<Record<string, string>> {
  const cat = useCadStore.getState().catalog;
  const skus = [...new Set(instances.map((i) => i.sku))].filter((s) => cat[s]?.isCustom);
  if (!skus.length) return {};
  const local = new Map((await listCustomParts()).map((p) => [p.sku, p]));
  const out: Record<string, string> = {};
  for (const sku of skus) {
    const part = local.get(sku) ?? cat[sku];
    const json = JSON.stringify({ ...part, isCustom: true, category: 'Custom' });
    const prev = uploaded.get(sku);
    const glb = await customPartMesh(sku);
    // (same data AND same mesh: a part re-uploaded with a new mesh but the same holes must go up again)
    if (prev && prev.json === json && (!glb || prev.bytes === glb.byteLength)) {
      out[sku] = prev.id;
      continue;
    }
    if (!glb) continue; // mesh missing in this browser: nothing to share
    if (glb.byteLength > MAX_PART_BYTES) {
      if (!tooBig.has(sku)) {
        tooBig.add(sku);
        useCadStore.getState().toast(`Custom part ${part.name} is over 6 MB, so it can't be shared online — send its bundle instead.`, 'warn');
      }
      continue;
    }
    const id = await contentId(json, glb);
    if (!(await be().getPart(id))) {
      const b64 = toB64(glb);
      const chunks: string[] = [];
      for (let i = 0; i < b64.length; i += CHUNK) chunks.push(b64.slice(i, i + CHUNK));
      await be().createPart(id, { sku, part: json, chunks: chunks.length, bytes: glb.byteLength, createdAt: Date.now() }, chunks);
    }
    uploaded.set(sku, { id, json, bytes: glb.byteLength });
    out[sku] = id;
  }
  return out;
}

/** Fetch the custom parts a cloud file uses that this browser doesn't have (or has a different version of). */
const fetched = new Set<string>();
/** Downloaded parts, re-added if a later catalog load (boot, settings) replaces the catalog without them. */
const downloaded = new Map<string, CatalogPart>();
async function downloadCustomParts(custom: Record<string, string> | undefined) {
  if (!custom) return 0;
  const local = new Map((await listCustomParts()).map((p) => [p.sku, p]));
  let n = 0;
  for (const [sku, id] of Object.entries(custom)) {
    if (fetched.has(id) || uploaded.get(sku)?.id === id) continue;
    const have = local.get(sku);
    if (have) {
      const glb = await customPartMesh(sku);
      if (glb && (await contentId(JSON.stringify({ ...have, isCustom: true, category: 'Custom' }), glb)) === id) {
        fetched.add(id);
        continue;
      }
    }
    try {
      const meta = await be().getPart(id);
      if (!meta) continue;
      const parts: string[] = [];
      for (let i = 0; i < meta.chunks; i++) {
        const c = await be().getChunk(id, i);
        if (c == null) throw new Error('missing chunk');
        parts.push(c);
      }
      const part = JSON.parse(meta.part) as CatalogPart;
      const glb = fromB64(parts.join(''));
      await saveCustomPart(part, glb);
      fetched.add(id);
      uploaded.set(sku, { id, json: meta.part, bytes: glb.byteLength });
      const st = useCadStore.getState();
      const entry: CatalogPart = { ...part, isCustom: true, category: 'Custom' };
      downloaded.set(sku, entry);
      st.setCatalog([...Object.values(st.catalog).filter((p) => p.sku !== sku), entry]);
      forgetVisual(sku);
      const v = await fetchGlbVisual(useCadStore.getState().catalog[sku], st.assetConfig);
      if (v) useCadStore.getState().setAssetStatus(sku, 'custom');
      n++;
    } catch (e) {
      console.warn('custom part download failed', sku, e);
    }
  }
  if (n) {
    useCadStore.getState().bumpVisuals();
    useCadStore.getState().toast(`Loaded ${n} custom part${n > 1 ? 's' : ''} from the cloud file`, 'ok');
  }
  return n;
}

// ---------------------------------------------------------------- project hooks (set by services/projects)

export interface ProjectHooks {
  beforeOpen(code: string, name: string): Promise<void>;
  /** this browser's own copy of the project linked to `code` (null: none) */
  localCopy(code: string): Promise<PlacedInstance[] | null>;
  linked(code: string, name: string): void;
  renamed(code: string, name: string): void;
  left(code: string): void;
}
let hooks: ProjectHooks | null = null;
export function registerProjectHooks(h: ProjectHooks) {
  hooks = h;
}

// ---------------------------------------------------------------- sync engine

const session = Math.random().toString(36).slice(2, 12);
/** this tab's id in a shared file (presence, "who saved") */
export const cloudSession = session;
export const cloudBackend = () => be();
let unwatch: (() => void) | null = null;
let unsubLocal: (() => void) | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let pending = false;
/** a save is on its way up */
let inflight = false;
let applying = false;
let rev = 0;
let lastData = '';
/** the build as last synced (both sides' common ancestor for a merge) */
let base: PlacedInstance[] = [];
let createdAt = 0;
let binding = 0;
/** opened from this browser's own copy while offline: not connected to the cloud yet */
let offlineBound = false;
/** the sync record says this browser has edits the cloud doesn't (written once per change of state) */
let recDirty = false;

const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
const offlineError = (e: unknown) => isOffline() || /offline|unavailable|network|failed to fetch|failed to reach/i.test(errText(e));

/** Remember what was last synced (and whether there are edits on top of it) — survives reloads, so offline edits are
 * merged with teammates' changes later instead of one replacing the other. */
function persistSync(code: string, dirty: boolean) {
  recDirty = dirty;
  setC({ unsynced: dirty });
  if (!lastData) return;
  void setSyncRecord(code, { data: lastData, rev, name: useCloudStore.getState().name, at: Date.now(), dirty, createdAt });
}

function applyRemote(list: PlacedInstance[]) {
  const st = useCadStore.getState();
  const ids = new Set(list.map((i) => i.instanceId));
  applying = true;
  const t = useCadStore.temporal.getState();
  t.pause();
  try {
    st.setInstances(list);
    // keep what this user had selected when it still exists
    const sel = st.selection.filter((id) => ids.has(id));
    if (sel.length) useCadStore.getState().select(sel);
  } finally {
    t.resume();
    applying = false;
  }
}

/** A teammate's version was merged into edits made here: keep both sides in Version history when they clashed. */
function noteMerge(code: string, mine: PlacedInstance[], theirs: PlacedInstance[], conflicts: string[], offline: boolean) {
  const key = `cad:${code}`;
  if (offline || conflicts.length) void addVersion(key, mine, 'offline-edits', offline ? 'Your edits made offline (before merging)' : 'Your version (before merging)');
  if (conflicts.length) {
    void addVersion(key, theirs, 'teammates', 'Teammates’ version (changed the same parts)');
    useCadStore
      .getState()
      .toast(`${conflicts.length} part${conflicts.length > 1 ? 's were' : ' was'} changed both here and by a teammate — yours kept. Their version is in Version history.`, 'warn');
  }
}

async function push() {
  clearTimeout(timer);
  const code = useCloudStore.getState().code;
  if (!code || !pending) return;
  if (offlineBound || isOffline()) {
    // no internet: the edit is kept in this browser (project + sync record) and goes up when the connection is back
    setC({ status: 'offline', error: null });
    return;
  }
  pending = false;
  const instances = useCadStore.getState().instances;
  let data = encodeCad(instances);
  if (data === lastData) {
    if (recDirty) persistSync(code, false);
    return setC({ status: 'saved' });
  }
  if (data.length > MAX_BYTES) {
    setC({ status: 'error', error: 'This build is too big to save online (over 1 MB). It is still saved in this browser.' });
    return;
  }
  setC({ status: 'saving' });
  try {
    inflight = true;
    // (what this save starts from: a teammate's save can land while it's on its way)
    const startData = lastData, startBase = base;
    const custom = await uploadUsedCustomParts(instances);
    // merge into whatever is online now (a teammate may have saved since we last synced): part by part, atomically
    let merged = instances;
    let mergedCustom = custom;
    let conflicts: string[] = [];
    let theirsSeen: PlacedInstance[] | null = null;
    await be().transact(code, (cur) => {
      merged = instances;
      mergedCustom = custom;
      conflicts = [];
      theirsSeen = null;
      if (cur && cur.data !== startData) {
        const theirs = decodeCad(cur.data);
        if (theirs) {
          const r = merge3Report(startBase, instances, theirs);
          merged = r.list;
          conflicts = r.conflicts;
          theirsSeen = theirs;
        }
        mergedCustom = { ...(cur.custom ?? {}), ...custom };
      }
      data = encodeCad(merged);
      rev = Math.max(rev, cur?.rev ?? 0) + 1;
      return { data, name: useCloudStore.getState().name, parts: merged.length, rev, by: session, updatedAt: Date.now(), createdAt, app: APP_VERSION, ...(Object.keys(mergedCustom).length ? { custom: mergedCustom } : {}) };
    });
    inflight = false;
    if (useCloudStore.getState().code !== code) return;
    lastData = data;
    base = merged;
    if (theirsSeen) noteMerge(code, instances, theirsSeen, conflicts, wasOffline);
    wasOffline = false;
    if (merged !== instances) {
      // a teammate's changes came in with ours: show them (keeping any edit made while this save was in flight)
      const now = useCadStore.getState().instances;
      const view = now === instances ? merged : merge3(instances, now, merged);
      if (!sameBuild(view, now)) applyRemote(view);
      setC({ remoteAt: Date.now() });
    }
    persistSync(code, pending);
    setC({ status: pending ? 'saving' : 'saved', savedAt: Date.now(), error: null });
  } catch (e) {
    inflight = false;
    pending = true; // retry on the next edit, the retry button, or when the connection is back
    if (offlineError(e)) {
      wasOffline = true;
      setC({ status: 'offline', error: null });
    } else setC({ status: 'error', error: `Could not save online: ${errText(e)}` });
  }
}
/** edits were made while the connection was down (their merge is recorded in Version history) */
let wasOffline = false;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^FirebaseError:\s*/, '');

function onRemote(code: string, doc: CloudDoc | null) {
  if (useCloudStore.getState().code !== code || !doc) return;
  if (doc.name !== useCloudStore.getState().name) {
    setC({ name: doc.name });
    hooks?.renamed(code, doc.name);
  }
  rev = Math.max(rev, doc.rev);
  if (doc.by === session || doc.data === lastData) return;
  const list = decodeCad(doc.data);
  if (!list) return;
  if (pending || inflight) {
    // we have an unsaved (or still uploading) edit: merge their change in now (ours goes up with the next save)
    const mine = useCadStore.getState().instances;
    const r = merge3Report(base, mine, list);
    if (wasOffline || r.conflicts.length) noteMerge(code, mine, list, r.conflicts, wasOffline);
    lastData = doc.data;
    base = list;
    if (!sameBuild(r.list, mine)) applyRemote(r.list);
    pending = true;
    persistSync(code, true);
    setC({ remoteAt: Date.now() });
    void downloadCustomParts(doc.custom);
    if (!inflight) {
      clearTimeout(timer);
      timer = setTimeout(() => void push(), 300);
    }
    return;
  }
  lastData = doc.data;
  base = list;
  applyRemote(list);
  persistSync(code, false);
  setC({ remoteAt: Date.now(), status: 'saved', savedAt: doc.updatedAt });
  void downloadCustomParts(doc.custom);
}

/** Start tracking local edits of the file on screen. */
function trackEdits(code: string, my: number) {
  unsubLocal = useCadStore.subscribe((s, p) => {
    if (s.instances === p.instances || applying || binding !== my) return;
    pending = true;
    if (!recDirty) persistSync(code, true);
    if (offlineBound || isOffline()) {
      setC({ status: 'offline' });
      return;
    }
    if (useCloudStore.getState().status !== 'error') setC({ status: 'saving' });
    clearTimeout(timer);
    timer = setTimeout(() => void push(), 700);
  });
}

function bind(code: string, doc: CloudDoc, dirty = false) {
  unbind();
  const my = ++binding;
  offlineBound = false;
  rev = doc.rev;
  lastData = doc.data;
  base = decodeCad(doc.data) ?? [];
  createdAt = doc.createdAt || Date.now();
  setC({ code, name: doc.name, status: 'saved', error: null, savedAt: doc.updatedAt, remoteAt: null });
  lsSet(LS_ACTIVE, code);
  remember(code, doc.name);
  hooks?.linked(code, doc.name);
  persistSync(code, dirty);
  trackEdits(code, my);
  unwatch = be().watch(
    code,
    (d) => onRemote(code, d),
    (e) => (offlineError(e) ? setC({ status: 'offline' }) : setC({ status: 'error', error: `Live sync stopped: ${errText(e)}` })),
  );
  presenceHooks?.start(code);
}

/** No internet: work on this browser's copy; it is merged into the cloud file when the connection is back. */
function bindOffline(code: string, rec: { data: string; rev: number; name: string; createdAt?: number }, dirty: boolean) {
  unbind();
  const my = ++binding;
  offlineBound = true;
  rev = rec.rev;
  lastData = rec.data;
  base = decodeCad(rec.data) ?? [];
  createdAt = rec.createdAt || Date.now();
  pending = dirty;
  recDirty = dirty;
  setC({ code, name: rec.name, status: 'offline', error: null, remoteAt: null, unsynced: dirty });
  lsSet(LS_ACTIVE, code);
  remember(code, rec.name);
  hooks?.linked(code, rec.name);
  trackEdits(code, my);
}

/** presence (services/presence) starts / stops with the file (set there: avoids an import cycle) */
let presenceHooks: { start: (code: string) => void; stop: () => void } | null = null;
export function registerPresence(h: typeof presenceHooks) {
  presenceHooks = h;
}

function unbind() {
  presenceHooks?.stop();
  clearTimeout(timer);
  unwatch?.();
  unsubLocal?.();
  unwatch = unsubLocal = null;
  pending = false;
  offlineBound = false;
}

/** Keep the build that was on screen (not a cloud file) so it can be brought back after leaving. */
function stashLocal() {
  const st = useCadStore.getState();
  if (useCloudStore.getState().code || !st.instances.length) return;
  lsSet(LS_STASH, st.instances);
  setC({ stash: st.instances });
}

// ---------------------------------------------------------------- public API

/** Save the current build as a new online CAD file. Returns its access code. */
export async function createCloudFile(name: string): Promise<string | null> {
  if (!cloudConfigured()) return null;
  if (isOffline()) {
    setC({ error: 'You’re offline — a new online file can be made when the connection is back.' });
    return null;
  }
  const instances = useCadStore.getState().instances;
  const data = encodeCad(instances);
  if (data.length > MAX_BYTES) {
    setC({ status: 'error', error: 'This build is too big to save online (over 1 MB).' });
    return null;
  }
  setC({ status: 'connecting', error: null });
  const now = Date.now();
  try {
    const custom = await uploadUsedCustomParts(instances);
    const doc: CloudDoc = { data, name: name.trim().slice(0, 80) || 'Untitled robot', parts: instances.length, rev: 1, by: session, updatedAt: now, createdAt: now, app: APP_VERSION, ...(Object.keys(custom).length ? { custom } : {}) };
    for (let k = 0; k < 8; k++) {
      const code = newCode();
      if (await be().create(code, doc)) {
        bind(code, doc);
        return code;
      }
    }
    throw new Error('no free code found, try again');
  } catch (e) {
    setC({ status: useCloudStore.getState().code ? 'saved' : 'off', error: `Could not create the online file: ${errText(e)}` });
    return null;
  }
}

/** Open an online CAD file by its 6-digit code (replaces the build on screen). */
export async function openCloudFile(code: string, opts: { quiet?: boolean; fromProject?: boolean } = {}): Promise<boolean> {
  code = code.replace(/\D/g, '');
  if (!isCode(code)) {
    setC({ error: 'Codes are 6 digits.' });
    return false;
  }
  if (!cloudConfigured()) return false;
  if (useCloudStore.getState().code === code && unwatch) return true;
  const prev = useCloudStore.getState();
  const reconnect = prev.code === code && offlineBound;
  setC({ status: reconnect ? 'offline' : 'connecting', error: null });
  let doc: CloudDoc | null;
  try {
    if (isOffline()) throw new Error('the client is offline');
    doc = await be().get(code);
  } catch (e) {
    if (offlineError(e)) return openOffline(code, opts);
    setC({ status: prev.code ? 'error' : 'off', error: `Could not open ${code}: ${errText(e)}` });
    return false;
  }
  try {
    if (!doc) {
      setC({ status: prev.code ? 'saved' : 'off', error: `No CAD file has the code ${code}.` });
      if (opts.quiet && localStorage.getItem(LS_ACTIVE) === JSON.stringify(code)) lsSet(LS_ACTIVE, null);
      return false;
    }
    const remote = decodeCad(doc.data);
    if (!remote) throw new Error('the file is damaged');
    await downloadCustomParts(doc.custom);
    // edits this browser made that never reached the cloud (offline, or the tab closed before saving): merge them
    // with what teammates saved meanwhile, part by part, against the version both started from
    const rec = await getSyncRecord(code);
    const local = reconnect ? useCadStore.getState().instances : hooks ? await hooks.localCopy(code) : null;
    let list = remote;
    let dirty = false;
    if (local && rec?.dirty) {
      const from = decodeCad(rec.data);
      if (from && !sameBuild(local, from)) {
        if (rec.data === doc.data) list = local; // nobody else changed it
        else {
          const r = merge3Report(from, local, remote);
          list = r.list;
          noteMerge(code, local, remote, r.conflicts, true);
        }
        dirty = !sameBuild(list, remote);
      }
    } else if (local && local.length && !rec && !sameBuild(local, remote)) {
      // (no record of what was synced: the cloud copy wins, but this browser's copy is kept)
      void addVersion(`cad:${code}`, local, 'offline-edits', 'This computer’s copy before opening the online file');
    }
    if (useCloudStore.getState().code && useCloudStore.getState().code !== code) flushCloud();
    if (hooks) {
      if (!opts.fromProject && !reconnect) await hooks.beforeOpen(code, doc.name);
    } else stashLocal();
    unbind();
    const onScreen = useCadStore.getState().instances;
    if (!sameBuild(list, onScreen)) {
      applyRemote(list);
      if (!reconnect) useCadStore.temporal.getState().clear();
    }
    bind(code, doc, dirty);
    if (dirty) {
      pending = true;
      wasOffline = true;
      void push();
    }
    if (reconnect) useCadStore.getState().toast(dirty ? `Back online — syncing your offline edits to “${doc.name}”` : `Back online — “${doc.name}” is up to date`, 'ok');
    else if (!opts.quiet) useCadStore.getState().toast(`Opened “${doc.name}” (${list.length} parts) — changes save online`, 'ok');
    else if (dirty) useCadStore.getState().toast(`Syncing edits made on this computer to “${doc.name}”`, 'info');
    return true;
  } catch (e) {
    setC({ status: prev.code ? 'error' : 'off', error: `Could not open ${code}: ${errText(e)}` });
    return false;
  }
}

/** Offline: open this browser's own copy of a cloud file (it syncs when the connection is back). */
async function openOffline(code: string, opts: { quiet?: boolean; fromProject?: boolean }): Promise<boolean> {
  const rec = await getSyncRecord(code);
  const prev = useCloudStore.getState();
  if (prev.code === code && offlineBound) {
    setC({ status: 'offline' });
    return true;
  }
  if (!rec) {
    setC({ status: prev.code ? prev.status : 'off', error: `You’re offline, and ${code} hasn’t been opened on this computer before — connect to open it.` });
    return false;
  }
  const local = hooks ? await hooks.localCopy(code) : null;
  const list = local ?? decodeCad(rec.data) ?? [];
  if (prev.code && prev.code !== code) flushCloud();
  if (hooks) {
    if (!opts.fromProject) await hooks.beforeOpen(code, rec.name);
  } else stashLocal();
  const onScreen = useCadStore.getState().instances;
  const from = decodeCad(rec.data) ?? [];
  const dirty = !!rec.dirty || !sameBuild(list, from);
  bindOffline(code, rec, dirty);
  if (!sameBuild(list, onScreen)) {
    applyRemote(list);
    useCadStore.temporal.getState().clear();
  }
  if (!opts.quiet) useCadStore.getState().toast(`Offline: opened this computer’s copy of “${rec.name}” — edits save here and sync when you’re back online`, 'info');
  return true;
}

/** The connection is back: sync what was done offline. */
function onBackOnline() {
  const st = useCloudStore.getState();
  if (!st.code) return;
  if (offlineBound) void openCloudFile(st.code, { quiet: true, fromProject: true });
  else if (pending || st.status === 'offline') {
    pending = true;
    void push();
  }
}
function onWentOffline() {
  if (useCloudStore.getState().code) setC({ status: 'offline' });
}

/** Stop syncing. The build stays on screen as a local copy. */
export function leaveCloud(opts: { keepProject?: boolean } = {}) {
  const code = useCloudStore.getState().code;
  void push();
  unbind();
  binding++;
  if (code && !opts.keepProject) {
    hooks?.left(code);
    // (unlinked: edits from now on are this computer's own, not the file's)
    void dropSyncRecord(code);
  }
  lsSet(LS_ACTIVE, null);
  setC({ code: null, name: '', status: 'off', error: null, savedAt: null, remoteAt: null, unsynced: false });
}

export function restoreStash() {
  const s = useCloudStore.getState().stash;
  if (!s) return;
  if (useCloudStore.getState().code) leaveCloud();
  useCadStore.getState().setInstances(s);
  lsSet(LS_STASH, null);
  setC({ stash: null });
}
export function dropStash() {
  lsSet(LS_STASH, null);
  setC({ stash: null });
}

export function renameCloudFile(name: string) {
  const st = useCloudStore.getState();
  const n = name.trim().slice(0, 80) || 'Untitled robot';
  if (!st.code || n === st.name) return;
  setC({ name: n });
  remember(st.code, n);
  hooks?.renamed(st.code, n);
  pending = true;
  lastData = ''; // force a write even though the parts did not change
  void push();
}

export function retryCloud() {
  const code = useCloudStore.getState().code;
  if (!code) return;
  if (!unwatch) return void openCloudFile(code, { quiet: true, fromProject: true });
  pending = true;
  lastData = '';
  void push();
}

export const flushCloud = () => void push();

export function cloudLink(code: string) {
  return `${location.origin}${location.pathname}?cad=${code}`;
}

/** On load: a ?cad=123456 link wins, else reopen the file this browser had open last. */
export function startCloud({ openedShare = false } = {}) {
  if (!cloudConfigured()) return;
  const url = new URL(location.href);
  const fromUrl = (url.searchParams.get('cad') ?? location.hash.match(/cad=(\d{6})/)?.[1] ?? '').replace(/\D/g, '');
  if (isCode(fromUrl)) {
    url.searchParams.delete('cad');
    history.replaceState(null, '', url.pathname + url.search + location.hash.replace(/#?cad=\d{6}/, ''));
    void openCloudFile(fromUrl);
  } else if (!openedShare) {
    const active = lsGet<string | null>(LS_ACTIVE, null);
    if (active && isCode(active)) void openCloudFile(active, { quiet: true });
  }
  useCadStore.subscribe((st, prev) => {
    if (st.catalog === prev.catalog || !downloaded.size) return;
    const missing = [...downloaded.values()].filter((p) => !st.catalog[p.sku]);
    if (missing.length) {
      st.setCatalog([...Object.values(st.catalog), ...missing]);
      useCadStore.getState().bumpVisuals();
    }
  });
  window.addEventListener('pagehide', flushCloud);
  window.addEventListener('online', onBackOnline);
  window.addEventListener('offline', onWentOffline);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flushCloud());
}
