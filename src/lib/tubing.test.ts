// Surgical tubing rollers: size labels, SKUs that are not rollers, and catalogue fill-in for rollers in a build.
import { describe, expect, it } from 'vitest';
import { DEFAULT_TUBING, TUBING_PRESETS, isTubingSku, missingTubingParts, parseTubingSku, tubeSizeLabel, tubingPart, tubingSku } from './tubing';

describe('surgical tubing extras', () => {
  it('labels sizes in inch fractions when they are one, else mm', () => {
    expect(tubeSizeLabel(DEFAULT_TUBING)).toBe('1/8″ ID × 1/4″ OD');
    expect(tubeSizeLabel({ ...DEFAULT_TUBING, id: (3 * 25.4) / 32, od: (7 * 25.4) / 32 })).toBe('3/32″ ID × 7/32″ OD');
    expect(tubeSizeLabel({ ...DEFAULT_TUBING, id: 2, od: 25.4 })).toBe('2.0 mm ID × 1″ OD');
  });

  it('every preset makes a valid roller', () => {
    for (const p of TUBING_PRESETS) expect(tubingPart(tubingSku({ ...DEFAULT_TUBING, ...p })), p.label).not.toBeNull();
  });

  it('SKUs that are not rollers (or not buildable) give nothing', () => {
    expect(isTubingSku('1120-0001-0048')).toBe(false);
    for (const bad of ['ST-', 'ST-4-318-635-35', 'ST-9-318-635-35-60', 'ST-0-318-635-35-60', 'ST-4-700-635-35-60', 'ST-4-318-635-35-5', 'ST-4-318-635-35-60x']) {
      expect(parseTubingSku(bad), bad).toBeNull();
      expect(tubingPart(bad), bad).toBeNull();
    }
  });

  it('adds a catalogue entry once per missing roller SKU, and none for known or other SKUs', () => {
    const a = tubingSku(DEFAULT_TUBING), b = tubingSku({ ...DEFAULT_TUBING, count: 6 });
    const got = missingTubingParts([a, a, b, '1120-0001-0048', 'ST-9-1-2-3-4'], { [b]: tubingPart(b)! });
    expect(got.map((p) => p.sku)).toEqual([a]);
    expect(got[0].category).toBe('Wheels');
    expect(got[0].snapPoints.length).toBeGreaterThan(0);
  });
});
