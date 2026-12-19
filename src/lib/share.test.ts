// Share links and build files: round trip, and bad input (cut-off links, hand-edited files) never throws.
import { describe, expect, it } from 'vitest';
import { compressToEncodedURIComponent } from 'lz-string';
import { decodeBuild, encodeBuild, fromBuildFile, toBuildFile } from './share';
import type { PlacedInstance } from '../types/cad';

const inst = (instanceId: string, extra: Partial<PlacedInstance> = {}): PlacedInstance => ({ instanceId, sku: '1120-0005-0144', position: [0, 0, 0], quaternion: [0, 0, 0, 1], hidden: false, ghosted: false, ...extra });
const link = (d: unknown) => compressToEncodedURIComponent(JSON.stringify(d));

describe('share links', () => {
  it('round-trips parts, flags, groups, shaft bindings and zip ties', () => {
    const list = [
      inst('shaft', { sku: '2100-0008-0096', position: [1.23456, -2, 3], groupId: 'G', groupName: 'Intake' }),
      inst('hub', { sku: '1310-0016-0008', quaternion: [0, 0.7071068, 0, 0.7071068], hidden: true, groupId: 'G', groupName: 'Intake', bound: { shaft: 'shaft', p: [0, 0, 10], q: [0, 0, 0, 1] } }),
      inst('tie', { sku: 'ZT-1', ghosted: true, tie: { a: ['shaft', '0'], b: ['hub', '3'] } }),
    ];
    const back = decodeBuild(encodeBuild(list))!;
    expect(back.map((i) => i.sku)).toEqual(list.map((i) => i.sku));
    expect(back[0].position).toEqual([1.235, -2, 3]);
    expect(back[1].quaternion).toEqual([0, 0.707107, 0, 0.707107]);
    expect(back.map((i) => [i.hidden, i.ghosted])).toEqual([[false, false], [true, false], [false, true]]);
    expect(back[0].groupId).toBe(back[1].groupId);
    expect(back[0].groupName).toBe('Intake');
    expect(back[2].groupId).toBeUndefined();
    expect(back[1].bound).toEqual({ shaft: back[0].instanceId, p: [0, 0, 10], q: [0, 0, 0, 1] });
    expect(back[2].tie).toEqual({ a: [back[0].instanceId, '0'], b: [back[1].instanceId, '3'] });
    expect(new Set(back.map((i) => i.instanceId)).size).toBe(3);
  });

  it('returns null for links that are not builds', () => {
    expect(decodeBuild('')).toBeNull();
    expect(decodeBuild('not-a-build')).toBeNull();
    expect(decodeBuild(link({ v: 2, s: [], r: [] }))).toBeNull();
    expect(decodeBuild(link({ v: 1, s: [] }))).toBeNull();
    expect(decodeBuild(link(null))).toBeNull();
  });

  it('leaves out broken rows and keeps the rest (and their bindings) right', () => {
    const d = {
      v: 1,
      s: ['A', 'B'],
      r: [
        [5, 0, 0, 0, 0, 0, 0, 1, 0, -1], // unknown part index
        [0, 1, 2, 3, 0, 0, 0, 1, 0, -1],
        [1, null, 0, 0, 0, 0, 0, 1, 0, -1], // NaN position written as null
        'junk',
        [1, 0, 0], // cut short
        [1, 4, 5, 6, 0, 0, 0, 1, 1, -1],
      ],
      b: { 5: [1, 0, 0, 1, 0, 0, 0, 1], 1: [0, 0, 0, 0, 0, 0, 0, 1] }, // second one points at a dropped row
      t: { 1: [1, 'x', 2, 'y'] },
    };
    const back = decodeBuild(link(d))!;
    expect(back.map((i) => i.sku)).toEqual(['A', 'B']);
    expect(back[0].position).toEqual([1, 2, 3]);
    expect(back[1].hidden).toBe(true);
    expect(back[1].bound?.shaft).toBe(back[0].instanceId);
    expect(back[0].bound).toBeUndefined();
    expect(back[0].tie).toBeUndefined();
  });

  it('reads an all-zero rotation as no rotation', () => {
    const back = decodeBuild(link({ v: 1, s: ['A'], r: [[0, 1, 2, 3, 0, 0, 0, 0, 0, -1]] }))!;
    expect(back[0].quaternion).toEqual([0, 0, 0, 1]);
  });
});

describe('build files', () => {
  it('round-trips through toBuildFile / fromBuildFile', () => {
    const list = [inst('a', { groupId: 'G' }), inst('b')];
    const file = JSON.parse(JSON.stringify(toBuildFile(list)));
    expect(file.app).toBe('ignite3d');
    expect(file.groups).toEqual({ a: 'G' });
    expect(fromBuildFile(file)).toEqual(list);
  });

  it('skips entries that are not parts and rejects files with no part list', () => {
    expect(fromBuildFile(null)).toBeNull();
    expect(fromBuildFile({})).toBeNull();
    expect(fromBuildFile({ instances: 'x' })).toBeNull();
    const ok = inst('a');
    expect(fromBuildFile({ instances: [null, 3, { sku: 1 }, { sku: 'x', position: [0, 0, 0] }, ok] })).toEqual([ok]);
  });
});
