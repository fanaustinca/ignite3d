// Soft part locks for live multiplayer: who (if anyone else) is holding a part right now. Set by services/presence,
// read by the store when selecting (kept dependency-free so the store and presence don't import each other).
export type Holder = { name: string; color: string };
let check: (instanceId: string) => Holder | null = () => null;
export function setLockCheck(fn: typeof check) {
  check = fn;
}
export const heldBy = (instanceId: string) => check(instanceId);
