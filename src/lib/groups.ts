// Group editing without breaking groups up: add parts to a group, merge groups (each keeps its identity inside the
// merged one), take one part out of a group, take one group back out of a merged group.
// A part's `groupId` / `groupName` is its outermost group (what selects and moves together); `innerGroups` lists the
// groups it was in before they were merged, outermost first.
import type { PlacedInstance } from '../types/cad';

export interface GroupRef {
  id: string;
  name: string;
}
const ref = (i: PlacedInstance): GroupRef | null => (i.groupId ? { id: i.groupId, name: i.groupName || 'Group' } : null);
const uid = () => Math.random().toString(36).slice(2, 10);

/** The groups a selection covers: whole groups, groups only partly selected, and parts in no group. */
export function selectionGroups(instances: PlacedInstance[], selection: string[]) {
  const sel = new Set(selection);
  const all = new Map<string, { ref: GroupRef; total: number; picked: number }>();
  for (const i of instances) {
    const r = ref(i);
    if (!r) continue;
    const g = all.get(r.id) ?? all.set(r.id, { ref: r, total: 0, picked: 0 }).get(r.id)!;
    g.total++;
    if (sel.has(i.instanceId)) g.picked++;
  }
  const whole = [...all.values()].filter((g) => g.picked && g.picked === g.total).map((g) => g.ref);
  const partial = [...all.values()].filter((g) => g.picked && g.picked < g.total).map((g) => g.ref);
  const loose = instances.filter((i) => sel.has(i.instanceId) && !i.groupId).map((i) => i.instanceId);
  return { whole, partial, loose };
}

/** A whole group selected inside another becomes one of its sub-groups; single parts just join. */
function joinInto(i: PlacedInstance, target: GroupRef, wholeIds: Set<string>): PlacedInstance {
  const r = ref(i);
  const inner = r && wholeIds.has(r.id) ? [r, ...(i.innerGroups ?? [])] : [];
  return { ...i, groupId: target.id, groupName: target.name, innerGroups: inner.length ? inner : undefined };
}

/** Add the selected parts (and whole groups) to `targetId` — the group stays as it is. */
export function addToGroup(instances: PlacedInstance[], selection: string[], targetId: string): PlacedInstance[] {
  const t = instances.find((i) => i.groupId === targetId);
  if (!t) return instances;
  const target = ref(t)!;
  const sel = new Set(selection);
  const wholeIds = new Set(selectionGroups(instances, selection).whole.map((g) => g.id));
  return instances.map((i) => (sel.has(i.instanceId) && i.groupId !== targetId ? joinInto(i, target, wholeIds) : i));
}

/** Merge the selected groups (and any loose selected parts) into one new group; each group is kept inside it. */
export function mergeGroups(instances: PlacedInstance[], selection: string[], name: string): { instances: PlacedInstance[]; id: string } {
  const id = `g${uid()}`;
  const target = { id, name };
  const sel = new Set(selection);
  const wholeIds = new Set(selectionGroups(instances, selection).whole.map((g) => g.id));
  return { id, instances: instances.map((i) => (sel.has(i.instanceId) ? joinInto(i, target, wholeIds) : i)) };
}

/** Take parts out of whatever group they're in (the rest of the group stays together). */
export function removeFromGroup(instances: PlacedInstance[], ids: string[]): PlacedInstance[] {
  const s = new Set(ids);
  return instances.map((i) => (s.has(i.instanceId) && i.groupId ? { ...i, groupId: undefined, groupName: undefined, innerGroups: undefined } : i));
}

/** Take sub-group `subId` back out of merged group `groupId`: it becomes a group of its own again. */
export function takeOutSubgroup(instances: PlacedInstance[], groupId: string, subId: string): PlacedInstance[] {
  return instances.map((i) => {
    const k = i.groupId === groupId ? (i.innerGroups?.findIndex((g) => g.id === subId) ?? -1) : -1;
    if (k < 0) return i;
    const g = i.innerGroups![k];
    const rest = i.innerGroups!.slice(k + 1);
    return { ...i, groupId: g.id, groupName: g.name, innerGroups: rest.length ? rest : undefined };
  });
}

/** Ungroup one level: a merged group falls back into the groups it was made of; a plain group lets its parts go. */
export function ungroupOneLevel(instances: PlacedInstance[], selection: string[]): PlacedInstance[] {
  const sel = new Set(selection);
  return instances.map((i) => {
    if (!sel.has(i.instanceId) || !i.groupId) return i;
    const [first, ...rest] = i.innerGroups ?? [];
    return first ? { ...i, groupId: first.id, groupName: first.name, innerGroups: rest.length ? rest : undefined } : { ...i, groupId: undefined, groupName: undefined, innerGroups: undefined };
  });
}

/** Sub-groups directly inside a group, with their part counts. */
export function subgroupsOf(instances: PlacedInstance[], groupId: string) {
  const m = new Map<string, { ref: GroupRef; n: number }>();
  let loose = 0;
  for (const i of instances) {
    if (i.groupId !== groupId) continue;
    const g = i.innerGroups?.[0];
    if (!g) loose++;
    else (m.get(g.id) ?? m.set(g.id, { ref: g, n: 0 }).get(g.id)!).n++;
  }
  return { subs: [...m.values()], loose };
}

/** Copies of grouped parts: their sub-groups get new ids too (one new id per old id across the batch). */
export function freshInnerIds(copies: PlacedInstance[]) {
  const m = new Map<string, string>();
  for (const c of copies) if (c.innerGroups) c.innerGroups = c.innerGroups.map((g) => ({ ...g, id: m.get(g.id) ?? m.set(g.id, `g${uid()}`).get(g.id)! }));
  return copies;
}
