// Shaft tool (bind parts to a shaft) and Pattern tool.
import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { useCadStore } from '../store/useCadStore';
import { decodeBuild, encodeBuild } from './share';
import { buildRig } from './drive/rig';
import type { CatalogPart, PlacedInstance, Quat } from '../types/cad';

const inst = (instanceId: string, sku: string, position: [number, number, number] = [0, 0, 0], extra: Partial<PlacedInstance> = {}): PlacedInstance => ({
  instanceId, sku, position, quaternion: [0, 0, 0, 1], hidden: false, ghosted: false, ...extra,
});
const SHAFT: CatalogPart = { sku: 'T-SHAFT', name: '8mm REX Shaft (Stainless Steel, 96mm Length)', category: 'Shafts & Hubs', massGrams: 20, priceUsd: 1, snapPoints: [], bounds: [[-4, -48, -4], [4, 48, 4]] };
// a wheel-ish part with its REX bore along local X, drawn 3 mm off the shaft line
const HUB: CatalogPart = {
  sku: 'T-HUB', name: 'Test Collar', category: 'Shafts & Hubs', massGrams: 10, priceUsd: 1, bounds: [[-4, -10, -10], [4, 10, 10]],
  snapPoints: [
    { id: 'a', type: 'rex_8mm', position: [-4, 0, 0], normal: [-1, 0, 0] },
    { id: 'b', type: 'rex_8mm', position: [4, 0, 0], normal: [1, 0, 0] },
  ],
};
const across = new Quaternion().setFromUnitVectors(new Vector3(1, 0, 0), new Vector3(0, 1, 0)).toArray() as Quat;
const get = () => useCadStore.getState();
const at = (id: string) => get().instances.find((i) => i.instanceId === id)!;

function setup() {
  useCadStore.setState({ catalog: { ...get().catalog, [SHAFT.sku]: SHAFT, [HUB.sku]: HUB }, tool: 'shaft', shaftPick: null, selection: [] });
  // shaft along world Y at (100, 50, 0); the hub's bore axis is along world Y too (turned), drawn 3 mm off in Z
  get().setInstances([inst('S', 'T-SHAFT', [100, 50, 0]), inst('H', 'T-HUB', [100, 60, 3], { quaternion: across })]);
}

describe('Shaft tool', () => {
  it('click the shaft, then the part: it is centred on the shaft line and remembers where it sits', () => {
    setup();
    get().shaftClick('S');
    expect(get().shaftPick).toBe('S');
    get().shaftClick('H');
    const h = at('H');
    expect(h.bound?.shaft).toBe('S');
    expect(h.position[2]).toBeCloseTo(0, 4); // pulled onto the shaft line
    expect(h.bound!.p[1]).toBeCloseTo(10, 4); // 10 mm along the shaft
  });

  it('moving the shaft carries the part; dragging the part only slides it along the shaft (kept within its length)', () => {
    setup();
    get().shaftClick('S');
    get().shaftClick('H');
    // turn the shaft to lie along X and move it
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -Math.PI / 2).toArray() as Quat;
    get().updateTransforms({ S: { position: [0, 20, 0], quaternion: q } });
    let h = at('H');
    expect(h.position[0]).toBeCloseTo(10, 3);
    expect(h.position[1]).toBeCloseTo(20, 3);
    expect(h.position[2]).toBeCloseTo(0, 3);
    // drag the part sideways and along: only the along-shaft part of the move is kept
    get().updateTransforms({ H: { position: [25, 60, -40], quaternion: h.quaternion } });
    h = at('H');
    expect(h.position[0]).toBeCloseTo(25, 3);
    expect(h.position[1]).toBeCloseTo(20, 3);
    expect(h.position[2]).toBeCloseTo(0, 3);
    expect(h.bound!.p[1]).toBeCloseTo(25, 3);
    // the shaft moves again: the new spot is the one that's kept
    get().updateTransforms({ S: { position: [0, 30, 0], quaternion: q } });
    expect(at('H').position[0]).toBeCloseTo(25, 3);
    expect(at('H').position[1]).toBeCloseTo(30, 3);
    // past the end of the 96 mm shaft: stops at the end
    get().updateTransforms({ H: { position: [500, 30, 0], quaternion: at('H').quaternion } });
    expect(at('H').bound!.p[1]).toBeCloseTo(48, 3);
    // [ ] slides along the shaft, the Inspector field sets the spot
    get().select(['H']);
    get().nudgeSelected(-8);
    expect(at('H').bound!.p[1]).toBeCloseTo(40, 3);
    get().slideBound('H', -12);
    expect(at('H').position[0]).toBeCloseTo(-12, 3);
  });

  it('selected parts go on when the shaft is clicked; clicking a bound part takes it off; deleting the shaft frees it', () => {
    setup();
    get().select(['H']);
    get().shaftClick('S');
    expect(at('H').bound?.shaft).toBe('S');
    get().shaftClick('H');
    expect(at('H').bound).toBeUndefined();
    get().select(['H']);
    get().shaftClick('S');
    get().select(['S']);
    get().removeSelected();
    expect(at('H').bound).toBeUndefined();
  });

  it('the binding survives share links, follows duplicates of the shaft, and locks the part to the shaft in Live Test', () => {
    setup();
    get().shaftClick('S');
    get().shaftClick('H');
    const back = decodeBuild(encodeBuild(get().instances))!;
    const s2 = back.find((i) => i.sku === 'T-SHAFT')!, h2 = back.find((i) => i.sku === 'T-HUB')!;
    expect(h2.bound?.shaft).toBe(s2.instanceId);
    expect(h2.bound!.p[1]).toBeCloseTo(10, 3);
    get().select(['S', 'H']);
    get().duplicateSelected();
    const copies = get().instances.filter((i) => !['S', 'H'].includes(i.instanceId));
    const cs = copies.find((i) => i.sku === 'T-SHAFT')!, ch = copies.find((i) => i.sku === 'T-HUB')!;
    expect(ch.bound?.shaft).toBe(cs.instanceId);
    const rig = buildRig(get().instances.slice(0, 2), get().catalog, { keepDetached: true });
    const body = (id: string) => rig.bodies.find((b) => b.parts.some((p) => p.instanceId === id))!.id;
    expect(body('H')).toBe(body('S'));
  });
});

describe('Pattern tool', () => {
  it('repeats parts along an axis, and parts on a shaft along their shaft (staying on it)', () => {
    setup();
    get().shaftClick('S');
    get().shaftClick('H');
    get().select(['H']);
    expect(get().patternSelected(3, 16, 'shaft')).toBe(2);
    const hubs = get().instances.filter((i) => i.sku === 'T-HUB').map((i) => i.bound!.p[1]).sort((a, b) => a - b);
    expect(hubs.map((x) => Math.round(x))).toEqual([10, 26, 42]);
    expect(get().instances.filter((i) => i.sku === 'T-HUB').every((i) => i.bound?.shaft === 'S')).toBe(true);
    get().select(['S']);
    expect(get().patternSelected(2, 24, 'x')).toBe(1);
    expect(get().instances.filter((i) => i.sku === 'T-SHAFT').map((i) => i.position[0]).sort()).toEqual([100, 124]);
  });
});
