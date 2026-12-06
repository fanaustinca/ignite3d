import { chainKind, isChainSku, resolveChains } from './chain';
import { isGameElement } from './gameElements';
import { Box3, Vector3 } from 'three';
import type { CatalogPart, PlacedInstance } from '../types/cad';
import { instanceMatrix, v3 } from './snap';
import { visualFor } from '../services/assetLoader';
import { spinAxisLocal, toothInfo } from './drive/partInfo';
import { Quaternion } from 'three';

export const SIZE_LIMIT_MM = 457.2; // 18 inches

export function partLocalBounds(part: CatalogPart): Box3 {
  return visualFor(part).bounds;
}

export function instanceWorldBox(inst: PlacedInstance, part: CatalogPart) {
  const b = partLocalBounds(part);
  const m = instanceMatrix(inst);
  const out = new Box3();
  for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) out.expandByPoint(new Vector3(x, y, z).applyMatrix4(m));
  return out;
}

export function robotBounds(instances: PlacedInstance[], catalog: Record<string, CatalogPart>) {
  const box = new Box3();
  for (const i of instances) {
    if (i.hidden || !catalog[i.sku] || isChainSku(i.sku) || isGameElement(i.sku)) continue;
    box.union(roundAware(i, catalog[i.sku]));
  }
  return box;
}

/**
 * A wheel / gear / sprocket / tubing roller turned about its own axle is still the same disc: its box is the disc's,
 * not its square bounding box turned (a mecanum wheel turned 45° on its axle made a robot look 12 mm longer each end).
 */
function roundAware(inst: PlacedInstance, part: CatalogPart) {
  const round = part.category === 'Wheels' || !!part.tubing || !!toothInfo(part);
  if (!round || !part.bounds) return instanceWorldBox(inst, part);
  const axL = part.category === 'Wheels' || part.tubing ? new Vector3(1, 0, 0) : spinAxisLocal(part);
  const lo = v3(part.bounds[0]), hi = v3(part.bounds[1]);
  const half = hi.clone().sub(lo).multiplyScalar(0.5);
  const k = Math.abs(axL.x) > 0.9 ? 0 : Math.abs(axL.y) > 0.9 ? 1 : Math.abs(axL.z) > 0.9 ? 2 : -1;
  if (k < 0) return instanceWorldBox(inst, part);
  const h = half.getComponent(k);
  const r = Math.max(...[0, 1, 2].filter((j) => j !== k).map((j) => half.getComponent(j)));
  const c = lo.clone().add(hi).multiplyScalar(0.5).applyMatrix4(instanceMatrix(inst));
  const a = axL.clone().applyQuaternion(new Quaternion(...inst.quaternion)).normalize();
  const e = new Vector3(...[a.x, a.y, a.z].map((ak) => Math.abs(ak) * h + r * Math.sqrt(Math.max(0, 1 - ak * ak))) as [number, number, number]);
  return new Box3(c.clone().sub(e), c.clone().add(e));
}

export interface MassProps {
  grams: number;
  lbs: number;
  priceUsd: number;
  count: number;
  cog: Vector3 | null;
}

export function massProps(instances: PlacedInstance[], catalog: Record<string, CatalogPart>): MassProps {
  let g = 0;
  let price = 0;
  let count = 0;
  const c = new Vector3();
  const chains = new Map(resolveChains(instances, catalog).map((r) => [r.chain.instanceId, r.resolved]));
  for (const i of instances) {
    if (i.hidden) continue;
    const p = catalog[i.sku];
    if (!p || isGameElement(i.sku)) continue;
    count++;
    if (isChainSku(i.sku)) {
      // a chain weighs / costs what its links do
      const rc = chains.get(i.instanceId);
      const k = chainKind(i.sku);
      const n = rc?.links ?? 0;
      g += n * k.gPerLink;
      price += (n / k.perPack) * k.price;
      c.addScaledVector(v3(i.position), n * k.gPerLink);
      continue;
    }
    g += p.massGrams;
    price += p.priceUsd;
    const center = partLocalBounds(p).getCenter(new Vector3()).applyMatrix4(instanceMatrix(i));
    c.addScaledVector(center, p.massGrams);
  }
  return { grams: g, lbs: g / 453.59237, priceUsd: price, count, cog: g > 0 ? c.multiplyScalar(1 / g) : null };
}

export function sizeCheck(box: Box3) {
  if (box.isEmpty()) return { size: new Vector3(), over: false, axes: [] as string[] };
  const size = box.getSize(new Vector3());
  const axes: string[] = [];
  if (size.x > SIZE_LIMIT_MM + 1e-6) axes.push('X');
  if (size.y > SIZE_LIMIT_MM + 1e-6) axes.push('Y (height)');
  if (size.z > SIZE_LIMIT_MM + 1e-6) axes.push('Z');
  return { size, over: axes.length > 0, axes };
}
