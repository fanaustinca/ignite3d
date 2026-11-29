// Game elements (BIOBUZZ POLLEN / NECTAR) as library items: drop them next to the robot to check sizes.
// They are reference objects, not robot parts — never in the BOM, weight, cost, size check, exports or Live Test rig.
import type { CatalogPart } from '../types/cad';

const IN = 25.4;
export const GAME_ELEMENTS = [
  { sku: 'FIELD-POLLEN', name: 'POLLEN (2.8 in ball)', short: 'POLLEN', d: 2.8 * IN, color: '#f2cf1d', kind: 'pollen' as const },
  { sku: 'FIELD-NECTAR-RED', name: 'NECTAR — red (3.6 in ball)', short: 'NECTAR', d: 3.6 * IN, color: '#d8262c', kind: 'nectarRed' as const },
  { sku: 'FIELD-NECTAR-BLUE', name: 'NECTAR — blue (3.6 in ball)', short: 'NECTAR', d: 3.6 * IN, color: '#2459d6', kind: 'nectarBlue' as const },
];
export const isGameElement = (sku: string) => sku.startsWith('FIELD-');
export const gameElement = (sku: string) => GAME_ELEMENTS.find((g) => g.sku === sku);

export const GAME_ELEMENT_PARTS: CatalogPart[] = GAME_ELEMENTS.map((g) => {
  const r = Math.round((g.d / 2) * 100) / 100;
  return {
    sku: g.sku,
    name: g.name,
    category: 'Game Elements',
    series: g.short,
    massGrams: g.kind === 'pollen' ? 28 : 45,
    priceUsd: 0,
    snapPoints: [],
    dimensions: [2 * r, 2 * r, 2 * r],
    bounds: [
      [-r, -r, -r],
      [r, r, r],
    ],
    tags: ['game element', 'ball', 'field', 'biobuzz', g.short.toLowerCase(), 'size check'],
  };
});
