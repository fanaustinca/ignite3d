import { liteReady, simplifyLite, type LiteIn } from './liteMesh.core';

self.onmessage = async (e: MessageEvent<{ id: number; mesh: LiteIn; error: number }>) => {
  const { id, mesh, error } = e.data;
  let out = null;
  try {
    await liteReady;
    out = simplifyLite(mesh, error);
  } catch {
    out = null;
  }
  (self as unknown as Worker).postMessage({ id, out }, out ? [out.position.buffer, out.normal.buffer, out.index.buffer] : []);
};
