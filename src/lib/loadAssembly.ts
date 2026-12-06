import { useCadStore } from '../store/useCadStore';
import { ensureAllSnaps } from '../services/visuals';
import { ASSEMBLIES, assemblyParts } from './assemblies';

/** Start placing an assembly: its base part follows the mouse and snaps hole to hole; the rest follows it. */
export async function startAssembly(id: string) {
  const def = ASSEMBLIES.find((a) => a.id === id);
  if (!def) return;
  const st = useCadStore.getState();
  await ensureAllSnaps(def.skus);
  try {
    const parts = assemblyParts(def, useCadStore.getState().catalog);
    // (fasteners need their snaps too, for the ghost and Robot Check)
    await ensureAllSnaps([...new Set(parts.map((p) => p.sku))]);
    useCadStore.getState().set({ placingSku: parts[0].sku, placingAssembly: { name: def.name, parts }, ghostRot: 0, ghostAnchor: 0, tool: 'select', selection: [] });
    st.toast(`${def.name}: move over a hole to snap its ${useCadStore.getState().catalog[parts[0].sku]?.name.replace(/\s*\(.*$/, '') ?? 'base'}, click to place (R turns it, Tab tries another hole, Esc cancels)`, 'info');
  } catch (e) {
    st.toast(`Could not build ${def.name}: ${(e as Error).message}`, 'error');
  }
}
