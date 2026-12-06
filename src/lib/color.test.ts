import { describe, expect, it } from 'vitest';
import { hexToRgb, hsvToRgb, rgbToHex, rgbToHsv } from '../components/ColorPicker';

describe('colour picker maths', () => {
  it('hex <-> rgb <-> hsv round-trip', () => {
    for (const hex of ['#ff6a13', '#14b8a6', '#000000', '#ffffff', '#7f12b2', '#808080']) {
      const rgb = hexToRgb(hex)!;
      expect(rgbToHex(...hsvToRgb(rgbToHsv(...rgb)))).toBe(hex);
    }
    expect(hexToRgb('#abc')).toEqual([0xaa, 0xbb, 0xcc]);
    expect(hexToRgb('nope')).toBeNull();
  });
});
