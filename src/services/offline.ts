// Offline mode: install Ignite3D as an app (PWA) and download goBILDA parts ahead of time, into the same IndexedDB
// store the loaders always read first — so building, Robot Check and Live Test work with no internet.
//   models: each part's mesh (.glb) + snap points (.json) — what you need to build (≈215 MB for all 1,185 parts)
//   STEP:   each part's exact goBILDA geometry (.stp.gz) — only for STEP export (≈1.4 GB for all)
// Either can be "all", "only the parts in my robots" (every saved project + what's on screen + all screws and nuts,
// which Smart Fasten picks by length), or none.
import { create } from 'zustand';
import { cacheGet, cacheKeys, cacheSet } from './cache';
import { downloadPartOffline, fetchStepFragments, meshCacheKey, stepCacheKey, stepSkus } from './assetLoader';
import { loadAssetConfig, localBase } from '../config/assets';
import { useCadStore } from '../store/useCadStore';
import { readBuild, useProjectStore } from './projects';

export type Scope = 'all' | 'mine' | 'none';
export interface OfflineState {
  running: boolean;
  phase: '' | 'models' | 'step';
  done: number;
  total: number;
  bytes: number;
  failed: number;
  message: string | null;
  /** parts already stored for offline use / how many there are */
  have: { models: number; modelsTotal: number; step: number; stepTotal: number } | null;
  canInstall: boolean;
  installed: boolean;
  online: boolean;
  persisted: boolean | null;
  usage: { used: number; quota: number } | null;
}
export const useOffline = create<OfflineState>()(() => ({
  running: false,
  phase: '',
  done: 0,
  total: 0,
  bytes: 0,
  failed: 0,
  message: null,
  have: null,
  canInstall: false,
  installed: typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)').matches,
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  persisted: null,
  usage: null,
}));
const setO = (p: Partial<OfflineState>) => useOffline.setState(p);

// ---------------------------------------------------------------- install (PWA)
type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
let deferred: InstallEvent | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as InstallEvent;
    setO({ canInstall: true });
  });
  window.addEventListener('appinstalled', () => setO({ installed: true, canInstall: false }));
  window.addEventListener('online', () => setO({ online: true }));
  window.addEventListener('offline', () => setO({ online: false }));
}
export async function installApp() {
  if (!deferred) return false;
  await deferred.prompt();
  const r = await deferred.userChoice;
  deferred = null;
  setO({ canInstall: false });
  return r.outcome === 'accepted';
}

// ---------------------------------------------------------------- what's there
const LS_INDEX = 'offline-parts-index';
const LS_STEP_INDEX = 'offline-step-index';
/** SKUs with real meshes shipped with the site (kept, so the panel works offline too). */
async function shippedSkus(): Promise<string[]> {
  try {
    const res = await fetch(`${localBase()}parts/index.json`, { cache: 'no-cache' });
    if (res.ok) {
      const j = (await res.json()) as { skus?: string[] };
      if (j.skus?.length) {
        await cacheSet(LS_INDEX, j.skus);
        return j.skus;
      }
    }
  } catch {
    /* offline */
  }
  return (await cacheGet<string[]>(LS_INDEX)) ?? [];
}
async function stepList(): Promise<string[]> {
  try {
    const l = await stepSkus(loadAssetConfig());
    if (l.length) {
      await cacheSet(LS_STEP_INDEX, l);
      return l;
    }
  } catch {
    /* offline */
  }
  return (await cacheGet<string[]>(LS_STEP_INDEX)) ?? [];
}
/** Every part used in this browser's robots (all projects + what's on screen) plus every screw / nut. */
export async function mySkus(shipped: string[]): Promise<Set<string>> {
  const out = new Set(useCadStore.getState().instances.map((i) => i.sku));
  for (const p of useProjectStore.getState().list) {
    try {
      for (const i of await readBuild(p.id)) out.add(i.sku);
    } catch {
      /* skip */
    }
  }
  for (const s of shipped) if (/^28\d\d-/.test(s)) out.add(s); // Smart Fasten picks screw lengths / nuts itself
  return out;
}

export async function refreshOfflineStatus() {
  const cat = useCadStore.getState().catalog;
  const [shipped, steps, keys] = await Promise.all([shippedSkus(), stepList(), cacheKeys()]);
  const ks = new Set(keys);
  const models = shipped.filter((s) => cat[s] && ks.has(meshCacheKey(cat[s]))).length;
  const step = steps.filter((s) => ks.has(stepCacheKey(s))).length;
  let persisted: boolean | null = null, usage: OfflineState['usage'] = null;
  try {
    persisted = (await navigator.storage?.persisted?.()) ?? null;
    const e = await navigator.storage?.estimate?.();
    if (e) usage = { used: e.usage ?? 0, quota: e.quota ?? 0 };
  } catch {
    /* not supported */
  }
  setO({ have: { models, modelsTotal: shipped.length, step, stepTotal: steps.length }, persisted, usage });
}

// ---------------------------------------------------------------- download
let cancel = false;
export function cancelDownload() {
  cancel = true;
}
async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let k = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (k < items.length && !cancel) await fn(items[k++]);
    }),
  );
}

export async function downloadOffline(opts: { models: Scope; step: Scope }) {
  if (useOffline.getState().running) return;
  cancel = false;
  setO({ running: true, phase: '', done: 0, total: 0, bytes: 0, failed: 0, message: null });
  try {
    // keep what's downloaded: without this the browser may clear it when space runs low
    try {
      await navigator.storage?.persist?.();
    } catch {
      /* not supported */
    }
    const cfg = loadAssetConfig();
    const cat = useCadStore.getState().catalog;
    const shipped = await shippedSkus();
    if (!shipped.length) throw new Error('could not get the parts list (are you online?)');
    const mine = opts.models === 'mine' || opts.step === 'mine' ? await mySkus(shipped) : new Set<string>();
    const pick = (list: string[], s: Scope) => (s === 'all' ? list : s === 'mine' ? list.filter((x) => mine.has(x)) : []);
    const modelList = pick(shipped, opts.models).filter((s) => cat[s]);
    const steps = opts.step === 'none' ? [] : pick(await stepList(), opts.step);
    let failed = 0;
    if (modelList.length) {
      setO({ phase: 'models', done: 0, total: modelList.length });
      let done = 0;
      await pool(modelList, 8, async (sku) => {
        try {
          const b = await downloadPartOffline(cat[sku], cfg);
          if (b < 0) failed++;
          else setO({ bytes: useOffline.getState().bytes + b });
        } catch {
          failed++;
        }
        setO({ done: ++done, failed });
      });
    }
    if (steps.length && !cancel) {
      setO({ phase: 'step', done: 0, total: steps.length });
      let done = 0;
      await pool(steps, 4, async (sku) => {
        try {
          const already = await cacheGet(stepCacheKey(sku));
          if (!already) {
            const got = await fetchStepFragments([sku], cfg);
            if (!got[sku]) failed++;
            else setO({ bytes: useOffline.getState().bytes + got[sku].data.length / 6 }); // (≈ gzipped size)
          }
        } catch {
          failed++;
        }
        setO({ done: ++done, failed });
      });
    }
    setO({
      message: cancel
        ? 'Stopped — what finished downloading is kept; start again to get the rest.'
        : `Done${failed ? ` (${failed} part${failed > 1 ? 's' : ''} could not be downloaded — try again later)` : ''}. Ignite3D now works offline with these parts.`,
    });
    try {
      localStorage.setItem('ignite3d-offline-at', String(Date.now()));
    } catch {
      /* private mode */
    }
  } catch (e) {
    setO({ message: `Download failed: ${e instanceof Error ? e.message : String(e)}` });
  } finally {
    setO({ running: false, phase: '' });
    await refreshOfflineStatus();
  }
}
