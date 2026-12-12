import { create } from 'zustand';
import { temporal } from 'zundo';
import { Quaternion, Vector3 } from 'three';
import type { CatalogPart, PlacedInstance, Quat, Vec3 } from '../types/cad';
import { BUILTIN_CATALOG, LOCKNUT_SKU, shcsSku } from '../data/catalog';
import { peekVisual, tintVisual, type AssetSource } from '../services/assetLoader';
import { customPartMesh, saveCustomPart } from '../services/customParts';
import { type AssetConfig, loadAssetConfig } from '../config/assets';
import { q4, rotateAbout, toQuat, toVec3, v3, worldSnaps, type WorldSnap } from '../lib/snap';
import { CHAIN_KINDS, chainInstance, checkChain, isChainSku, isTreadSku, kindsFor, resolveChains, sprocketOf } from '../lib/chain';
import { toothInfo } from '../lib/drive/partInfo';
import { robotBounds } from '../lib/metrics';
import { heldBy } from '../lib/locks';
import { isShaft } from '../lib/drive/rig';
import { addToGroup, freshInnerIds, mergeGroups, removeFromGroup, selectionGroups, takeOutSubgroup, ungroupOneLevel } from '../lib/groups';
import { bindToShaft, boundAlong, constrainMoves, pruneBindings, refreshBindings, slideTo } from '../lib/shaftBind';

const shortName = (p: CatalogPart | undefined) => (p?.name ?? 'part').replace(/\s*\(.*$/, '');
import { DEFAULT_TUBING, holderDims, missingTubingParts, tubingPart, tubingSku, type TubingSpec } from '../lib/tubing';
import { isPlateSku, missingPlateParts, platePart, plateSku, type PlateSpec } from '../lib/plate/spec';
import { updatePlates } from '../lib/plate/state';
import { plateShapeIds, setPlateShape } from '../lib/plate/registry';
import { ZIPTIE_SKU, planZiptie, pruneTies, remapTies, tieInstance, tieCollider, type HoleRef } from '../lib/ziptie';
import { axisKey, planFasten, spreadPick, type FastenOptions, type FastenPlan, type ScrewSeg } from '../lib/fasten';

export type Theme = 'dark' | 'light';
export type Tool = 'select' | 'fasten' | 'chain' | 'tread' | 'tubing' | 'measure' | 'group' | 'shaft' | 'mate' | 'ziptie';
export type Modal = null | 'pattern' | 'offline' | 'versions' | 'plate' | 'repo' | 'help' | 'settings' | 'bom' | 'export' | 'upload' | 'share' | 'cloud' | 'projects' | 'test' | 'tubing' | 'group';

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'ok' | 'warn' | 'error';
}

export const uid = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      });

interface CadState {
  // ---- design (undo-tracked) ----
  instances: PlacedInstance[];
  // ---- catalog / assets ----
  catalog: Record<string, CatalogPart>;
  catalogOrder: string[];
  assetStatus: Record<string, AssetSource>;
  assetConfig: AssetConfig;
  visualVersion: number;
  // ---- interaction ----
  selection: string[];
  hovered: string | null;
  placingSku: string | null;
  /** Placing an assembly: its parts relative to its base (parts[0], which is `placingSku` and snaps like a part). */
  placingAssembly: { name: string; parts: PlacedInstance[] } | null;
  ghostRot: number; // steps of 45° about the mating axis
  ghostAnchor: number;
  snapEnabled: boolean;
  tool: Tool;
  /** Chain tool: which chain to draw, and the first sprocket picked. */
  chainSku: string;
  /** Tread tool: which tread to lay (null: the first that fits the sprockets / pulleys clicked). */
  treadSku: string | null;
  chainFirst: string | null;
  /** Tubing tool: the shaft clicked (and where), waiting for the tubing dialog. */
  tubingTarget: { instanceId: string; point: Vec3 } | null;
  /** Shaft tool: the shaft picked first (the next parts clicked go onto it). */
  shaftPick: string | null;
  /** Mate faces tool: the face picked on the part that moves (world mm). */
  mateFrom: { instanceId: string; point: Vec3; normal: Vec3 } | null;
  /** Last tubing settings (remembered in this browser). */
  tubingSpec: TubingSpec;
  /** Ziptie tool: the first hole picked (its part is the one pulled). */
  tiePick: { instanceId: string; snapId: string } | null;
  /** Plate sketch: the plate instance being edited (null: drawing a new one). */
  plateEdit: string | null;
  /** Bumped whenever a plate's bent shape changes (redraw). */
  plateVersion: number;
  /** Measure tool: two points (world mm); `active` is the one the arrows / arrow keys move. */
  measure: { a: Vec3 | null; b: Vec3 | null; active: 'a' | 'b' | null };
  gizmoMode: 'translate' | 'rotate';
  gridStep: number; // 0 = free
  angleStep: number; // degrees, 0 = free
  preview: Record<string, { position: Vec3; quaternion: Quat }> | null;
  // ---- overlays / ui ----
  showSizingCube: boolean;
  showCoG: boolean;
  theme: Theme;
  /** colour scheme: classic graphite + orange, or navy + orange */
  scheme: 'classic' | 'orange-blue';
  /** graphics: sharp (up to 2× pixels), balanced (1.5×), fast (1×, no smoothing) */
  quality: 'high' | 'balanced' | 'fast';
  modal: Modal;
  toasts: Toast[];
  lastSnapInfo: string | null;
  /** Time of the last successful autosave (null = failed / not yet). */
  savedAt: number | null;
  /** A larger build that was replaced by a much smaller one (restorable from the empty-scene panel). */
  backupBuild: { instances: PlacedInstance[]; savedAt: number } | null;

  setCatalog: (parts: CatalogPart[]) => void;
  updatePart: (sku: string, patch: Partial<CatalogPart>) => void;
  setAssetStatus: (sku: string, s: AssetSource) => void;
  bumpVisuals: () => void;
  setAssetConfig: (c: AssetConfig) => void;

  startPlacing: (sku: string | null) => void;
  addInstance: (i: Omit<PlacedInstance, 'instanceId' | 'hidden' | 'ghosted'> & Partial<PlacedInstance>) => string;
  addInstances: (list: PlacedInstance[]) => void;
  setInstances: (list: PlacedInstance[]) => void;
  updateTransforms: (map: Record<string, { position: Vec3; quaternion: Quat }>) => void;
  removeSelected: () => void;
  /** Shaft tool click: a shaft picks it (or takes the selected parts), a part goes onto the picked shaft / comes off. */
  shaftClick: (instanceId: string | null) => void;
  unbindSelected: () => void;
  /** Mate faces: move `from`'s part (its group / the selection) so its picked face sits flat on `to`'s face. */
  mateFaces: (from: { instanceId: string; point: Vec3; normal: Vec3 }, to: { point: Vec3; normal: Vec3 }) => void;
  /** Pattern tool: copy the selection `count - 1` more times, `spacing` mm apart along an axis. */
  patternSelected: (count: number, spacing: number, axis: PatternAxis) => number;
  /** Move a bound part to `along` mm on its shaft. */
  slideBound: (id: string, along: number) => void;
  duplicateSelected: () => void;
  select: (ids: string[], additive?: boolean) => void;
  selectAll: () => void;
  toggleHidden: () => void;
  unhideAll: () => void;
  /** Hide everything but the selection (again: show everything). */
  isolateSelected: () => void;
  /** Move the selection straight down / up so its lowest point is on the floor (Y = 0). */
  dropSelectedToFloor: () => void;
  /** Line the selection up with the first part picked: its min / centre / max along an axis (groups move whole). */
  alignSelected: (axis: 0 | 1 | 2, mode: 'min' | 'mid' | 'max') => void;
  toggleGhost: () => void;
  /** Group the selection (2+ parts) under a name; their relative positions stay locked. */
  groupSelected: (name?: string) => void;
  ungroupSelected: () => void;
  /** Add the selected parts / groups to an existing group without breaking it up. */
  addSelectionToGroup: (groupId: string) => void;
  /** Merge the selected groups (+ loose parts) into one; each keeps its identity inside it. */
  mergeSelectedGroups: (name?: string) => void;
  /** Take the selected part(s) out of their group (Alt+click picks one part of a group). */
  removeSelectedFromGroup: () => void;
  /** Take a group back out of the merged group it's in. */
  takeOutSubgroup: (groupId: string, subId: string) => void;
  renameGroup: (groupId: string, name: string) => void;
  /** Select every part of a group. */
  selectGroup: (groupId: string) => void;
  /** Select one part of a group without the rest of the group (Alt+click). */
  selectSingle: (id: string) => void;
  /** Put surgical tubing roller(s) on the shaft picked with the Tubing tool. */
  addTubing: (spec: TubingSpec, holders: number, spacing: number) => number;
  mirrorSelected: (axis: 'x' | 'z') => void;
  nudgeSelected: (mm: number) => void;
  rotateSelected: (deg: number) => void;
  /** Relative move (mm, world) and turn (deg about world X, Y, Z through the selection's centre), in that order. */
  transformSelectedBy: (move: Vec3, turnDeg: Vec3) => void;
  /** Colour a custom part (every copy of it; null = its own colours). Saved with the part (and its cloud copy). */
  setPartTint: (sku: string, tint: string | null) => Promise<void>;
  /** Show a colour on a custom part while it's being picked (not saved). */
  previewPartTint: (sku: string, tint: string) => void;
  fastenAt: (instanceId: string, snapId: string) => FastenPlan | null;
  fastenJoint: () => number;
  /** Chain tool click on a part: first sprocket, then the second (adds the chain). */
  chainClick: (instanceId: string | null) => void;
  /** Ziptie tool click on a hole: first the hole whose part is pulled, then the hole it's tied to. */
  ziptieClick: (instanceId: string | null, snapId: string | null) => void;
  /** Plate sketch done: place a new plate (null) or change an existing one's shape / settings. */
  applyPlate: (instanceId: string | null, spec: PlateSpec) => boolean;
  clearScene: () => void;

  set: (p: Partial<CadState>) => void;
  toast: (text: string, kind?: Toast['kind']) => void;
}

export type PatternAxis = 'x' | 'y' | 'z' | 'hole' | 'shaft';

/** Direction a pattern runs (world, unit), or null when that axis isn't available for this selection. */
export function patternDir(instances: PlacedInstance[], sel: PlacedInstance[], axis: PatternAxis): Vector3 | null {
  if (axis === 'x') return new Vector3(1, 0, 0);
  if (axis === 'y') return new Vector3(0, 1, 0);
  if (axis === 'z') return new Vector3(0, 0, 1);
  if (axis === 'hole') return sel[0]?.snapAxis ? v3(sel[0].snapAxis).normalize() : null;
  const b = sel.find((i) => i.bound);
  const sh = b && instances.find((i) => i.instanceId === b.bound!.shaft);
  return sh ? new Vector3(0, 1, 0).applyQuaternion(q4(sh.quaternion)).normalize() : null;
}

const idxCatalog = (parts: CatalogPart[]) => Object.fromEntries(parts.map((p) => [p.sku, p]));

/** "Group 3", or the next free "<base> N". */
export function nextGroupName(instances: PlacedInstance[], base = 'Group') {
  const used = new Set(instances.map((i) => i.groupName).filter(Boolean));
  for (let k = 1; ; k++) if (!used.has(`${base} ${k}`)) return `${base} ${k}`;
}

/** Tubing tool: the clicked part must be a shaft. */
export function tubingShaftOk(part: CatalogPart | undefined) {
  return !!part && isShaft(part);
}

/** The nyloc nut used by Smart Fasten: real goBILDA 2812 when present, else the procedural one. */
export function lockNutSku(catalog: Record<string, CatalogPart>) {
  return ['2812-0004-0007', '2810-0004-0001', LOCKNUT_SKU].find((s) => catalog[s]) ?? LOCKNUT_SKU;
}

function screwOrNut(sku: string) {
  return sku.startsWith('2800-') || sku.startsWith('2802-') || sku.startsWith('2812-') || sku.startsWith('2811-') || sku === LOCKNUT_SKU || sku === '2810-0004-0001';
}

export const useCadStore = create<CadState>()(
  temporal(
    (set, get) => ({
      instances: [],
      catalog: idxCatalog(BUILTIN_CATALOG),
      catalogOrder: BUILTIN_CATALOG.map((p) => p.sku),
      assetStatus: {},
      assetConfig: loadAssetConfig(),
      visualVersion: 0,
      selection: [],
      hovered: null,
      placingSku: null,
      placingAssembly: null,
      ghostRot: 0,
      ghostAnchor: 0,
      snapEnabled: true,
      tool: 'select',
      chainSku: CHAIN_KINDS[0].sku,
      treadSku: null,
      chainFirst: null,
      tubingTarget: null,
      shaftPick: null,
      mateFrom: null,
      tiePick: null,
      plateEdit: null,
      plateVersion: 0,
      tubingSpec: (() => {
        try {
          const t = JSON.parse(localStorage.getItem('ignite3d-tubing') ?? 'null');
          return t && typeof t.count === 'number' ? { ...DEFAULT_TUBING, ...t } : DEFAULT_TUBING;
        } catch {
          return DEFAULT_TUBING;
        }
      })(),
      measure: { a: null, b: null, active: null },
      gizmoMode: 'translate',
      gridStep: 8,
      angleStep: 45,
      preview: null,
      showSizingCube: false,
      showCoG: false,
      theme: (() => {
        try {
          const t = localStorage.getItem('ignite3d-theme');
          if (t === 'light' || t === 'dark') return t;
          return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
        } catch {
          return 'dark';
        }
      })(),
      scheme: (() => {
        try {
          return localStorage.getItem('ignite3d-scheme') === 'orange-blue' ? 'orange-blue' : 'classic';
        } catch {
          return 'classic';
        }
      })(),
      quality: (() => {
        try {
          const q = localStorage.getItem('ignite3d-quality');
          return q === 'fast' || q === 'balanced' ? q : 'high';
        } catch {
          return 'high';
        }
      })(),
      modal: null,
      toasts: [],
      lastSnapInfo: null,
      savedAt: null,
      backupBuild: null,

      setCatalog: (parts) =>
        set((st) => {
          // keep snap points that were already lazy-loaded
          const catalog = idxCatalog(parts.map((p) => (p.remoteSnaps && !p.snapPoints.length && st.catalog[p.sku]?.snapPoints.length ? { ...p, snapPoints: st.catalog[p.sku].snapPoints } : p)));
          // generated parts (surgical tubing rollers) live outside the catalogue files
          for (const p of Object.values(st.catalog)) if ((p.tubing || p.plate) && !catalog[p.sku]) catalog[p.sku] = p;
          return { catalog, catalogOrder: parts.map((p) => p.sku) };
        }),
      updatePart: (sku, patch) => set((st) => (st.catalog[sku] ? { catalog: { ...st.catalog, [sku]: { ...st.catalog[sku], ...patch } } } : {})),
      setAssetStatus: (sku, s) => set((st) => ({ assetStatus: { ...st.assetStatus, [sku]: s } })),
      bumpVisuals: () => set((st) => ({ visualVersion: st.visualVersion + 1 })),
      setAssetConfig: (c) => set({ assetConfig: c }),

      startPlacing: (sku) =>
        sku === ZIPTIE_SKU
          ? set({ placingSku: null, tool: 'ziptie', tiePick: null, selection: [] })
          : sku && isTreadSku(sku)
          ? set({ placingSku: null, tool: 'tread', treadSku: sku, chainFirst: null, selection: [] })
          : sku && isChainSku(sku)
          ? set({ placingSku: null, tool: 'chain', chainSku: sku, chainFirst: null, selection: [] })
          : set({ placingSku: sku, placingAssembly: null, ghostRot: 0, ghostAnchor: 0, tool: 'select', selection: sku ? [] : get().selection }),

      addInstance: (i) => {
        const inst: PlacedInstance = { hidden: false, ghosted: false, ...i, instanceId: i.instanceId ?? uid() };
        set((st) => ({ instances: [...st.instances, inst] }));
        return inst.instanceId;
      },
      addInstances: (list) => set((st) => ({ instances: [...st.instances, ...list] })),
      setInstances: (list) => set({ instances: list, selection: [] }),
      updateTransforms: (map0) =>
        set((st) => {
          const map = st.instances.some((i) => i.bound) ? constrainMoves(st.instances, st.catalog, map0) : map0;
          const moved = st.instances.map((i) => (map[i.instanceId] ? carrySnapFrame(i, map[i.instanceId]) : i));
          return { instances: refreshBindings(moved, new Set(Object.keys(map))) };
        }),
      removeSelected: () => {
        const sel = new Set(get().selection);
        if (!sel.size) return;
        set((st) => ({ instances: pruneTies(pruneBindings(st.instances.filter((i) => !sel.has(i.instanceId)))), selection: [] }));
      },
      shaftClick: (instanceId) => {
        const st = get();
        const inst = instanceId ? st.instances.find((i) => i.instanceId === instanceId) : undefined;
        const part = inst && st.catalog[inst.sku];
        if (!inst || !part) return st.toast('Shaft tool: click a shaft, then the parts to put on it (or select parts first, then click the shaft).', 'info');
        const byId = new Map(st.instances.map((i) => [i.instanceId, i]));
        const bindAll = (shaft: PlacedInstance, ids: string[]) => {
          const items = ids.filter((id) => id !== shaft.instanceId && byId.get(id) && byId.get(id)!.bound?.shaft !== shaft.instanceId && byId.get(shaft.instanceId)?.bound?.shaft !== id);
          if (!items.length) return 0;
          const set2 = new Set(items);
          set((s2) => ({ instances: s2.instances.map((i) => (set2.has(i.instanceId) ? bindToShaft(i, s2.catalog[i.sku], shaft, s2.catalog[shaft.sku]) : i)) }));
          return items.length;
        };
        if (isShaft(part)) {
          // parts already selected go straight onto it; otherwise it waits for clicks on parts
          const sel = st.selection.filter((id) => id !== inst.instanceId && !isShaft(st.catalog[byId.get(id)?.sku ?? ''] ?? part));
          const n = bindAll(inst, sel);
          set({ shaftPick: inst.instanceId, selection: [inst.instanceId] });
          return st.toast(n ? `Put ${n} part${n > 1 ? 's' : ''} on ${shortName(part)} — they ride with it; drag or [ ] to slide them along it` : `${shortName(part)} picked — now click the parts to put on it`, 'ok');
        }
        if (inst.bound) {
          // clicking a bound part again takes it off
          set((s2) => ({ instances: s2.instances.map((i) => (i.instanceId === inst.instanceId ? { ...i, bound: undefined } : i)) }));
          return st.toast(`${shortName(part)} is free of its shaft again`, 'info');
        }
        const shaft = st.shaftPick ? byId.get(st.shaftPick) : undefined;
        if (!shaft) {
          set({ selection: [...new Set([...st.selection, inst.instanceId])] });
          return st.toast(`${shortName(part)} selected — now click the shaft to put it on`, 'info');
        }
        bindAll(shaft, [inst.instanceId]);
        set({ selection: [inst.instanceId] });
        st.toast(`${shortName(part)} is on ${shortName(st.catalog[shaft.sku])} at ${boundAlong(get().instances.find((i) => i.instanceId === inst.instanceId)!).toFixed(1)} mm — it rides with the shaft; drag or [ ] to slide it`, 'ok');
      },
      patternSelected: (count, spacing, axis) => {
        const st = get();
        const src = st.instances.filter((i) => st.selection.includes(i.instanceId));
        const n = Math.max(2, Math.min(40, Math.round(count)));
        if (!src.length) return 0;
        const dir = patternDir(st.instances, src, axis);
        if (!dir) return 0;
        const added: PlacedInstance[] = [];
        for (let k = 1; k < n; k++) {
          const groupMap = new Map<string, string>();
          const idMap = new Map<string, string>();
          const copies = src.map((i) => {
            let groupId = i.groupId;
            if (groupId) {
              if (!groupMap.has(groupId)) groupMap.set(groupId, uid());
              groupId = groupMap.get(groupId);
            }
            const c: PlacedInstance = { ...i, instanceId: uid(), groupId, groupName: i.groupName ? `${i.groupName} ${k + 1}` : undefined, position: toVec3(v3(i.position).addScaledVector(dir, spacing * k)) };
            idMap.set(i.instanceId, c.instanceId);
            return c;
          });
          freshInnerIds(copies);
          // on a shaft: copies stay on that shaft (or on the copy of it)
          for (const c of copies) if (c.bound) c.bound = { ...c.bound, shaft: idMap.get(c.bound.shaft) ?? c.bound.shaft };
          added.push(...remapTies(copies, idMap));
        }
        const all = refreshBindings([...st.instances, ...added], new Set(added.filter((c) => c.bound).map((c) => c.instanceId)));
        set({ instances: all, selection: [...st.selection, ...added.map((a) => a.instanceId)] });
        st.toast(`Patterned ${src.length} part${src.length > 1 ? 's' : ''} × ${n}, ${spacing} mm apart`, 'ok');
        return added.length;
      },
      mateFaces: (from, to) => {
        const st = get();
        const fromInst = st.instances.find((i) => i.instanceId === from.instanceId);
        if (!fromInst) return;
        // what moves: the selection if the picked part is in it, else the part's group
        const ids = st.selection.includes(from.instanceId) ? new Set(st.selection) : new Set(st.instances.filter((i) => i.instanceId === from.instanceId || (fromInst.groupId && i.groupId === fromInst.groupId)).map((i) => i.instanceId));
        const n1 = v3(from.normal).normalize(), n2 = v3(to.normal).normalize();
        const q = new Quaternion().setFromUnitVectors(n1, n2.clone().negate());
        const p1 = v3(from.point), p2 = v3(to.point);
        const map: Record<string, { position: Vec3; quaternion: Quat }> = {};
        for (const i of st.instances) {
          if (!ids.has(i.instanceId)) continue;
          const pos = v3(i.position).sub(p1).applyQuaternion(q).add(p2);
          map[i.instanceId] = { position: toVec3(pos), quaternion: toQuat(q.clone().multiply(q4(i.quaternion)).normalize()) };
        }
        st.updateTransforms(map);
        // R / Shift+R / the Inspector's turn now spin it about the face normal, through the mated point
        set((s2) => ({ instances: s2.instances.map((i) => (ids.has(i.instanceId) ? { ...i, snapAxis: toVec3(n2), snapPivot: toVec3(p2) } : i)), selection: [...ids], mateFrom: null }));
        st.toast(`Mated ${ids.size} part${ids.size > 1 ? 's' : ''} face to face — R turns ${ids.size > 1 ? 'them' : 'it'} about that face (Shift+R 45°, or type an angle in the Inspector); Fasten / J once holes line up`, 'ok');
      },
      unbindSelected: () => {
        const sel = new Set(get().selection);
        set((st) => ({ instances: st.instances.map((i) => (sel.has(i.instanceId) && i.bound ? { ...i, bound: undefined } : i)) }));
      },
      slideBound: (id, along) => {
        const st = get();
        const m = slideTo(st.instances, st.catalog, id, along);
        if (m) st.updateTransforms(m);
      },
      duplicateSelected: () => {
        const sel = new Set(get().selection);
        if (!sel.size) return;
        const groupMap = new Map<string, string>();
        const copies = get()
          .instances.filter((i) => sel.has(i.instanceId))
          .map((i) => {
            let groupId = i.groupId;
            if (groupId) {
              if (!groupMap.has(groupId)) groupMap.set(groupId, uid());
              groupId = groupMap.get(groupId);
            }
            return { ...i, instanceId: uid(), groupId, groupName: i.groupName ? `${i.groupName} copy` : undefined, position: [i.position[0] + 48, i.position[1], i.position[2]] as Vec3 };
          });
        freshInnerIds(copies);
        // copies of parts on a shaft stay on the copy of that shaft (or come off, when the shaft wasn't copied)
        const srcIds = get().instances.filter((i) => sel.has(i.instanceId)).map((i) => i.instanceId);
        const idMap = new Map(srcIds.map((id, k) => [id, copies[k].instanceId]));
        for (const c of copies) if (c.bound) c.bound = idMap.has(c.bound.shaft) ? { ...c.bound, shaft: idMap.get(c.bound.shaft)! } : undefined;
        // zip ties come along when both of their parts were copied
        const kept = remapTies(copies, idMap);
        set((st) => ({ instances: [...st.instances, ...kept], selection: kept.map((c) => c.instanceId) }));
      },
      select: (ids, additive) => {
        const st = get();
        // expand to whole groups
        const groups = new Set(st.instances.filter((i) => ids.includes(i.instanceId) && i.groupId).map((i) => i.groupId));
        let expanded = st.instances.filter((i) => ids.includes(i.instanceId) || (i.groupId && groups.has(i.groupId))).map((i) => i.instanceId);
        // (live multiplayer: parts a teammate is holding stay theirs until they let go)
        const held = expanded.map(heldBy).find(Boolean);
        if (held) {
          expanded = expanded.filter((id) => !heldBy(id));
          st.toast(`${held.name} is working on ${expanded.length ? 'some of those parts' : 'that part'} right now`, 'info');
        }
        if (!additive) return set({ selection: expanded });
        const cur = new Set(st.selection);
        const allIn = expanded.every((id) => cur.has(id));
        expanded.forEach((id) => (allIn ? cur.delete(id) : cur.add(id)));
        set({ selection: [...cur] });
      },
      selectAll: () => set((st) => ({ selection: st.instances.filter((i) => !i.hidden && !heldBy(i.instanceId)).map((i) => i.instanceId) })),
      toggleHidden: () => {
        const sel = new Set(get().selection);
        if (!sel.size) return;
        set((st) => ({ instances: st.instances.map((i) => (sel.has(i.instanceId) ? { ...i, hidden: !i.hidden } : i)), selection: [] }));
      },
      unhideAll: () => set((st) => ({ instances: st.instances.map((i) => (i.hidden ? { ...i, hidden: false } : i)) })),
      isolateSelected: () => {
        const st = get();
        const sel = new Set(st.selection);
        const isolated = st.instances.some((i) => i.hidden) && st.instances.every((i) => i.hidden === !sel.has(i.instanceId));
        if (!sel.size || isolated) {
          set({ instances: st.instances.map((i) => (i.hidden ? { ...i, hidden: false } : i)) });
          return;
        }
        set({ instances: st.instances.map((i) => (sel.has(i.instanceId) === !i.hidden ? i : { ...i, hidden: !sel.has(i.instanceId) })) });
        st.toast('Showing only the selection — Isolate again (I) shows everything', 'info');
      },
      dropSelectedToFloor: () => {
        const st = get();
        const sel = st.instances.filter((i) => st.selection.includes(i.instanceId));
        if (!sel.length) return st.toast('Select the parts to drop to the floor first', 'info');
        const box = robotBounds(sel.map((i) => ({ ...i, hidden: false })), st.catalog);
        if (box.isEmpty() || Math.abs(box.min.y) < 1e-6) return;
        st.transformSelectedBy([0, -box.min.y, 0], [0, 0, 0]);
      },
      alignSelected: (axis, mode) => {
        const st = get();
        const order = st.selection.map((id) => st.instances.find((i) => i.instanceId === id)).filter(Boolean) as PlacedInstance[];
        if (order.length < 2) return st.toast('Align: select 2+ parts — the first one picked stays put', 'info');
        // units that move as one: the outermost group, else the part itself
        const unitOf = (i: PlacedInstance) => i.groupId ?? i.instanceId;
        const units = new Map<string, PlacedInstance[]>();
        for (const i of order) (units.get(unitOf(i)) ?? units.set(unitOf(i), []).get(unitOf(i))!).push(i);
        const ids = [...units.keys()];
        const val = (list: PlacedInstance[]) => {
          const b = robotBounds(list.map((i) => ({ ...i, hidden: false })), st.catalog);
          return mode === 'min' ? b.min.getComponent(axis) : mode === 'max' ? b.max.getComponent(axis) : (b.min.getComponent(axis) + b.max.getComponent(axis)) / 2;
        };
        const ref = val(units.get(ids[0])!);
        const map: Record<string, { position: Vec3; quaternion: Quat }> = {};
        for (const id of ids.slice(1)) {
          const list = units.get(id)!;
          const d = ref - val(list);
          // (a whole group moves, even the parts of it that aren't selected)
          const members = list[0].groupId ? st.instances.filter((i) => i.groupId === list[0].groupId) : list;
          for (const i of members) {
            const p = [...i.position] as Vec3;
            p[axis] += d;
            map[i.instanceId] = { position: p, quaternion: i.quaternion };
          }
        }
        st.updateTransforms(map);
      },
      toggleGhost: () => {
        const sel = new Set(get().selection);
        if (!sel.size) return;
        const anyOff = get().instances.some((i) => sel.has(i.instanceId) && !i.ghosted);
        set((st) => ({ instances: st.instances.map((i) => (sel.has(i.instanceId) ? { ...i, ghosted: anyOff } : i)) }));
      },
      groupSelected: (name) => {
        const st = get();
        const sel = new Set(st.selection);
        if (sel.size < 2) return st.toast('Select 2+ parts to group (drag a box with the Group tool, or Shift-drag)', 'warn');
        const g = uid();
        const label = (name ?? '').trim() || nextGroupName(st.instances);
        // a part is in one group at a time: say which groups gave parts up
        const from = [...new Set(st.instances.filter((i) => sel.has(i.instanceId) && i.groupId).map((i) => i.groupName || 'Group'))];
        set((s2) => ({ instances: s2.instances.map((i) => (sel.has(i.instanceId) ? { ...i, groupId: g, groupName: label, innerGroups: undefined } : i)), lastSnapInfo: null }));
        st.toast(`Grouped ${sel.size} parts as “${label}” — they move together${from.length ? ` (taken from ${from.map((f) => `“${f}”`).join(', ')})` : ''}`, 'ok');
      },
      ungroupSelected: () => {
        // one level: a merged group falls back into the groups it was made of
        set((st) => ({ instances: ungroupOneLevel(st.instances, st.selection) }));
      },
      addSelectionToGroup: (groupId) => {
        const st = get();
        const g = st.instances.find((i) => i.groupId === groupId);
        if (!g) return;
        const n = st.selection.filter((id) => st.instances.find((i) => i.instanceId === id)?.groupId !== groupId).length;
        set({ instances: addToGroup(st.instances, st.selection, groupId), lastSnapInfo: null });
        st.toast(`Added ${n} part${n === 1 ? '' : 's'} to “${g.groupName || 'Group'}”`, 'ok');
      },
      mergeSelectedGroups: (name) => {
        const st = get();
        const { whole } = selectionGroups(st.instances, st.selection);
        const label = (name ?? '').trim() || whole.map((g) => g.name).join(' + ') || nextGroupName(st.instances);
        const r = mergeGroups(st.instances, st.selection, label);
        set({ instances: r.instances, lastSnapInfo: null });
        st.toast(`Merged ${whole.length} groups into “${label}” — each one is kept inside it (take one out from the Groups list)`, 'ok');
      },
      removeSelectedFromGroup: () => {
        const st = get();
        const n = st.instances.filter((i) => st.selection.includes(i.instanceId) && i.groupId).length;
        set({ instances: removeFromGroup(st.instances, st.selection) });
        st.toast(`Took ${n} part${n === 1 ? '' : 's'} out of the group — the rest stays grouped`, 'ok');
      },
      takeOutSubgroup: (groupId, subId) => {
        const st = get();
        const g = st.instances.find((i) => i.groupId === groupId && i.innerGroups?.some((x) => x.id === subId))?.innerGroups?.find((x) => x.id === subId);
        set({ instances: takeOutSubgroup(st.instances, groupId, subId) });
        if (g) st.toast(`“${g.name}” is its own group again`, 'ok');
      },
      renameGroup: (groupId, name) => {
        const label = name.trim();
        if (!label) return;
        set((st) => ({ instances: st.instances.map((i) => (i.groupId === groupId ? { ...i, groupName: label } : i)) }));
      },
      selectGroup: (groupId) => set((st) => ({ selection: st.instances.filter((i) => i.groupId === groupId && !i.hidden).map((i) => i.instanceId) })),
      selectSingle: (id) => {
        const h = heldBy(id);
        if (h) return get().toast(`${h.name} is working on that part right now`, 'info');
        set({ selection: [id] });
      },
      addTubing: (spec, holders, spacing) => {
        const st = get();
        const t = st.tubingTarget;
        const shaft = t && st.instances.find((i) => i.instanceId === t.instanceId);
        const sp = shaft && st.catalog[shaft.sku];
        if (!t || !shaft || !sp) return 0;
        const sku = tubingSku(spec);
        const part = st.catalog[sku] ?? tubingPart(sku);
        if (!part) return 0;
        const d = holderDims(spec);
        // shafts are canonical along Y; slide the holders along it, centred on the click, kept on the shaft
        const q = q4(shaft.quaternion);
        const axis = new Vector3(0, 1, 0).applyQuaternion(q).normalize();
        const o = v3(shaft.position);
        const lo = sp.bounds?.[0][1] ?? -40, hi = sp.bounds?.[1][1] ?? 40;
        const n = Math.max(1, Math.min(8, Math.round(holders)));
        const pitch = Math.max(d.w, spacing);
        const span = (n - 1) * pitch;
        let c = v3(t.point).sub(o).dot(axis);
        c = Math.min(Math.max(c, lo + d.w / 2 + span / 2), hi - d.w / 2 - span / 2);
        if (span + d.w > hi - lo) c = (lo + hi) / 2;
        const base = new Quaternion().setFromUnitVectors(new Vector3(1, 0, 0), axis);
        const groupId = n > 1 ? uid() : undefined;
        const added: PlacedInstance[] = [];
        for (let k = 0; k < n; k++) {
          const at = c - span / 2 + k * pitch;
          // neighbours staggered by half a tube spacing so the tubes don't line up in rows
          const spin = new Quaternion().setFromAxisAngle(axis, k % 2 ? Math.PI / spec.count : 0);
          const pos = o.clone().addScaledVector(axis, Math.round(at * 2) / 2);
          added.push({
            instanceId: uid(),
            sku,
            position: toVec3(pos),
            quaternion: toQuat(spin.multiply(base)),
            hidden: false,
            ghosted: false,
            snapAxis: toVec3(axis),
            snapPivot: toVec3(pos),
            groupId,
            groupName: groupId ? nextGroupName(st.instances, 'Tubing roller') : undefined,
            // the rollers ride on their shaft (Shaft tool binding)
            bound: { shaft: shaft.instanceId, p: [0, 0, 0], q: [0, 0, 0, 1] },
          });
        }
        set((s2) => ({
          catalog: s2.catalog[sku] ? s2.catalog : { ...s2.catalog, [sku]: part },
          instances: refreshBindings([...s2.instances, ...added], new Set(added.map((a) => a.instanceId))),
          selection: added.map((a) => a.instanceId),
          tubingTarget: null,
          tubingSpec: spec,
          tool: 'select',
        }));
        try {
          localStorage.setItem('ignite3d-tubing', JSON.stringify(spec));
        } catch {
          /* private mode */
        }
        st.toast(`Added ${n} tubing roller${n > 1 ? 's' : ''}: ${spec.count} × ${spec.length} mm pieces each (${n * spec.count * spec.length} mm of tubing). [ ] slides it on the shaft.`, 'ok');
        return n;
      },
      mirrorSelected: (axis) => {
        const st = get();
        const sel = new Set(st.selection);
        if (!sel.size) return st.toast('Select parts to mirror', 'warn');
        const groupMap = new Map<string, string>();
        const copies = st.instances
          .filter((i) => sel.has(i.instanceId))
          .map((i) => {
            const [x, y, z] = i.position;
            const [qx, qy, qz, qw] = i.quaternion;
            const position: Vec3 = axis === 'x' ? [-x, y, z] : [x, y, -z];
            const quaternion: Quat = axis === 'x' ? [qx, -qy, -qz, qw] : [-qx, -qy, qz, qw];
            const mirrorSku = st.catalog[i.sku]?.mirrorSku;
            let groupId = i.groupId;
            if (groupId) {
              if (!groupMap.has(groupId)) groupMap.set(groupId, uid());
              groupId = groupMap.get(groupId);
            }
            return {
              ...i,
              instanceId: uid(),
              sku: mirrorSku && st.catalog[mirrorSku] ? mirrorSku : i.sku,
              position,
              quaternion,
              groupId,
              groupName: i.groupName ? `${i.groupName} (mirror)` : undefined,
              snapAxis: undefined,
              snapPivot: undefined,
            };
          });
        freshInnerIds(copies);
        // a mirrored part stays on the mirror of its shaft
        const srcSel = st.instances.filter((i) => sel.has(i.instanceId));
        const idMap = new Map(srcSel.map((i, k) => [i.instanceId, copies[k].instanceId]));
        for (const c of copies) if (c.bound) c.bound = idMap.has(c.bound.shaft) ? { ...c.bound, shaft: idMap.get(c.bound.shaft)! } : undefined;
        const all = refreshBindings([...st.instances, ...copies], new Set(copies.filter((c) => c.bound).map((c) => c.instanceId)));
        set({ instances: all, selection: copies.map((c) => c.instanceId) });
        st.toast(`Mirrored ${copies.length} part${copies.length > 1 ? 's' : ''} across the ${axis === 'x' ? 'YZ (left/right)' : 'XY (front/back)'} plane`, 'ok');
      },
      nudgeSelected: (mm) => {
        const st = get();
        const sel = st.instances.filter((i) => st.selection.includes(i.instanceId));
        if (!sel.length) return;
        // a part on a shaft slides along the shaft
        const sh = sel[0].bound && st.instances.find((i) => i.instanceId === sel[0].bound!.shaft);
        const axis = sh ? new Vector3(0, 1, 0).applyQuaternion(q4(sh.quaternion)).normalize() : v3(sel[0].snapAxis ?? [0, 1, 0]).normalize();
        const map: Record<string, { position: Vec3; quaternion: Quat }> = {};
        for (const i of sel) map[i.instanceId] = { position: toVec3(v3(i.position).addScaledVector(axis, mm)), quaternion: i.quaternion };
        st.updateTransforms(map);
        const after = sh && get().instances.find((i) => i.instanceId === sel[0].instanceId);
        st.set({ lastSnapInfo: after?.bound ? `Slid to ${boundAlong(after).toFixed(1)} mm along the shaft` : `Slid ${mm > 0 ? '+' : ''}${mm} mm along ${sel[0].snapAxis ? 'mated hole axis' : 'world Y'}` });
      },
      rotateSelected: (deg) => {
        const st = get();
        const sel = st.instances.filter((i) => st.selection.includes(i.instanceId));
        if (!sel.length) return;
        const axis = v3(sel[0].snapAxis ?? [0, 1, 0]);
        const pivot = sel[0].snapPivot
          ? v3(sel[0].snapPivot)
          : sel.reduce((a, i) => a.add(v3(i.position)), new Vector3()).multiplyScalar(1 / sel.length);
        const map: Record<string, { position: Vec3; quaternion: Quat }> = {};
        for (const i of sel) map[i.instanceId] = rotateAbout(i, axis, pivot, (deg * Math.PI) / 180);
        st.updateTransforms(map);
      },

      previewPartTint: (sku, tint) => {
        const v = peekVisual(sku);
        if (!v) return;
        tintVisual(v, tint);
        get().bumpVisuals();
      },
      setPartTint: async (sku, tint) => {
        const st = get();
        const part = st.catalog[sku];
        if (!part?.isCustom) return;
        const next: CatalogPart = { ...part, tint: tint ?? undefined };
        set((s2) => ({ catalog: { ...s2.catalog, [sku]: next } }));
        const v = peekVisual(sku);
        if (v) tintVisual(v, tint);
        get().bumpVisuals();
        const glb = await customPartMesh(sku);
        if (glb) await saveCustomPart(next, glb);
      },

      transformSelectedBy: (move, turnDeg) => {
        const st = get();
        const sel = st.instances.filter((i) => st.selection.includes(i.instanceId));
        if (!sel.length) return;
        const map: Record<string, { position: Vec3; quaternion: Quat }> = {};
        for (const i of sel) map[i.instanceId] = { position: [i.position[0] + move[0], i.position[1] + move[1], i.position[2] + move[2]], quaternion: i.quaternion };
        const pivot = sel.reduce((a, i) => a.add(v3(map[i.instanceId].position)), new Vector3()).multiplyScalar(1 / sel.length);
        ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]).forEach((ax, k) => {
          if (!turnDeg[k]) return;
          for (const i of sel) map[i.instanceId] = rotateAbout({ ...i, ...map[i.instanceId] }, v3(ax), pivot, (turnDeg[k] * Math.PI) / 180);
        });
        st.updateTransforms(map);
      },

      fastenAt: (instanceId, snapId) => {
        const st = get();
        const res = planFastenAt(st.instances, st.catalog, instanceId, snapId);
        if (!res.ok) {
          st.toast(res.reason, 'warn');
          return null;
        }
        const plan = res;
        const added = instancesForPlan(plan, st.catalog);
        st.addInstances(added);
        st.toast(
          `M4×${plan.screwLength} SHCS${plan.nut ? ' + locknut' : ' into threads'} · grip ${plan.grip.toFixed(1)} mm through ${plan.layers.length} layers${plan.warning ? ' — ' + plan.warning : ''}`,
          plan.warning ? 'warn' : 'ok',
        );
        return plan;
      },

      fastenJoint: () => {
        const st = get();
        const sel = new Set(st.selection);
        const res = planJointFasteners(st.instances, st.catalog, sel.size ? sel : null);
        if (res.reason) {
          st.toast(res.reason, 'warn');
          return 0;
        }
        st.addInstances(res.added);
        const screws = res.added.filter((a) => a.sku.startsWith('2800')).length;
        st.toast(`Fastened ${res.joints} joint${res.joints > 1 ? 's' : ''} with ${screws} screws (up to 4 per joint)`, 'ok');
        return screws;
      },

      chainClick: (instanceId) => {
        const st = get();
        const treads = st.tool === 'tread';
        const what = treads ? 'tread' : 'chain';
        const inst = instanceId ? st.instances.find((i) => i.instanceId === instanceId) : undefined;
        const sp = inst ? sprocketOf(inst, st.catalog[inst.sku]) : null;
        const fits = sp ? kindsFor(sp, treads) : [];
        if (!sp || !fits.length) {
          st.toast(
            treads
              ? 'Treads go on 24 mm track sprockets (goBILDA 2400 Series tracks) or timing-belt pulleys (HTD / GT2 belts).'
              : toothInfo(st.catalog[inst?.sku ?? ''] ?? ({ name: '' } as CatalogPart))
                ? 'Chain goes on 8 mm pitch sprockets — for track sprockets / pulleys use the Tread tool.'
                : 'Click a sprocket (8 mm pitch).',
            'info',
          );
          return;
        }
        if (!st.chainFirst || st.chainFirst === instanceId) {
          set({ chainFirst: st.chainFirst === instanceId ? null : instanceId, selection: st.chainFirst === instanceId ? [] : [instanceId!] });
          return;
        }
        const first = st.instances.find((i) => i.instanceId === st.chainFirst);
        const a = first ? sprocketOf(first, st.catalog[first.sku]) : null;
        if (!a) {
          set({ chainFirst: instanceId, selection: [instanceId!] });
          return;
        }
        const chk = checkChain(a, sp);
        if (!chk.ok) {
          st.toast(chk.reason!, 'warn');
          return;
        }
        const dup = resolveChains(st.instances, st.catalog).some((r) => r.resolved && new Set([r.resolved.a.inst.instanceId, r.resolved.b.inst.instanceId, a.inst.instanceId, sp.inst.instanceId]).size === 2);
        if (dup) {
          st.toast(`Those already have a chain or tread.`, 'info');
          set({ chainFirst: null, selection: [] });
          return;
        }
        // the chosen kind if it fits, else the first that does
        const want = treads ? st.treadSku : st.chainSku;
        const kind = fits.find((k) => k.sku === want) ?? fits[0];
        const c = chainInstance(a, sp, kind.sku, uid());
        set((s2) => ({ instances: [...s2.instances, c], chainFirst: null, selection: [c.instanceId] }));
        const slack = chk.slack!;
        const loose = slack > kind.pitch * 0.6;
        const unit = kind.on === 'pulley' ? 'teeth' : 'links';
        st.toast(
          `${treads ? kind.name.replace(/ - \d+ Pack|, per meter|\(.*?\)/g, '').trim() : kind.name.includes('Steel') ? 'Steel chain' : 'Plastic chain'}: ${chk.links} ${unit} (${chk.links! * kind.pitch} mm)${loose ? ` · ${slack.toFixed(1)} mm slack — add a tensioner or move a ${a.kind === 'pulley' ? 'pulley' : 'sprocket'}` : ' · good tension'}`,
          loose ? 'warn' : 'ok',
        );
        void what;
      },

      ziptieClick: (instanceId, snapId) => {
        const st = get();
        if (!instanceId || !snapId) return st.toast('Ziptie: click a hole (any kind) on the part to pull, then the hole to tie it to.', 'info');
        const pick = st.tiePick;
        if (!pick || (pick.instanceId === instanceId && pick.snapId === snapId)) {
          set({ tiePick: pick ? null : { instanceId, snapId }, selection: pick ? [] : [instanceId] });
          if (!pick) st.toast('Now click the hole to tie it to', 'info');
          return;
        }
        const a: HoleRef = [pick.instanceId, pick.snapId], b: HoleRef = [instanceId, snapId];
        const coll = tieCollider(st.instances, st.catalog);
        let plan = planZiptie(st.instances, st.catalog, a, b, coll);
        // the tie pulls both ways: when the first part is screwed down, the other one comes instead
        if (plan.ok && plan.mode === 'fixed') {
          const back = planZiptie(st.instances, st.catalog, b, a, coll);
          if (back.ok && back.mode !== 'fixed') plan = back;
        }
        if (!plan.ok) {
          set({ tiePick: null });
          return st.toast(plan.reason ?? 'Can’t tie those.', 'warn');
        }
        const pa = st.instances.find((i) => i.instanceId === a[0])!;
        const pb = st.instances.find((i) => i.instanceId === b[0])!;
        const at = v3(pa.position).add(v3(pb.position)).multiplyScalar(0.5);
        const tie = tieInstance(uid(), a, b, at);
        if (Object.keys(plan.moves).length) st.updateTransforms(plan.moves);
        set((s2) => ({ instances: [...s2.instances, tie], tiePick: null, selection: [tie.instanceId] }));
        const gap = plan.gaps[plan.gaps.length - 1] ?? 0;
        const name = (id: string) => shortName(st.catalog[st.instances.find((i) => i.instanceId === id)?.sku ?? '']);
        const moved = Object.keys(plan.moves).length;
        const msg =
          plan.mode === 'bends'
            ? `Zip tied — the ${name(a[0])} bends toward it (as far as the strap can pull)`
            : plan.mode === 'fixed'
              ? `Zip tied taut — both parts are screwed down, so neither moves${gap > 0.5 ? ` (${gap.toFixed(1)} mm apart)` : ''}`
              : `Zip tied — ${moved > 1 ? `${name(plan.moves[a[0]] ? a[0] : b[0])} (+${moved - 1})` : name(plan.moves[a[0]] ? a[0] : b[0])} ${plan.mode === 'hinge' ? 'swung about its screw' : 'pulled over'}${plan.stoppedAt < 0.999 ? ', stopping where it would hit another part' : ''}`;
        st.toast(gap > 28 ? `${msg} · ${gap.toFixed(0)} mm is too far for one 100 mm zip tie` : msg, gap > 28 || (plan.mode === 'fixed' && gap > 2) ? 'warn' : 'ok');
      },

      applyPlate: (instanceId, spec) => {
        const st = get();
        const sku = plateSku(spec);
        const part = st.catalog[sku] ?? platePart(sku);
        if (!part) return false;
        if (!st.catalog[sku]) set((s2) => ({ catalog: { ...s2.catalog, [sku]: part } }));
        if (!instanceId) {
          get().startPlacing(sku);
          get().toast('Plate ready — click to place it (it snaps to holes like any part)', 'ok');
          return true;
        }
        set((s2) => ({ instances: s2.instances.map((i) => (i.instanceId === instanceId ? { ...i, sku } : i)) }));
        return true;
      },

      clearScene: () => set({ instances: [], selection: [] }),
      set: (p) => set(p),
      toast: (text, kind = 'info') => {
        const id = Date.now() + Math.random();
        set((st) => ({ toasts: [...st.toasts.slice(-3), { id, text, kind }] }));
        setTimeout(() => set((st) => ({ toasts: st.toasts.filter((t) => t.id !== id) })), kind === 'error' ? 7000 : 4200);
      },
    }),
    {
      partialize: (s) => ({ instances: s.instances }),
      equality: (a, b) => a.instances === b.instances,
      limit: 300,
    },
  ),
);

useCadStore.subscribe((s, p) => {
  // leaving a tool drops its half-done state
  if (s.tool !== p.tool) {
    if (p.tool === 'measure' && (s.measure.a || s.measure.b)) useCadStore.setState({ measure: { a: null, b: null, active: null } });
    if (p.tool === 'tubing' && s.tubingTarget && s.modal !== 'tubing') useCadStore.setState({ tubingTarget: null });
    if (p.tool === 'shaft' && s.shaftPick) useCadStore.setState({ shaftPick: null });
    if (p.tool === 'mate' && s.mateFrom) useCadStore.setState({ mateFrom: null });
    if (p.tool === 'ziptie' && s.tiePick) useCadStore.setState({ tiePick: null });
  }
  if (s.instances === p.instances && s.catalog === p.catalog) return;
  const missing = missingTubingParts(
    s.instances.map((i) => i.sku),
    s.catalog,
  );
  missing.push(...missingPlateParts(s.instances.map((i) => i.sku), s.catalog));
  if (missing.length) return useCadStore.setState({ catalog: { ...s.catalog, ...Object.fromEntries(missing.map((m) => [m.sku, m])) } });
  // bend the plates (solved again only when what holds them changed)
  let changed = false;
  if (s.instances.some((i) => isPlateSku(i.sku)) || plateShapeIds().length) {
    const live = new Set(s.instances.map((i) => i.instanceId));
    for (const id of plateShapeIds())
      if (!live.has(id)) {
        setPlateShape(id, null);
        changed = true;
      }
    changed = updatePlates(s.instances, s.catalog) || changed;
  }
  if (changed) useCadStore.setState({ plateVersion: useCadStore.getState().plateVersion + 1 });
});

/** Move an instance and carry its mated hole axis/pivot along, so R and [ ] keep working about the right axis. */
function carrySnapFrame(i: PlacedInstance, t: { position: Vec3; quaternion: Quat }): PlacedInstance {
  const out: PlacedInstance = { ...i, ...t };
  if (!i.snapAxis && !i.snapPivot) return out;
  const dq = q4(t.quaternion).multiply(q4(i.quaternion).invert());
  if (i.snapAxis) out.snapAxis = toVec3(v3(i.snapAxis).applyQuaternion(dq).normalize());
  if (i.snapPivot) out.snapPivot = toVec3(v3(i.snapPivot).sub(v3(i.position)).applyQuaternion(dq).add(v3(t.position)));
  return out;
}

/** Plan a screw at one hole face of a placed part (no side effects). Also rejects axes that already have a screw. */
export function planFastenAt(
  instances: PlacedInstance[],
  catalog: Record<string, CatalogPart>,
  instanceId: string,
  snapId: string,
): FastenPlan | { ok: false; reason: string } {
  const inst = instances.find((i) => i.instanceId === instanceId);
  const part = inst && catalog[inst.sku];
  if (!inst || !part) return { ok: false, reason: 'Part not found.' };
  const clicked = worldSnaps(inst, part).find((s) => s.snap.id === snapId);
  if (!clicked) return { ok: false, reason: 'Hole not found.' };
  const all = allWorldSnaps(instances.filter((i) => !isFastener(i.sku)), catalog, clicked.pos, 80);
  const plan = planFasten(clicked, all, { ...fastenOptions(catalog), screws: screwSegments(instances) });
  if (!plan.ok) return plan;
  if (!catalog[shcsSku(plan.screwLength)]) return { ok: false, reason: `M4×${plan.screwLength} screw is not in the catalogue.` };
  if (existingScrewAxes(instances, catalog).has(axisKey(plan.head, plan.dir))) return { ok: false, reason: 'That hole already has a screw.' };
  return plan;
}

/** Socket-head screws, nuts — hardware that Smart Fasten places by itself. */
export const isScrewSku = (sku: string) => /^280[02]-/.test(sku);
export const isFastener = (sku: string) => screwOrNut(sku);

export function allWorldSnaps(instances: PlacedInstance[], catalog: Record<string, CatalogPart>, near?: Vector3, radius = Infinity) {
  const out: WorldSnap[] = [];
  for (const i of instances) {
    if (i.hidden) continue;
    const part = catalog[i.sku];
    if (!part) continue;
    if (near && v3(i.position).distanceTo(near) > radius + maxExtent(part)) continue;
    out.push(...worldSnaps(i, part));
  }
  return out;
}

const maxExtent = (p: CatalogPart) => {
  const d = p.dimensions ?? [100, 100, 100];
  return Math.hypot(d[0], d[1], d[2]);
};

/** Shank segments of the socket-head screws already placed (for crossing-hole length limits). */
export function screwSegments(instances: PlacedInstance[]): ScrewSeg[] {
  const out: ScrewSeg[] = [];
  for (const i of instances) {
    const m = /^280[02]-\d{4}-(\d{4})$/.exec(i.sku);
    if (!m || i.hidden) continue;
    out.push({ o: v3(i.position), d: new Vector3(0, -1, 0).applyQuaternion(q4(i.quaternion)).normalize(), len: Number(m[1]) });
  }
  return out;
}

function existingScrewAxes(instances: PlacedInstance[], _catalog: Record<string, CatalogPart>) {
  const keys = new Set<string>();
  for (const i of instances) {
    if (!i.sku.startsWith('2800-') && !i.sku.startsWith('2802-')) continue;
    const dir = new Vector3(0, -1, 0).applyQuaternion(q4(i.quaternion));
    keys.add(axisKey(v3(i.position), dir));
  }
  return keys;
}

function instancesForPlan(plan: FastenPlan, catalog: Record<string, CatalogPart>): PlacedInstance[] {
  const out: PlacedInstance[] = [];
  const sku = shcsSku(plan.screwLength);
  if (!catalog[sku]) return out;
  out.push({
    instanceId: uid(),
    sku,
    position: plan.screw.position,
    quaternion: plan.screw.quaternion,
    hidden: false,
    ghosted: false,
    snapAxis: toVec3(plan.dir),
    snapPivot: plan.screw.position,
  });
  if (plan.nut)
    out.push({
      instanceId: uid(),
      sku: lockNutSku(catalog),
      position: plan.nut.position,
      quaternion: plan.nut.quaternion,
      hidden: false,
      ghosted: false,
      snapAxis: toVec3(plan.dir),
    });
  return out;
}

export const undo = () => useCadStore.temporal.getState().undo();
export const redo = () => useCadStore.temporal.getState().redo();


/**
 * Find every pair of touching parts with coaxial M4 holes and plan up to `perJoint`
 * well-spread screws for each joint (skipping axes that already have a screw).
 */
export function planJointFasteners(instances: PlacedInstance[], catalog: Record<string, CatalogPart>, focus: Set<string> | null, perJoint = 4) {
  const pool = instances.filter((i) => !i.hidden && !screwOrNut(i.sku) && catalog[i.sku]);
  const focusList = focus ? pool.filter((i) => focus.has(i.instanceId)) : pool;
  if (!focusList.length) return { added: [] as PlacedInstance[], joints: 0, reason: 'Nothing to fasten — place some parts first.' };
  const allSnaps = pool.flatMap((i) => worldSnaps(i, catalog[i.sku]));
  const fastenable = (s: WorldSnap) => (s.snap.type === 'm4_hole' || s.snap.type === 'hub_pattern_16mm') && !s.snap.male;
  const hash = new Map<string, WorldSnap[]>();
  const hk = (p: Vector3) => `${Math.round(p.x)},${Math.round(p.y)},${Math.round(p.z)}`;
  for (const s of allSnaps) {
    if (!fastenable(s)) continue;
    const k = hk(s.pos);
    const list = hash.get(k);
    if (list) list.push(s);
    else hash.set(k, [s]);
  }
  const focusIds = new Set(focusList.map((i) => i.instanceId));
  const existing = existingScrewAxes(instances, catalog);
  const fopts = { ...fastenOptions(catalog), screws: screwSegments(instances) };
  const byJoint = new Map<string, FastenPlan[]>();
  const existingInJoint = new Map<string, Vector3[]>();
  const seenAxes = new Set<string>();
  for (const s of allSnaps) {
    if (!fastenable(s) || !focusIds.has(s.instanceId)) continue;
    // a hole face on another part looking back at this one: flush, or a hair off (drawn touching, not exactly snapped)
    const mates: WorldSnap[] = [];
    const [cx, cy, cz] = [Math.round(s.pos.x), Math.round(s.pos.y), Math.round(s.pos.z)];
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++)
          for (const o of hash.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) {
            if (o.instanceId === s.instanceId || o.normal.dot(s.normal) > -0.999) continue;
            const off = o.pos.clone().sub(s.pos);
            const along = off.dot(s.normal);
            if (Math.abs(along) < 0.8 && off.addScaledVector(s.normal, -along).length() < 0.5) mates.push(o);
          }
    if (!mates.length) continue;
    const plan = planFasten(s, allSnaps, fopts);
    if (!plan.ok) continue;
    const key = axisKey(plan.head, plan.dir);
    if (seenAxes.has(key)) continue;
    seenAxes.add(key);
    const jointKey = [...new Set(plan.layers.map((l) => l.instanceId))].sort().join('|');
    if (existing.has(key)) {
      // already screwed: counts toward this joint's quota and seeds the spread
      const seeds = existingInJoint.get(jointKey);
      if (seeds) seeds.push(plan.head);
      else existingInJoint.set(jointKey, [plan.head]);
      continue;
    }
    const list = byJoint.get(jointKey);
    if (list) list.push(plan);
    else byJoint.set(jointKey, [plan]);
  }
  const added: PlacedInstance[] = [];
  for (const [jk, plans] of byJoint) {
    const seeds = existingInJoint.get(jk) ?? [];
    for (const p of spreadPick(plans, (x) => x.head, perJoint - seeds.length, seeds)) added.push(...instancesForPlan(p, catalog));
  }
  const reason = added.length ? undefined : existing.size ? 'Every joint already has its screws.' : 'No aligned M4 holes between touching parts.';
  return { added, joints: [...byJoint.keys()].filter((k) => (existingInJoint.get(k)?.length ?? 0) < perJoint).length, reason };
}

/** Screw lengths and nut height available in the current catalogue (real goBILDA when loaded). */
export function fastenOptions(catalog: Record<string, CatalogPart>): FastenOptions {
  const lengths = Object.keys(catalog)
    .filter((k) => /^2800-0004-\d{4}$/.test(k))
    .map((k) => Number(k.slice(-4)))
    .filter((L) => L >= 6)
    .sort((a, b) => a - b);
  const nut = catalog[lockNutSku(catalog)];
  return { lengths: lengths.length ? lengths : undefined, nutHeight: nut?.dimensions ? nut.dimensions[1] : undefined, nameOf: (sku) => catalog[sku]?.name };
}
