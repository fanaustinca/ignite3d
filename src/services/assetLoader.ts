// Lazy asset pipeline: catalog.json once at boot, .glb meshes only when a part is used.
// Order for meshes: memory -> IndexedDB (part-mesh-{sku}) -> jsDelivr CDN -> local ./parts/
// -> procedural fallback (always available instantly, upgraded in place when a .glb arrives).
import { liteify } from './liteMesh';
import { Box3, BufferAttribute, BufferGeometry, Color, Material, Matrix4, Mesh, MeshStandardMaterial, SphereGeometry, Vector3 } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import type { CatalogPart, SnapPoint } from '../types/cad';
import { type AssetConfig, type RepoRef, DEFAULT_CAD_REPO, cdnBase, dracoBase, localBase } from '../config/assets';
import { cacheDel, cacheGet, cacheKeys, cacheSet } from './cache';
import { triangulateRecipe } from '../geometry/recipe';
import { chainKind, isChainSku, linkGeometry } from '../lib/chain';
import { gameElement } from '../lib/gameElements';
import { BUILTIN_CATALOG, BUILTIN_CATALOG_VERSION } from '../data/catalog';
import { BATTERY_BOX, BATTERY_MOUNT_SKU } from '../data/battery';
import { pieceLabels, pieceOf, splitGeometry, type PieceLabels } from '../lib/drive/turret';

export type AssetSource = 'procedural' | 'cached' | 'remote' | 'local' | 'custom' | 'loading';

export interface PartVisual {
  /** `lite`: a lighter copy for drawing only (see liteMesh.ts); collisions / checks / exports use `geometry`. */
  meshes: { geometry: BufferGeometry; material: Material; lite?: BufferGeometry; shadow?: BufferGeometry }[];
  source: AssetSource;
  bounds: Box3;
}

export interface CatalogFile {
  version: number;
  generated?: string;
  parts: CatalogPart[];
}

// ------------------------------------------------------------------ fetch helpers

async function fetchWithTimeout(url: string, ms: number, init?: RequestInit) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctl.signal });
  } finally {
    clearTimeout(t);
  }
}

const NEG_KEY = 'ignite3d-missing-glb';
const NEG_TTL = 6 * 3600 * 1000;
function negCache(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(NEG_KEY) || '{}');
  } catch {
    return {};
  }
}
function markMissing(url: string) {
  try {
    const m = negCache();
    m[url] = Date.now();
    localStorage.setItem(NEG_KEY, JSON.stringify(m));
  } catch {
    /* ignore */
  }
}
function knownMissing(url: string) {
  const t = negCache()[url];
  return !!t && Date.now() - t < NEG_TTL;
}
export function clearMissingCache() {
  try {
    localStorage.removeItem(NEG_KEY);
  } catch {
    /* ignore */
  }
}

// ------------------------------------------------------------------ catalog

/** Fetch a repo's catalog.json with ETag revalidation + IndexedDB cache. */
export async function fetchRepoCatalog(repo: RepoRef, cfg: AssetConfig): Promise<CatalogFile | null> {
  const url = `${cdnBase(repo)}catalog.json`;
  const key = `catalog-${url}`;
  const cached = await cacheGet<{ etag?: string; data: CatalogFile }>(key);
  try {
    // plain GET with HTTP revalidation: a custom If-None-Match header triggers a CORS preflight jsDelivr rejects
    const res = await fetchWithTimeout(url, cfg.fetchTimeoutMs, { cache: 'no-cache' });
    if (res.ok) {
      const data = (await res.json()) as CatalogFile;
      if (Array.isArray(data?.parts)) {
        await cacheSet(key, { etag: res.headers.get('etag') ?? undefined, data });
        return data;
      }
    }
  } catch {
    /* offline / blocked */
  }
  return cached?.data ?? null;
}

/**
 * Merge order: built-in seed < primary repo catalog (only if newer) < team repos < custom parts.
 * Built-in procedural recipes are kept when a remote entry has none.
 */
export function mergeCatalogs(base: CatalogPart[], remote: CatalogFile | null, team: CatalogFile[], custom: CatalogPart[]) {
  const map = new Map(base.map((p) => [p.sku, p]));
  if (remote && remote.version > BUILTIN_CATALOG_VERSION)
    for (const p of remote.parts) {
      const old = map.get(p.sku);
      map.set(p.sku, { ...old, ...p, procedural: p.procedural ?? old?.procedural });
    }
  for (const t of team) for (const p of t.parts) map.set(p.sku, { ...p, category: p.category ?? 'Custom' });
  for (const p of custom) map.set(p.sku, { ...p, isCustom: true, category: 'Custom' });
  return [...map.values()];
}

export async function loadFullCatalog(cfg: AssetConfig, custom: CatalogPart[]) {
  const remote = cfg.useCdn ? await fetchRepoCatalog(cfg.primary, cfg) : null;
  const team = (await Promise.all(cfg.teamRepos.map((r) => fetchRepoCatalog(r, cfg)))).filter((x): x is CatalogFile => !!x);
  return { parts: mergeCatalogs(BUILTIN_CATALOG, remote, team, custom), remoteOk: !!remote, teamLoaded: team.length };
}

// ------------------------------------------------------------------ meshes

const materialCache = new Map<string, MeshStandardMaterial>();
export function cadMaterial(color: string) {
  let m = materialCache.get(color);
  if (!m) {
    const c = new Color(color);
    const metal = c.getHSL({ h: 0, s: 0, l: 0 }).s < 0.15 && c.getHSL({ h: 0, s: 0, l: 0 }).l > 0.45;
    m = new MeshStandardMaterial({ color: c, metalness: metal ? 0.55 : 0.15, roughness: metal ? 0.38 : 0.6, flatShading: true });
    materialCache.set(color, m);
  }
  return m;
}

export function proceduralVisual(part: CatalogPart): PartVisual {
  const meshes: PartVisual['meshes'] = [];
  const bounds = new Box3();
  const ge = gameElement(part.sku);
  if (ge) {
    // a foam ball: smooth shading (CAD parts are flat-shaded)
    const g = new SphereGeometry(ge.d / 2, 48, 32);
    g.computeBoundingBox();
    bounds.copy(g.boundingBox!);
    meshes.push({ geometry: g, material: new MeshStandardMaterial({ color: ge.color, roughness: 0.65, metalness: 0 }) });
  } else if (isChainSku(part.sku)) {
    // library picture: a short straight run of links
    const kind = chainKind(part.sku);
    const g = linkGeometry(kind);
    const n = kind.tread ? 5 : 9;
    const pos = g.attributes.position;
    const arr = new Float32Array(pos.count * 3 * n);
    for (let k = 0; k < n; k++)
      for (let i = 0; i < pos.count; i++) {
        arr[(k * pos.count + i) * 3] = pos.getX(i) + (k - n / 2) * kind.pitch;
        arr[(k * pos.count + i) * 3 + 1] = pos.getZ(i);
        arr[(k * pos.count + i) * 3 + 2] = pos.getY(i);
      }
    const cg = new BufferGeometry();
    cg.setAttribute('position', new BufferAttribute(arr, 3));
    cg.computeVertexNormals();
    cg.computeBoundingBox();
    cg.computeBoundingSphere();
    bounds.copy(cg.boundingBox!);
    meshes.push({ geometry: cg, material: cadMaterial(chainKind(part.sku).color) });
  } else if (part.procedural) {
    for (const [color, arr] of triangulateRecipe(part.procedural)) {
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(arr), 3));
      g.computeVertexNormals();
      g.computeBoundingBox();
      g.computeBoundingSphere();
      bounds.union(g.boundingBox!);
      meshes.push({ geometry: g, material: cadMaterial(color) });
    }
  } else {
    // Unknown part with no recipe: dimension box.
    const [x, y, z] = part.dimensions ?? [24, 24, 24];
    const box = part.bounds
      ? new Box3(new Vector3(...part.bounds[0]), new Vector3(...part.bounds[1]))
      : new Box3(new Vector3(-x / 2, -y / 2, -z / 2), new Vector3(x / 2, y / 2, z / 2));
    const g = boxGeometry(box);
    bounds.copy(box);
    meshes.push({ geometry: g, material: cadMaterial('#8a8f98') });
  }
  return { meshes, source: 'procedural', bounds };
}

function boxGeometry(b: Box3) {
  const { min: n, max: x } = b;
  const v = [
    [n.x, n.y, n.z], [x.x, n.y, n.z], [x.x, x.y, n.z], [n.x, x.y, n.z],
    [n.x, n.y, x.z], [x.x, n.y, x.z], [x.x, x.y, x.z], [n.x, x.y, x.z],
  ];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [3, 6, 2], [3, 7, 6], [0, 4, 7], [0, 7, 3], [1, 2, 6], [1, 6, 5]];
  const arr: number[] = [];
  for (const t of f) for (const i of t) arr.push(...v[i]);
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(arr), 3));
  g.computeVertexNormals();
  return g;
}

let gltfLoader: GLTFLoader | null = null;
function loader(cfg: AssetConfig) {
  if (!gltfLoader) {
    const draco = new DRACOLoader();
    draco.setDecoderPath(dracoBase(cfg));
    gltfLoader = new GLTFLoader();
    gltfLoader.setDRACOLoader(draco);
  }
  return gltfLoader;
}

/** Soft intake wheels (intake roller wheels, Vector intake mecanum, gecko / compliant) are black rubber / silicone:
 * goBILDA's STEP colours some of their treads light grey. GripForce Gecko wheels: 15A grey, 30A black. */
const SOFT_WHEEL = /intake|gecko|compliant|flex/i;
let rubber: MeshStandardMaterial | null = null;
let silicone: MeshStandardMaterial | null = null;
/** the colours a part's meshes came with (a custom part's tint can be cleared back to them) */
const originalMats = new WeakMap<PartVisual['meshes'][number], Material>();

/** Split a mesh's triangles in two by a test on each triangle (centroid, normal): [matching, rest]. */
function splitTris(g: BufferGeometry, test: (c: Vector3, n: Vector3) => boolean): [BufferGeometry | null, BufferGeometry | null] {
  const src = g.index ? g.toNonIndexed() : g;
  const pos = src.attributes.position;
  const a: number[] = [], b: number[] = [];
  const p0 = new Vector3(), p1 = new Vector3(), p2 = new Vector3(), c = new Vector3(), n = new Vector3();
  for (let t = 0; t < pos.count; t += 3) {
    p0.fromBufferAttribute(pos, t);
    p1.fromBufferAttribute(pos, t + 1);
    p2.fromBufferAttribute(pos, t + 2);
    c.copy(p0).add(p1).add(p2).multiplyScalar(1 / 3);
    n.subVectors(p1, p0).cross(p2.clone().sub(p0)).normalize();
    (test(c, n) ? a : b).push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
  }
  const mk = (arr: number[]) => {
    if (!arr.length) return null;
    const out = new BufferGeometry();
    out.setAttribute('position', new BufferAttribute(new Float32Array(arr), 3));
    out.computeVertexNormals();
    out.computeBoundingBox();
    out.computeBoundingSphere();
    return out;
  };
  return [mk(a), mk(b)];
}

/** A rounded block (battery pack) from min to max, as triangles. */
function blockGeometry(min: Vector3, max: Vector3) {
  return boxGeometry(new Box3(min, max));
}

/** Real-life colours the STEP files don't carry, and pieces they leave out. */
export function rubberize(part: CatalogPart, v: PartVisual): PartVisual {
  if (part.category === 'Wheels' && SOFT_WHEEL.test(part.name)) {
    if (/gecko/i.test(part.name) && /\b15A\b/i.test(part.name)) {
      silicone ??= new MeshStandardMaterial({ color: new Color(0.42, 0.43, 0.45), metalness: 0, roughness: 0.75 });
      for (const m of v.meshes) m.material = silicone;
    } else if (/gecko/i.test(part.name)) {
      // 30A (and any other) Gecko: black all over
      rubber ??= new MeshStandardMaterial({ color: new Color(0.06, 0.06, 0.065), metalness: 0, roughness: 0.9 });
      for (const m of v.meshes) m.material = rubber;
    } else {
      rubber ??= new MeshStandardMaterial({ color: new Color(0.06, 0.06, 0.065), metalness: 0, roughness: 0.9 });
      for (const m of v.meshes) {
        const c = (m.material as MeshStandardMaterial).color;
        if (c && c.r + c.g + c.b > 0.9) m.material = rubber;
      }
    }
  }
  // REV Control / Expansion Hub: black housing, a dark-grey label on top
  if (/^REV-31-(1595|1153)$/.test(part.sku) && v.meshes.length === 1) {
    const g = v.meshes[0].geometry;
    g.computeBoundingBox();
    const top = g.boundingBox!.max.y;
    const [label, body] = splitTris(g, (c, n) => n.y > 0.95 && c.y > top - 1.2);
    v.meshes = [];
    if (body) v.meshes.push({ geometry: body, material: new MeshStandardMaterial({ color: '#1d1e21', metalness: 0.05, roughness: 0.55, flatShading: true }) });
    if (label) v.meshes.push({ geometry: label, material: new MeshStandardMaterial({ color: part.sku === 'REV-31-1595' ? '#3a3e45' : '#2c3036', metalness: 0.05, roughness: 0.4, flatShading: true }) });
  }
  // goBILDA battery mount: the nested 12V NiMH battery sits in it (black wrap, yellow label band)
  if (part.sku === BATTERY_MOUNT_SKU) {
    const mount = new MeshStandardMaterial({ color: '#2a2b2f', metalness: 0.05, roughness: 0.6, flatShading: true });
    for (const m of v.meshes) m.material = mount;
    const B = BATTERY_BOX;
    v.meshes.push({ geometry: blockGeometry(new Vector3(B[0][0], B[0][1], B[0][2]), new Vector3(B[1][0], B[1][1], B[1][2])), material: new MeshStandardMaterial({ color: '#16171a', metalness: 0, roughness: 0.5, flatShading: true }) });
    v.meshes.push({ geometry: blockGeometry(new Vector3(B[0][0] - 0.4, B[0][1] - 0.4, -18), new Vector3(B[1][0] + 0.4, B[1][1] - 6, 18)), material: new MeshStandardMaterial({ color: '#f5c518', metalness: 0, roughness: 0.45, flatShading: true }) });
    // the XT30 lead out of one end
    v.meshes.push({ geometry: blockGeometry(new Vector3(-5, B[0][1] + 12, B[1][2]), new Vector3(5, B[0][1] + 20, B[1][2] + 14)), material: new MeshStandardMaterial({ color: '#c8402a', metalness: 0, roughness: 0.5, flatShading: true }) });
    for (const m of v.meshes) m.geometry.computeBoundingBox();
    v.bounds = new Box3();
    for (const m of v.meshes) v.bounds.union(m.geometry.boundingBox!);
  }
  if (part.isCustom) tintVisual(v, part.tint);
  return v;
}

/** Colour a custom part's meshes (null: back to its own colours). */
export function tintVisual(v: PartVisual, tint: string | undefined | null) {
  for (const m of v.meshes) {
    if (!originalMats.has(m)) originalMats.set(m, m.material);
    m.material = tint ? cadMaterial(tint) : originalMats.get(m)!;
  }
}

/** Parse a .glb buffer into baked (world-transformed) geometries in millimetres. */
export async function parseGlb(buf: ArrayBuffer, cfg: AssetConfig, scale = 1): Promise<PartVisual> {
  const gltf = await loader(cfg).parseAsync(buf, '');
  gltf.scene.updateMatrixWorld(true);
  const meshes: PartVisual['meshes'] = [];
  const bounds = new Box3();
  const s = new Matrix4().makeScale(scale, scale, scale);
  gltf.scene.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    const g = m.geometry.clone();
    g.applyMatrix4(new Matrix4().multiplyMatrices(s, m.matrixWorld));
    if (!g.attributes.normal) g.computeVertexNormals();
    g.computeBoundingBox();
    g.computeBoundingSphere();
    bounds.union(g.boundingBox!);
    const mat = Array.isArray(m.material) ? m.material[0] : m.material;
    meshes.push({ geometry: g, material: mat });
  });
  if (!meshes.length) throw new Error('GLB contains no meshes');
  return { meshes, source: 'remote', bounds };
}

// parts/index.json lists which {sku}.glb files exist, so we never probe for missing ones.
const glbIndex = new Map<string, Set<string> | null>();
async function availableGlbs(base: string, cfg: AssetConfig): Promise<Set<string> | null> {
  if (glbIndex.has(base)) return glbIndex.get(base)!;
  let set: Set<string> | null = null;
  try {
    const res = await fetchWithTimeout(`${base}parts/index.json`, cfg.fetchTimeoutMs, { cache: 'no-cache' });
    const type = res.headers.get('content-type') ?? '';
    if (res.ok && !type.includes('text/html')) {
      const j = (await res.json()) as { skus?: string[] };
      set = new Set(j.skus ?? []);
    }
  } catch {
    /* unknown -> probe */
  }
  glbIndex.set(base, set);
  return set;
}
export function clearGlbIndex() {
  glbIndex.clear();
}

const memory = new Map<string, PartVisual>();
const liteListeners = new Set<() => void>();
/** Called whenever a part's lighter drawing mesh arrives (the viewport redraws with it). */
export function onLiteMeshes(f: () => void) {
  liteListeners.add(f);
  return () => liteListeners.delete(f);
}
function startLite(v: PartVisual) {
  void liteify(v.meshes).then((changed) => {
    if (changed) for (const f of liteListeners) f();
  });
}
const inflight = new Map<string, Promise<PartVisual | null>>();

export function peekVisual(sku: string) {
  return memory.get(sku);
}
export function setVisual(sku: string, v: PartVisual) {
  memory.set(sku, v);
  startLite(v);
}
export function forgetVisual(sku: string) {
  memory.delete(sku);
}

/**
 * Try to upgrade a part to its real .glb. Resolves to the visual (or null if none exists).
 * Never throws; procedural stays in place on any failure.
 */
/** Bump when shipped meshes change (v2: coloured motors) so browsers drop their cached copies. */
const MESH_REV = 3;
export const meshCacheKey = (part: CatalogPart) => (part.isCustom ? `part-mesh-${part.sku}` : `part-mesh-v${MESH_REV}-${part.sku}`);

/** Remove cached meshes of shipped parts from older mesh revisions (custom parts are never touched). */
export async function pruneMeshCache(shipped: Set<string>) {
  for (const k of await cacheKeys()) {
    const m = /^part-mesh-(?:v(\d+)-)?(.+)$/.exec(k);
    if (m && shipped.has(m[2]) && Number(m[1] ?? 1) < MESH_REV) await cacheDel(k);
  }
}

export function fetchGlbVisual(part: CatalogPart, cfg: AssetConfig, repo: RepoRef = cfg.primary): Promise<PartVisual | null> {
  const sku = part.sku;
  const existing = inflight.get(sku);
  if (existing) return existing;
  const p = (async () => {
    const key = meshCacheKey(part);
    const cached = await cacheGet<ArrayBuffer>(key);
    if (cached) {
      try {
        const v = rubberize(part, await parseGlb(cached, cfg, part.glbScale ?? 1));
        v.source = part.isCustom ? 'custom' : 'cached';
        memory.set(sku, v);
        startLite(v);
        return v;
      } catch {
        /* corrupt cache entry: fall through to network */
      }
    }
    if (part.isCustom || part.plate || part.ziptie || part.tubing) return null; // generated parts have no mesh file
    const urls: [string, AssetSource][] = [];
    // parts shipped with this site: same-origin first (always matches the deployed version), CDN as fallback
    urls.push([`${localBase()}parts/${sku}.glb`, 'local']);
    if (cfg.useCdn) urls.push([`${cdnBase(repo)}parts/${sku}.glb`, 'remote']);
    for (const [url, src] of urls) {
      if (knownMissing(url)) continue;
      const base = url.slice(0, url.lastIndexOf('parts/'));
      const idx = await availableGlbs(base, cfg);
      if (idx && !idx.has(sku)) continue;
      try {
        const res = await fetchWithTimeout(url, cfg.fetchTimeoutMs);
        const type = res.headers.get('content-type') ?? '';
        if (!res.ok || type.includes('text/html')) {
          if (res.status === 404 || type.includes('text/html')) markMissing(url);
          continue;
        }
        const buf = await res.arrayBuffer();
        const v = rubberize(part, await parseGlb(buf, cfg, part.glbScale ?? 1));
        v.source = src;
        await cacheSet(key, buf);
        memory.set(sku, v);
        startLite(v);
        return v;
      } catch {
        /* network error / parse error -> next source */
      }
    }
    return null;
  })().finally(() => inflight.delete(sku));
  inflight.set(sku, p);
  return p;
}

/** Synchronous visual for rendering right now (procedural unless a mesh is already loaded). */
export function visualFor(part: CatalogPart): PartVisual {
  let v = memory.get(part.sku);
  if (!v) {
    v = proceduralVisual(part);
    memory.set(part.sku, v);
  }
  return v;
}

/** Triangle soup of the current visual (used by STL/STEP export of custom parts). */
export function visualTriangles(v: PartVisual): Float32Array {
  const out: number[] = [];
  for (const { geometry } of v.meshes) {
    const pos = geometry.attributes.position;
    const idx = geometry.index;
    const n = idx ? idx.count : pos.count;
    for (let i = 0; i < n; i++) {
      const k = idx ? idx.getX(i) : i;
      out.push(pos.getX(k), pos.getY(k), pos.getZ(k));
    }
  }
  return new Float32Array(out);
}

// ------------------------------------------------------------------ exact STEP geometry for export

export interface StepIndexEntry {
  maxId: number;
  pd: number;
  rep: number;
  origin: number;
}

async function gunzipText(buf: ArrayBuffer): Promise<string> {
  const b = new Uint8Array(buf);
  if (b[0] === 0x1f && b[1] === 0x8b && typeof DecompressionStream !== 'undefined') {
    const stream = new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(stream).text();
  }
  return new TextDecoder().decode(b);
}

const stepIndexCache = new Map<string, Record<string, StepIndexEntry> | null>();
async function stepIndex(base: string, cfg: AssetConfig) {
  if (stepIndexCache.has(base)) return stepIndexCache.get(base)!;
  let idx: Record<string, StepIndexEntry> | null = null;
  try {
    const res = await fetchWithTimeout(`${base}parts/step-index.json`, cfg.fetchTimeoutMs);
    if (res.ok && !(res.headers.get('content-type') ?? '').includes('text/html')) idx = await res.json();
  } catch {
    /* none */
  }
  stepIndexCache.set(base, idx);
  return idx;
}

/** Fetch the manufacturer STEP fragments (gzipped) for the given SKUs; missing ones are skipped. */
export async function fetchStepFragments(skus: string[], cfg: AssetConfig, onProgress?: (done: number, total: number) => void) {
  const bases = [
    ...(cfg.useCdn ? [cfg.cadBaseUrl ?? 'https://fanaustinca.github.io/ignite3d-cad/', cdnBase(cfg.cadRepo ?? DEFAULT_CAD_REPO), cdnBase(cfg.primary)] : []),
    localBase(),
  ];
  const out: Record<string, { maxId: number; pd: number; rep: number; origin: number; data: string }> = {};
  let done = 0;
  await Promise.all(
    skus.map(async (sku) => {
      const key = `step-frag-${sku}`;
      // (stored still gzipped — all of them would be several GB unpacked — and unpacked when a STEP is exported)
      const cached = await cacheGet<{ meta: StepIndexEntry; data?: string; gz?: ArrayBuffer }>(key);
      const unpacked = cached ? (cached.data ?? (cached.gz ? await gunzipText(cached.gz).catch(() => null) : null)) : null;
      if (cached && unpacked) {
        out[sku] = { ...cached.meta, data: unpacked };
      } else
        for (const base of bases) {
          const idx = await stepIndex(base, cfg);
          const meta = idx?.[sku];
          if (!meta) continue;
          try {
            const res = await fetchWithTimeout(`${base}parts/${sku}.stp.gz`, 60000);
            if (!res.ok) continue;
            const gz = await res.arrayBuffer();
            const data = await gunzipText(gz.slice(0));
            if (!data.includes('PRODUCT_DEFINITION')) continue;
            out[sku] = { ...meta, data };
            await cacheSet(key, { meta, gz });
            break;
          } catch {
            /* next source */
          }
        }
      onProgress?.(++done, skus.length);
    }),
  );
  return out;
}

// ------------------------------------------------------------------ real snap points (lazy)

export const snapCacheKey = (part: CatalogPart) => `part-snaps-v${BUILTIN_CATALOG_VERSION}-${part.sku}-${part.snapCount ?? 0}`;
export const stepCacheKey = (sku: string) => `step-frag-${sku}`;

/**
 * Offline download of one shipped part: its mesh (.glb) and snap points (.json), stored raw under the same keys the
 * loaders read first — so the app finds them with no network. No parsing (fast). Returns the bytes downloaded
 * (0 when it was already there), or −1 when the part has no files to get.
 */
export async function downloadPartOffline(part: CatalogPart, cfg: AssetConfig): Promise<number> {
  if (part.isCustom) return -1;
  let bytes = 0;
  let found = false;
  const bases = [localBase(), ...(cfg.useCdn ? [cdnBase(cfg.primary)] : [])];
  const get = async (path: string) => {
    for (const base of bases) {
      try {
        const res = await fetchWithTimeout(`${base}parts/${path}`, 30000);
        if (res.ok && !(res.headers.get('content-type') ?? '').includes('text/html')) return res;
      } catch {
        /* next */
      }
    }
    return null;
  };
  const mk = meshCacheKey(part);
  if (await cacheGet(mk)) found = true;
  else {
    const r = await get(`${part.sku}.glb`);
    if (r) {
      found = true;
      const buf = await r.arrayBuffer();
      await cacheSet(mk, buf);
      bytes += buf.byteLength;
    }
  }
  const sk = snapCacheKey(part);
  if (!(await cacheGet(sk))) {
    const r = await get(`${part.sku}.json`);
    if (r) {
      const txt = await r.text();
      const j = JSON.parse(txt) as { snapPoints?: SnapPoint[] };
      if (Array.isArray(j.snapPoints)) {
        await cacheSet(sk, j.snapPoints);
        bytes += txt.length;
      }
    }
  }
  return found ? bytes : -1;
}

/** Which STEP fragments the CAD data site has (for the offline download's list). */
export async function stepSkus(cfg: AssetConfig): Promise<string[]> {
  const base = cfg.cadBaseUrl ?? 'https://fanaustinca.github.io/ignite3d-cad/';
  const idx = await stepIndex(base, cfg);
  return idx ? Object.keys(idx) : [];
}

const snapInflight = new Map<string, Promise<SnapPoint[] | null>>();
/** Load parts/{sku}.json (snap points measured from the real goBILDA STEP). */
export function fetchPartSnaps(part: CatalogPart, cfg: AssetConfig): Promise<SnapPoint[] | null> {
  const sku = part.sku;
  const running = snapInflight.get(sku);
  if (running) return running;
  const p = (async () => {
    const key = snapCacheKey(part);
    const cached = await cacheGet<SnapPoint[]>(key);
    if (cached) return cached;
    const bases = [localBase(), ...(cfg.useCdn ? [cdnBase(cfg.primary)] : [])];
    for (const base of bases) {
      const idx = await availableGlbs(base, cfg);
      if (idx && !idx.has(sku)) continue;
      try {
        const res = await fetchWithTimeout(`${base}parts/${sku}.json`, cfg.fetchTimeoutMs);
        if (!res.ok || (res.headers.get('content-type') ?? '').includes('text/html')) continue;
        const j = (await res.json()) as { snapPoints?: SnapPoint[] };
        if (!Array.isArray(j.snapPoints)) continue;
        await cacheSet(key, j.snapPoints);
        return j.snapPoints;
      } catch {
        /* next */
      }
    }
    return null;
  })().finally(() => snapInflight.delete(sku));
  snapInflight.set(sku, p);
  return p;
}

/** Visual of a Live Test rig part: a piece of a split part (turret ring / pinion / base) keeps its share of the mesh. */
const pieceCache = new Map<string, { from: PartVisual; stamp: string; v: PartVisual }>();
const labelCache = new WeakMap<BufferGeometry, PieceLabels>();
export function rigVisual(part: CatalogPart): PartVisual {
  if (!part.splitOf) return peekVisual(part.sku) ?? visualFor(part);
  const orig = BUILTIN_CATALOG.find((p) => p.sku === part.splitOf!.sku) ?? { ...part, sku: part.splitOf.sku, splitOf: undefined };
  const from = peekVisual(orig.sku) ?? visualFor(orig);
  const key = `${part.sku}`;
  // the lighter drawing / shadow meshes arrive later: split those too once they're there
  const stamp = from.meshes.map((m) => `${m.lite ? 1 : 0}${m.shadow ? 1 : 0}`).join();
  const hit = pieceCache.get(key);
  if (hit && hit.from === from && hit.stamp === stamp) return hit.v;
  const at = pieceOf(orig);
  const piece = part.splitOf.piece;
  const meshes = from.meshes
    .map((m) => {
      // (pieces decided once on the full mesh: its simplified copies follow it)
      const labels = labelCache.get(m.geometry) ?? labelCache.set(m.geometry, pieceLabels(m.geometry, at)).get(m.geometry)!;
      return {
        geometry: splitGeometry(m.geometry, at, piece, labels),
        material: m.material,
        lite: m.lite && splitGeometry(m.lite, at, piece, labels),
        shadow: m.shadow && splitGeometry(m.shadow, at, piece, labels),
      };
    })
    .filter((m) => m.geometry.attributes.position.count > 0);
  const bounds = new Box3();
  for (const m of meshes) bounds.union(m.geometry.boundingBox!);
  const v: PartVisual = { meshes, source: from.source, bounds };
  pieceCache.set(key, { from, stamp, v });
  return v;
}
