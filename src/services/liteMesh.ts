// Main-thread side of the lighter drawing meshes (see liteMesh.core.ts): simplification runs in a worker, and each
// part's mesh gets a `lite` geometry once it's ready. Drawing uses drawGeometry(); everything else keeps `geometry`.
import { BufferAttribute, BufferGeometry } from 'three';
import { LITE_ERROR_MM, LITE_MIN_TRIS, type LiteOut } from './liteMesh.core';

/** localStorage 'ignite3d-lite-mm' overrides the allowed error (0 = always draw the full meshes). */
function liteError() {
  try {
    const v = localStorage.getItem('ignite3d-lite-mm');
    if (v !== null && Number.isFinite(Number(v))) return Number(v);
  } catch {
    /* no storage */
  }
  return LITE_ERROR_MM;
}

export interface LiteCarrier {
  geometry: BufferGeometry;
  lite?: BufferGeometry;
  /** Much coarser (1 mm): only for casting shadows, whose texels are ~2 mm across. */
  shadow?: BufferGeometry;
}
type LiteKind = 'lite' | 'shadow';
const SHADOW_ERROR_MM = 1;

// a few workers: a big robot has dozens of heavy meshes
let pool: Worker[] | null | undefined;
let nextWorker = 0;
let nextId = 1;
const waiting = new Map<number, (out: LiteOut | null) => void>();
const pending = new Set<Promise<unknown>>();

function getWorker(): Worker | null {
  if (pool === undefined) {
    try {
      const n = typeof Worker === 'undefined' ? 0 : Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
      pool = Array.from({ length: n }, () => {
        const w = new Worker(new URL('./liteMesh.worker.ts', import.meta.url), { type: 'module' });
        w.addEventListener('message', (e: MessageEvent<{ id: number; out: LiteOut | null }>) => {
          waiting.get(e.data.id)?.(e.data.out);
          waiting.delete(e.data.id);
        });
        w.addEventListener('error', () => {
          for (const done of waiting.values()) done(null);
          waiting.clear();
          pool = null;
        });
        return w;
      });
      if (!pool.length) pool = null;
    } catch {
      pool = null;
    }
  }
  return pool ? pool[nextWorker++ % pool.length] : null;
}

const tris = (g: BufferGeometry) => (g.index ? g.index.count : g.attributes.position.count) / 3;

/** The geometry to draw: the lighter one once it's ready. */
export function drawGeometry(m: LiteCarrier) {
  return m.lite ?? m.geometry;
}

/** The geometry to cast shadows with. */
export function shadowGeometry(m: LiteCarrier) {
  return m.shadow ?? m.lite ?? m.geometry;
}

/** Simplify a visual's big meshes in the background; resolves (true if anything changed) when they're attached. */
export function liteify(meshes: LiteCarrier[], kind: LiteKind = 'lite'): Promise<boolean> {
  const base = liteError();
  const error = kind === 'shadow' && base > 0 ? SHADOW_ERROR_MM : base;
  if (!(error > 0) || !getWorker()) return Promise.resolve(false);
  const jobs = meshes
    .filter((m) => !m[kind] && tris(m.geometry) >= LITE_MIN_TRIS && m.geometry.attributes.normal)
    .map((m) => {
      const w = getWorker()!;
      // shadows: start from the lighter mesh when there is one (far less to work through)
      const g = (kind === 'shadow' && m.lite) || m.geometry;
      const id = nextId++;
      const mesh = {
        position: Float32Array.from(g.attributes.position.array as ArrayLike<number>),
        normal: Float32Array.from(g.attributes.normal.array as ArrayLike<number>),
        index: g.index ? Uint32Array.from(g.index.array as ArrayLike<number>) : null,
      };
      return new Promise<boolean>((res) => {
        waiting.set(id, (out) => {
          if (!out) return res(false);
          const lite = new BufferGeometry();
          lite.setAttribute('position', new BufferAttribute(out.position, 3));
          lite.setAttribute('normal', new BufferAttribute(out.normal, 3));
          lite.setIndex(new BufferAttribute(out.index, 1));
          lite.boundingBox = m.geometry.boundingBox?.clone() ?? null;
          lite.computeBoundingSphere();
          m[kind] = lite;
          res(true);
        });
        w.postMessage({ id, mesh, error }, [mesh.position.buffer, mesh.normal.buffer, ...(mesh.index ? [mesh.index.buffer] : [])]);
      });
    });
  if (!jobs.length) return Promise.resolve(false);
  const all = Promise.all(jobs).then((r) => r.some(Boolean));
  pending.add(all);
  void all.finally(() => pending.delete(all));
  return all;
}

/** Wait (up to `ms`) for the simplifications already started. */
export async function liteSettled(ms = 8000) {
  if (!pending.size) return;
  await Promise.race([Promise.all([...pending]), new Promise((r) => setTimeout(r, ms))]);
}
