// Three.js meshes for the Live Test game field (HIVE frame, the two HIVES, four FLOWERS, alliance tape).
import {
  BoxGeometry,
  CanvasTexture,
  CylinderGeometry,
  DoubleSide,
  Group,
  LatheGeometry,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  Scene,
  ExtrudeGeometry,
  Shape,
  TorusGeometry,
  Vector2,
  Vector3,
  type Material,
} from 'three';
import { FLOWER, FLOWERS, FRAME, GAME_HALF, HIVE, IN, LOGO, type GameField } from './field';

const alu = new MeshStandardMaterial({ color: 0xb9c0c8, metalness: 0.6, roughness: 0.35 });
const darkAlu = new MeshStandardMaterial({ color: 0x3b4048, metalness: 0.5, roughness: 0.5 });
const flowerMat = new MeshStandardMaterial({ color: 0xf0a020, roughness: 0.5 });
const white = new MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.5 });

function cylBetween(a: Vector3, b: Vector3, r: number, mat: Material, parent: Group | Scene) {
  const d = b.clone().sub(a);
  const m = new Mesh(new CylinderGeometry(r, r, d.length(), 12), mat);
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.quaternion.copy(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), d.normalize()));
  m.castShadow = true;
  parent.add(m);
  return m;
}

function logoTexture() {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 160;
  const g = c.getContext('2d')!;
  g.fillStyle = '#f5c518';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#111';
  g.font = '900 104px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('BIOBUZZ', c.width / 2, c.height / 2 - 8);
  return new CanvasTexture(c);
}

/** Adds the game field to the scene; returns a per-frame update (HIVES tip) and a disposer. */
export function buildGameVisuals(scene: Scene, field: GameField) {
  const root = new Group();
  scene.add(root);
  // alliance tape: LOADING ZONES + GARDENS (Field Setup Guide §8)
  const tape = (x0: number, z0: number, x1: number, z1: number, color: number) => {
    const m = new Mesh(new PlaneGeometry(Math.abs(x1 - x0), Math.abs(z1 - z0)), new MeshStandardMaterial({ color, roughness: 0.7 }));
    m.rotation.x = -Math.PI / 2;
    m.position.set((x0 + x1) / 2, 0.0015, (z0 + z1) / 2);
    m.receiveShadow = true;
    root.add(m);
  };
  const FH = GAME_HALF, T = 2 * IN;
  for (const [a, c] of [['red', 0xd22a2a], ['blue', 0x2d6cff]] as const) {
    const s = a === 'red' ? -1 : 1;
    const x0 = s < 0 ? -FH : FH - 11 * IN, x1 = s < 0 ? -FH + 11 * IN : FH;
    const z0 = s < 0 ? -48 * IN + 0.5 * IN : 24 * IN + 0.5 * IN, z1 = s < 0 ? -24 * IN - 0.5 * IN : 48 * IN - 0.5 * IN;
    const inner = s < 0 ? x1 : x0;
    tape(inner, z0, inner - s * T, z1, c);
    tape(x0, z0, x1, z0 + T, c);
    tape(x0, z1 - T, x1, z1, c);
    if (s < 0) tape(-FH, FH - T, -FH + 23 * IN, FH, c);
    else tape(FH - 23 * IN, -FH, FH, -FH + T, c);
  }
  // HIVE frame
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) cylBetween(new Vector3(sx * FRAME.halfW, 0, sz * FRAME.halfD), new Vector3(sx * FRAME.halfW, FRAME.apexY, 0), 0.016, alu, root);
    const foot = new Mesh(new BoxGeometry(0.05, 0.012, 2 * FRAME.halfD + 0.05), darkAlu);
    foot.position.set(sx * FRAME.halfW, 0.006, 0);
    root.add(foot);
  }
  cylBetween(new Vector3(-FRAME.halfW, FRAME.apexY, 0), new Vector3(FRAME.halfW, FRAME.apexY, 0), 0.02, alu, root);
  const logoMat = new MeshStandardMaterial({ map: logoTexture(), roughness: 0.6 });
  for (const sz of [-1, 1]) {
    const p = new Mesh(new PlaneGeometry(LOGO.halfW * 2, LOGO.y1 - LOGO.y0), logoMat);
    p.position.set(0, (LOGO.y0 + LOGO.y1) / 2, sz * LOGO.z);
    p.rotation.y = sz > 0 ? 0 : Math.PI;
    root.add(p);
  }
  // HIVES: two translucent pentagon CELLS on a hub, coloured by alliance
  const hiveGroups = field.hives.map((h) => {
    const g = new Group();
    g.position.set(h.x, HIVE.pivotY, 0);
    root.add(g);
    const H = HIVE;
    const tint = h.alliance === 'red' ? 0xd8262c : 0x2459d6;
    const cellMat = new MeshStandardMaterial({ color: tint, transparent: true, opacity: 0.35, roughness: 0.2, side: DoubleSide, depthWrite: false });
    const edgeMat = new MeshStandardMaterial({ color: tint, roughness: 0.5 });
    const shape = new Shape([new Vector2(-H.halfW, H.floorY), new Vector2(H.halfW, H.floorY), new Vector2(H.halfW, H.floorY + H.shoulder), new Vector2(0, H.floorY + H.peak), new Vector2(-H.halfW, H.floorY + H.shoulder)]);
    const hole = new Shape(shape.getPoints().map((p) => p.clone().multiplyScalar(0.94).add(new Vector2(0, (H.floorY + H.peak / 2) * 0.06))));
    for (const s of [1, -1]) {
      const zi = s * H.cellInner, zo = s * H.cellOuter, len = Math.abs(zo - zi);
      // shell: extruded pentagon ring, open at the outer end
      const ring = new Shape(shape.getPoints());
      ring.holes.push(hole);
      const shell = new Mesh(new ExtrudeGeometry(ring, { depth: len, bevelEnabled: false }), cellMat);
      shell.position.z = s > 0 ? zi : zo;
      g.add(shell);
      const back = new Mesh(new ExtrudeGeometry(shape, { depth: H.wall, bevelEnabled: false }), edgeMat);
      back.position.z = zi - (s > 0 ? 0 : H.wall);
      g.add(back);
    }
    const hub = new Mesh(new CylinderGeometry(0.03, 0.03, 0.1, 16), darkAlu);
    hub.rotation.z = Math.PI / 2;
    g.add(hub);
    return { g, h };
  });
  // FLOWERS
  for (const f of FLOWERS) {
    const g = new Group();
    g.position.set(f.x, 0, f.z);
    g.rotation.y = f.rot;
    root.add(g);
    const lower = new Mesh(new LatheGeometry([new Vector2(FLOWER.lowHoleR, 0), new Vector2(0.07, 0), new Vector2(0.07, FLOWER.lowH), new Vector2(FLOWER.lowHoleR, FLOWER.lowH)], 32), flowerMat);
    g.add(lower);
    const mid = new Mesh(new TorusGeometry(0.057, 0.008, 8, 32), flowerMat);
    mid.rotation.x = Math.PI / 2;
    mid.position.y = (FLOWER.midY0 + FLOWER.midY1) / 2;
    g.add(mid);
    const top = new Mesh(new TorusGeometry(FLOWER.topR + 0.006, 0.007, 8, 32), f.alliance === 'red' ? new MeshStandardMaterial({ color: 0xd8262c }) : new MeshStandardMaterial({ color: 0x2459d6 }));
    top.rotation.x = Math.PI / 2;
    top.position.y = FLOWER.topY - 0.005;
    g.add(top);
    for (let k = 0; k < 4; k++) {
      const a = Math.PI / 4 + (k * Math.PI) / 2, x = Math.sin(a) * FLOWER.pipeCircle, z = Math.cos(a) * FLOWER.pipeCircle;
      cylBetween(new Vector3(x, FLOWER.midY1, z), new Vector3(x, FLOWER.topY - 0.01, z), FLOWER.pipeR, white, g);
    }
    const back = new Mesh(new CylinderGeometry(FLOWER.topR + 0.005, FLOWER.topR + 0.005, FLOWER.backstopH, 20, 1, true, Math.PI - 1.4, 2.8), darkAlu);
    back.position.y = FLOWER.topY + FLOWER.backstopH / 2;
    g.add(back);
    const post = new Mesh(new BoxGeometry(0.0254, FLOWER.midY0 - FLOWER.lowH, 0.0254), darkAlu);
    post.position.set(0, (FLOWER.midY0 + FLOWER.lowH) / 2, -FLOWER.inset + 0.0127);
    g.add(post);
    const arm = new Mesh(new BoxGeometry(0.04, 0.02, FLOWER.inset - FLOWER.topR), darkAlu);
    arm.position.set(0, FLOWER.topY - 0.005, -(FLOWER.inset + FLOWER.topR) / 2);
    g.add(arm);
  }
  root.traverse((o) => {
    if ((o as Mesh).isMesh) (o as Mesh).receiveShadow = true;
  });
  return {
    update() {
      for (const { g, h } of hiveGroups) {
        const q = h.body.rotation();
        g.quaternion.set(q.x, q.y, q.z, q.w);
      }
    },
    dispose() {
      scene.remove(root);
      root.traverse((o) => {
        const m = o as Mesh;
        if (m.isMesh) m.geometry.dispose();
      });
    },
  };
}
