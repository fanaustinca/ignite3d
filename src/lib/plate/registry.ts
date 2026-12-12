// The bent shape of every plate in the scene (solved in lib/plate/state). Kept apart so lib/snap can read it without
// an import cycle.
import type { SnapPoint } from '../../types/cad';
import type { BendField } from './bend';

export interface PlateShape {
  /** inputs it was solved for */
  key: string;
  field: BendField;
  /** the plate's snap points on the bent sheet (plate frame) */
  snaps: SnapPoint[];
  /** bumped every time this plate's shape changes */
  version: number;
}
const shapes = new Map<string, PlateShape>();
let version = 0;
export const plateShape = (instanceId: string) => shapes.get(instanceId);
export function setPlateShape(instanceId: string, s: Omit<PlateShape, 'version'> | null) {
  if (!s) {
    if (shapes.delete(instanceId)) version++;
    return;
  }
  shapes.set(instanceId, { ...s, version: ++version });
}
export const plateShapesVersion = () => version;
export const plateShapeIds = () => [...shapes.keys()];
