// goBILDA's battery mount for the 12V NiMH nested battery, drawn with the battery in it.
// The mount is goBILDA's real model (part frame: its bolt-on floor up at y ≈ 18-20, the cradle walls below it);
// the battery hangs in the cradle under the floor.
import type { CatalogPart } from '../types/cad';

export const BATTERY_MOUNT_SKU = '1209-0001-0001';
/** the battery pack in the mount's frame (mm): 43 × 42 × 124 */
export const BATTERY_BOX: [[number, number, number], [number, number, number]] = [
  [-21.5, -24.5, -62],
  [21.5, 17.5, 62],
];
export const BATTERY_MOUNT_PART: CatalogPart = {
  sku: BATTERY_MOUNT_SKU,
  name: 'Battery Mount for 12V NiMH Nested Battery (with 12V 3000mAh NiMH Battery, 3100-0012-0020)',
  category: 'Electronics',
  series: 'Battery',
  dimensions: [50.4, 44.5, 130.3],
  bounds: [
    [-25.2, -24.9, -65.15],
    [25.2, 20.02, 76.5],
  ],
  // mount ≈ 32 g + battery ≈ 590 g
  massGrams: 622,
  // (mount + battery; check goBILDA for current prices)
  priceUsd: 64.98,
  snapPoints: [],
  remoteSnaps: true,
  snapCount: 32,
  tags: ['battery', 'nimh', '12v', 'power', 'mount', 'holder'],
  sourceUrl: 'https://www.gobilda.com/battery-mount-for-12v-nimh-nested-battery/',
} as CatalogPart;
