// Editing groups without breaking them: add to a group, merge groups (kept inside), remove one part, take a group out.
import { describe, expect, it } from 'vitest';
import { useCadStore } from '../store/useCadStore';
import { decodeBuild, encodeBuild } from './share';
import type { PlacedInstance } from '../types/cad';

const inst = (instanceId: string, extra: Partial<PlacedInstance> = {}): PlacedInstance => ({ instanceId, sku: '1120-0005-0144', position: [0, 0, 0], quaternion: [0, 0, 0, 1], hidden: false, ghosted: false, ...extra });
const get = () => useCadStore.getState();
const g = (id: string) => get().instances.find((i) => i.instanceId === id)!;
const setup = () =>
  get().setInstances([
    inst('a1', { groupId: 'A', groupName: 'Intake' }),
    inst('a2', { groupId: 'A', groupName: 'Intake' }),
    inst('b1', { groupId: 'B', groupName: 'Arm' }),
    inst('b2', { groupId: 'B', groupName: 'Arm' }),
    inst('x'),
  ]);

describe('groups', () => {
  it('adds a loose part to a group without breaking the group up', () => {
    setup();
    get().select(['a1']); // selects the whole group
    get().select(['x'], true);
    expect(get().selection.sort()).toEqual(['a1', 'a2', 'x']);
    get().addSelectionToGroup('A');
    expect(['a1', 'a2', 'x'].map((id) => g(id).groupId)).toEqual(['A', 'A', 'A']);
    expect(g('x').groupName).toBe('Intake');
    // clicking any part now selects all three
    get().select(['x']);
    expect(get().selection.length).toBe(3);
  });

  it('merges two groups; each is kept inside and can be taken out again; ungroup goes back one level', () => {
    setup();
    get().select(['a1']);
    get().select(['b1'], true);
    get().mergeSelectedGroups('Front');
    const top = g('a1').groupId!;
    expect(['a1', 'a2', 'b1', 'b2'].every((id) => g(id).groupId === top && g(id).groupName === 'Front')).toBe(true);
    expect(g('a1').innerGroups).toEqual([{ id: 'A', name: 'Intake' }]);
    // survives a share link
    const back = decodeBuild(encodeBuild(get().instances))!;
    expect(back.find((i) => i.groupName === 'Front' && i.innerGroups?.[0].name === 'Arm')).toBeTruthy();
    // take the Arm back out of the merged group
    get().takeOutSubgroup(top, 'B');
    expect(g('b1').groupId).toBe('B');
    expect(g('b1').groupName).toBe('Arm');
    expect(g('b1').innerGroups).toBeUndefined();
    expect(g('a1').groupId).toBe(top);
    // merge again, then Ungroup: back into Intake + Arm, not loose parts
    get().select(['a1']);
    get().select(['b1'], true);
    get().mergeSelectedGroups();
    expect(g('a1').groupName).toBe('Front + Arm');
    get().select(['a1']);
    get().ungroupSelected();
    expect(g('a1').groupId).toBe(top);
    expect(g('b2').groupId).toBe('B');
  });

  it('removes one part (Alt+click picks it alone) from its group; the rest stays grouped', () => {
    setup();
    get().selectSingle('a2');
    get().removeSelectedFromGroup();
    expect(g('a2').groupId).toBeUndefined();
    expect(g('a1').groupId).toBe('A');
  });

  it('copies of a merged group get their own sub-groups', () => {
    setup();
    get().select(['a1']);
    get().select(['b1'], true);
    get().mergeSelectedGroups('Front');
    get().select(['a1']);
    get().duplicateSelected();
    const copies = get().instances.filter((i) => !['a1', 'a2', 'b1', 'b2', 'x'].includes(i.instanceId));
    expect(copies.length).toBe(4);
    const copyTop = copies[0].groupId!;
    const copyArm = copies.find((c) => c.innerGroups?.[0].name === 'Arm')!.innerGroups![0].id;
    expect(copyArm).not.toBe('B');
    get().takeOutSubgroup(copyTop, copyArm);
    expect(g('b1').groupName).toBe('Front'); // the original is untouched
  });
});
