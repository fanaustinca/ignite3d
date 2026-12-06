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
import { merge3, sameBuild } from '../lib/merge';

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
      return read(code);
    },
    async create(code, doc) {
      if (read(code)) return false;
      localStorage.setItem(k(code), JSON.stringify(doc));
      return true;
    },
    async write(code, doc) {
      localStorage.setItem(k(code), JSON.stringify(doc));
    },
    watch(code, cb) {
      const on = (e: StorageEvent) => e.key === k(code) && cb(read(code));
      window.addEventListener('storage', on);
      return () => window.removeEventListener('storage', on);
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

export type CloudStatus = 'off' | 'connecting' | 'saving' | 'saved' | 'error';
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

async function push() {
  clearTimeout(timer);
  const code = useCloudStore.getState().code;
  if (!code || !pending) return;
  pending = false;
  const instances = useCadStore.getState().instances;
  let data = encodeCad(instances);
  if (data === lastData) return setC({ status: 'saved' });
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
    await be().transact(code, (cur) => {
      merged = instances;
      mergedCustom = custom;
      if (cur && cur.data !== startData) {
        const theirs = decodeCad(cur.data);
        if (theirs) merged = merge3(startBase, instances, theirs);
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
    if (merged !== instances) {
      // a teammate's changes came in with ours: show them (keeping any edit made while this save was in flight)
      const now = useCadStore.getState().instances;
      const view = now === instances ? merged : merge3(instances, now, merged);
      if (!sameBuild(view, now)) applyRemote(view);
      setC({ remoteAt: Date.now() });
    }
    setC({ status: pending ? 'saving' : 'saved', savedAt: Date.now(), error: null });
  } catch (e) {
    inflight = false;
    pending = true; // retry on the next edit or the retry button
    setC({ status: 'error', error: `Could not save online: ${errText(e)}` });
  }
}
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
    const view = merge3(base, mine, list);
    lastData = doc.data;
    base = list;
    if (!sameBuild(view, mine)) applyRemote(view);
    pending = true;
    setC({ remoteAt: Date.now() });
    void downloadCustomParts(doc.custom);
    return;
  }
  lastData = doc.data;
  base = list;
  applyRemote(list);
  setC({ remoteAt: Date.now(), status: 'saved', savedAt: doc.updatedAt });
  void downloadCustomParts(doc.custom);
}

function bind(code: string, doc: CloudDoc) {
  unbind();
  const my = ++binding;
  rev = doc.rev;
  lastData = doc.data;
  base = decodeCad(doc.data) ?? [];
  createdAt = doc.createdAt || Date.now();
  setC({ code, name: doc.name, status: 'saved', error: null, savedAt: doc.updatedAt, remoteAt: null });
  lsSet(LS_ACTIVE, code);
  remember(code, doc.name);
  hooks?.linked(code, doc.name);
  unsubLocal = useCadStore.subscribe((s, p) => {
    if (s.instances === p.instances || applying || binding !== my) return;
    pending = true;
    if (useCloudStore.getState().status !== 'error') setC({ status: 'saving' });
    clearTimeout(timer);
    timer = setTimeout(() => void push(), 700);
  });
  unwatch = be().watch(
    code,
    (d) => onRemote(code, d),
    (e) => setC({ status: 'error', error: `Live sync stopped: ${errText(e)}` }),
  );
  presenceHooks?.start(code);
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
  setC({ status: 'connecting', error: null });
  try {
    const doc = await be().get(code);
    if (!doc) {
      setC({ status: prev.code ? 'saved' : 'off', error: `No CAD file has the code ${code}.` });
      if (opts.quiet && localStorage.getItem(LS_ACTIVE) === JSON.stringify(code)) lsSet(LS_ACTIVE, null);
      return false;
    }
    const list = decodeCad(doc.data);
    if (!list) throw new Error('the file is damaged');
    await downloadCustomParts(doc.custom);
    if (useCloudStore.getState().code && useCloudStore.getState().code !== code) flushCloud();
    if (hooks) {
      if (!opts.fromProject) await hooks.beforeOpen(code, doc.name);
    } else stashLocal();
    unbind();
    applyRemote(list);
    useCadStore.temporal.getState().clear();
    bind(code, doc);
    if (!opts.quiet) useCadStore.getState().toast(`Opened “${doc.name}” (${list.length} parts) — changes save online`, 'ok');
    return true;
  } catch (e) {
    setC({ status: prev.code ? 'error' : 'off', error: `Could not open ${code}: ${errText(e)}` });
    return false;
  }
}

/** Stop syncing. The build stays on screen as a local copy. */
export function leaveCloud(opts: { keepProject?: boolean } = {}) {
  const code = useCloudStore.getState().code;
  void push();
  unbind();
  binding++;
  if (code && !opts.keepProject) hooks?.left(code);
  lsSet(LS_ACTIVE, null);
  setC({ code: null, name: '', status: 'off', error: null, savedAt: null, remoteAt: null });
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
  if (!unwatch) return void openCloudFile(code);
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
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flushCloud());
}
