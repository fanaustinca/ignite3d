// Version history for the robot on screen: which history it belongs to (its cloud file, else its project), automatic
// snapshots while editing, and restore / open-as-copy / save-now.
import { create } from 'zustand';
import type { PlacedInstance } from '../types/cad';
import { useCadStore } from '../store/useCadStore';
import { useCloudStore } from './cloud';
import { activeProject, newProject } from './projects';
import { addVersion, deleteVersion, getVersion, listVersions, renameVersion, type VersionMeta } from './history';
import { sameBuild } from '../lib/merge';

/** History of the robot on screen: its cloud file's (shared by every project linked to it) or its project's. */
export function historyKey() {
  const code = useCloudStore.getState().code;
  if (code) return `cad:${code}`;
  const p = activeProject();
  return p ? `p:${p.id}` : 'p:none';
}

interface VersionsState {
  key: string;
  list: VersionMeta[];
  loading: boolean;
}
export const useVersions = create<VersionsState>()(() => ({ key: '', list: [], loading: false }));

export async function refreshVersions() {
  const key = historyKey();
  useVersions.setState({ key, loading: true });
  const list = await listVersions(key);
  if (historyKey() === key) useVersions.setState({ key, list, loading: false });
}

const AUTO_EVERY = 5 * 60_000;
const lastAuto = new Map<string, number>();

/** Snapshot the build as it was before a burst of editing, at most every few minutes (per history). */
export function startVersionHistory() {
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  const unsub = useCadStore.subscribe((s, p) => {
    if (s.instances === p.instances) return;
    const key = historyKey();
    const now = Date.now();
    // the state *before* this edit is the version worth keeping (taken at the first edit after a pause)
    if (now - (lastAuto.get(key) ?? 0) > AUTO_EVERY && p.instances.length) {
      lastAuto.set(key, now);
      void addVersion(key, p.instances, 'auto', 'Before editing').then(() => useVersions.getState().key === key && void refreshVersions());
    }
    // and the result once editing pauses for a while
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => {
      const k = historyKey();
      const list = useCadStore.getState().instances;
      if (list.length) void addVersion(k, list, 'auto', 'Autosaved version').then(() => useVersions.getState().key === k && void refreshVersions());
    }, AUTO_EVERY);
  });
  return () => {
    unsub();
    clearTimeout(quietTimer);
  };
}

export async function saveVersionNow(label: string) {
  const key = historyKey();
  const m = await addVersion(key, useCadStore.getState().instances, 'manual', label.trim().slice(0, 80) || 'Saved version');
  await refreshVersions();
  return m;
}

/** Put a version back on screen (an ordinary edit: it syncs to the cloud file and Ctrl+Z undoes it). */
export async function restoreVersion(id: string) {
  const key = historyKey();
  const list = await getVersion(key, id);
  if (!list) return false;
  const st = useCadStore.getState();
  if (!sameBuild(list, st.instances)) {
    await addVersion(key, st.instances, 'before-restore', 'Before restoring an older version');
    useCadStore.setState({ instances: list as PlacedInstance[], selection: [] });
  }
  await refreshVersions();
  st.toast(`Restored the version from ${new Date(useVersions.getState().list.find((v) => v.id === id)?.at ?? Date.now()).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} — Ctrl+Z undoes it`, 'ok');
  return true;
}

/** Open a version as a new project (the robot on screen is kept as it is). */
export async function openVersionAsCopy(id: string, name: string) {
  const list = await getVersion(historyKey(), id);
  if (!list) return false;
  await newProject(name);
  useCadStore.getState().setInstances(list);
  useCadStore.temporal.getState().clear();
  return true;
}

export const renameVersionHere = async (id: string, label: string) => {
  await renameVersion(historyKey(), id, label);
  await refreshVersions();
};
export const deleteVersionHere = async (id: string) => {
  await deleteVersion(historyKey(), id);
  await refreshVersions();
};
