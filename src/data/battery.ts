// goBILDA's battery mount for the 12V NiMH nested battery, drawn with the battery in it.
// Both are goBILDA's real models (mount 1209-0001-0001 + battery 3100-0012-0020, joined by batterymount.py in the
// asset pipeline): part frame = the mount's, bolt-on floor at y = 20, battery lying in the pocket toward −y, strapped,
// its lead (fuse + XT30) out of the +z end.
import type { CatalogPart } from '../types/cad';

export const BATTERY_MOUNT_SKU = '1209-0001-0001';
export const BATTERY_MOUNT_PART: CatalogPart = {
  sku: BATTERY_MOUNT_SKU,
  name: 'Battery Mount for 12V NiMH Nested Battery (with 12V 3000mAh NiMH Battery, 3100-0012-0020)',
  category: 'Electronics',
  series: 'Battery',
  dimensions: [48, 52.79, 226.82],
  bounds: [
    [-24, -32.784, -64],
    [24, 20.009, 162.819],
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
