// v1.9 tools: surgical tubing rollers, POLLEN / NECTAR size references, named groups.
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { useCadStore } from '../store/useCadStore';
import { DEFAULT_TUBING, holderDims, parseTubingSku, tubingPart, tubingSku, validTubing } from './tubing';
import { GAME_ELEMENT_PARTS, isGameElement } from './gameElements';
import { massProps, robotBounds } from './metrics';
import { bomRows } from '../export/files';
import { decodeBuild, encodeBuild } from './share';
import { wheelInfo } from './drive/rig';
import { q4 } from './snap';
import type { CatalogPart, PlacedInstance } from '../types/cad';

const inst = (instanceId: string, sku: string, position: [number, number, number] = [0, 0, 0], extra: Partial<PlacedInstance> = {}): PlacedInstance => ({
  instanceId,
  sku,
  position,
  quaternion: [0, 0, 0, 1],
  hidden: false,
  ghosted: false,
  ...extra,
});

describe('surgical tubing roller', () => {
  it('the SKU carries every setting and rebuilds the same part', () => {
    const spec = { count: 6, id: 3.18, od: 6.35, duro: 35, length: 90 };
    const sku = tubingSku(spec);
    expect(sku).toBe('ST-6-318-635-35-90');
    expect(parseTubingSku(sku)).toEqual(spec);
    const p = tubingPart(sku)!;
    expect(p.category).toBe('Wheels');
    expect(p.tubing).toEqual(spec);
    // REX bore on both faces, axle along X like every wheel
    const rex = p.snapPoints.filter((s) => s.type === 'rex_8mm');
    expect(rex.length).toBe(2);
    for (const s of rex) expect(Math.abs(s.normal[0])).toBeCloseTo(1, 6);
    const d = holderDims(spec);
    expect(p.bounds![1][1]).toBeCloseTo(d.tip, 6);
    expect(d.tip).toBeCloseTo(d.r + spec.length - d.insert, 6);
    // 6 tubes + the holder
    expect(p.procedural!.solids.length).toBe(7);
    // soft: an intake roller with a big squish, its durometer read from the name
    const w = wheelInfo(p)!;
    expect(w.radius).toBeCloseTo(d.tip, 3);
    expect(w.squish).toBeGreaterThan(20);
  });

  it('rejects impossible tubing', () => {
    expect(validTubing({ ...DEFAULT_TUBING, count: 9 })).toMatch(/1 to 8/);
    expect(validTubing({ ...DEFAULT_TUBING, id: 7, od: 6 })).toMatch(/smaller/);
    expect(validTubing({ ...DEFAULT_TUBING, length: 5 })).toMatch(/length/);
    expect(parseTubingSku('ST-9-318-635-35-90')).toBeNull();
    expect(parseTubingSku('1309-0016-4008')).toBeNull();
  });

  it('the Tubing tool puts holders on the picked shaft, centred on the click and kept on the shaft', () => {
    const st = useCadStore.getState();
    const shaft: CatalogPart = { sku: 'TEST-SHAFT', name: '8mm REX Shaft (Stainless Steel, 96mm Length)', category: 'Shafts & Hubs', massGrams: 20, priceUsd: 1, snapPoints: [], bounds: [[-4, -48, -4], [4, 48, 4]] };
    useCadStore.setState({ catalog: { ...st.catalog, [shaft.sku]: shaft } });
    st.setInstances([inst('S', 'TEST-SHAFT', [100, 50, 0])]);
    // click near the top end: 3 holders get pulled back so they all fit on the shaft
    useCadStore.setState({ tubingTarget: { instanceId: 'S', point: [100, 95, 0] } });
    const spec = { count: 4, id: 3.18, od: 6.35, duro: 35, length: 80 };
    expect(useCadStore.getState().addTubing(spec, 3, 16)).toBe(3);
    const s2 = useCadStore.getState();
    const added = s2.instances.filter((i) => i.sku === tubingSku(spec));
    expect(added.length).toBe(3);
    expect(s2.catalog[tubingSku(spec)]?.tubing).toEqual(spec);
    const w = holderDims(spec).w;
    const ys = added.map((i) => i.position[1]).sort((a, b) => a - b);
    expect(ys[1] - ys[0]).toBeCloseTo(16, 6);
    expect(ys[2] + w / 2).toBeLessThanOrEqual(50 + 48 + 1e-6);
    for (const i of added) {
      expect(i.position[0]).toBeCloseTo(100, 6);
      // holder axle (part X) along the shaft (world Y)
      expect(Math.abs(new Vector3(1, 0, 0).applyQuaternion(q4(i.quaternion)).y)).toBeCloseTo(1, 6);
    }
    // several holders become one named group; the tool hands back to Select
    expect(new Set(added.map((i) => i.groupId)).size).toBe(1);
    expect(added[0].groupName).toMatch(/Tubing roller/);
    expect(s2.tool).toBe('select');
  });

  it('a build that uses a tubing roller rebuilds its catalogue entry when loaded (share links, undo, cloud)', () => {
    const st = useCadStore.getState();
    const sku = 'ST-3-476-794-35-70';
    const cat = { ...st.catalog };
    delete cat[sku];
    useCadStore.setState({ catalog: cat });
    st.setInstances([inst('T', sku)]);
    expect(useCadStore.getState().catalog[sku]?.tubing?.count).toBe(3);
  });
});

describe('POLLEN / NECTAR size references', () => {
  it('are in the library but never count as robot parts', () => {
    expect(GAME_ELEMENT_PARTS.map((p) => p.sku)).toEqual(['FIELD-POLLEN', 'FIELD-NECTAR-RED', 'FIELD-NECTAR-BLUE']);
    expect(GAME_ELEMENT_PARTS[0].dimensions![0]).toBeCloseTo(2.8 * 25.4, 2);
    expect(GAME_ELEMENT_PARTS[1].dimensions![0]).toBeCloseTo(3.6 * 25.4, 2);
    expect(useCadStore.getState().catalog['FIELD-POLLEN']?.category).toBe('Game Elements');
    const cat = useCadStore.getState().catalog;
    const plate = Object.values(cat).find((p) => p.category === 'Structure' && p.massGrams > 0)!;
    const list = [inst('A', plate.sku), inst('B', 'FIELD-POLLEN', [500, 36, 0]), inst('C', 'FIELD-NECTAR-RED', [-500, 46, 0])];
    const m = massProps(list, cat);
    expect(m.count).toBe(1);
    expect(m.grams).toBeCloseTo(plate.massGrams, 6);
    expect(bomRows(list, cat).map((r) => r.sku)).toEqual([plate.sku]);
    expect(robotBounds(list, cat).max.x).toBeLessThan(400);
    expect(isGameElement('FIELD-POLLEN')).toBe(true);
  });
});

describe('named groups', () => {
  it('grouping names the group, renaming renames every member, share links keep the names', () => {
    const st = useCadStore.getState();
    st.setInstances([inst('a', 'x'), inst('b', 'x'), inst('c', 'x'), inst('d', 'x')]);
    useCadStore.setState({ selection: ['a', 'b'] });
    useCadStore.getState().groupSelected('Intake');
    useCadStore.setState({ selection: ['c', 'd'] });
    useCadStore.getState().groupSelected('');
    let l = useCadStore.getState().instances;
    expect(l.filter((i) => i.groupName === 'Intake').length).toBe(2);
    expect(l.find((i) => i.instanceId === 'c')!.groupName).toBe('Group 1');
    const gid = l.find((i) => i.instanceId === 'a')!.groupId!;
    useCadStore.getState().renameGroup(gid, 'Front intake');
    // picking one part selects the whole group; Alt-click picks one alone
    useCadStore.getState().select(['b']);
    expect(useCadStore.getState().selection.sort()).toEqual(['a', 'b']);
    useCadStore.getState().selectSingle('b');
    expect(useCadStore.getState().selection).toEqual(['b']);
    l = useCadStore.getState().instances;
    const back = decodeBuild(encodeBuild(l))!;
    expect(back.filter((i) => i.groupName === 'Front intake').length).toBe(2);
    expect(back.filter((i) => i.groupName === 'Group 1').length).toBe(2);
    expect(new Set(back.map((i) => i.groupId)).size).toBe(2);
    // duplicating a group makes a new group with its own name
    useCadStore.getState().selectGroup(gid);
    useCadStore.getState().duplicateSelected();
    expect(useCadStore.getState().instances.filter((i) => i.groupName === 'Front intake copy').length).toBe(2);
  });
});
