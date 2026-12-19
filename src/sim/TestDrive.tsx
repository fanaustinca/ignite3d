// Live Test (beta): drive the robot you built, run its intake / arms / servos, and push POLLEN and NECTAR
// around a few field tiles. Lazy-loaded (Rapier is only downloaded when this opens).
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ACESFilmicToneMapping,
  AmbientLight,
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DirectionalLight,
  Group,
  HemisphereLight,
  InstancedMesh,
  Material,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  Quaternion,
  Plane,
  PlaneGeometry,
  Raycaster,
  RepeatWrapping,
  Scene,
  SphereGeometry,
  SRGBColorSpace,
  Vector2,
  Line,
  LineSegments,
  LineBasicMaterial,
  LineDashedMaterial,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
  BufferAttribute,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Gamepad2, Loader2, RotateCcw, Trash2, X } from 'lucide-react';
import { useCadStore } from '../store/useCadStore';
import { gameElement } from '../lib/gameElements';
import { ensureMeshes, meshOf, withMeshBounds } from '../services/robotCheck';
import { plateShape } from '../lib/plate/registry';
import { plateMesh } from '../lib/plate/mesh';
import { rigVisual } from '../services/assetLoader';
import { drawGeometry, liteSettled } from '../services/liteMesh';
import { instanceMatrix } from '../lib/snap';
import { armLike, buildRig, DRIVE_LABEL, type Actuator, type Rig, type RoleOverride, type ServoMode } from '../lib/drive/rig';
import { chainKind, chainLinkMatrices, linkGeometry } from '../lib/chain';
import { ELEMENTS, loadRapier, MM, Sim, TILE, type Commands, type ElementKind, type FieldMode, type Telemetry } from './engine';
import { gameLayout, type Alliance } from './field';
import { Match, SCORE_ROWS, type Phase, type Score } from './match';
import { DefenseBot } from './defenseBot';
import { AutoRunner, loadRoutine, robotPose, saveRoutine, type AutoRoutine, type Pose2 } from './auto';
import { AutoPanel } from './AutoPanel';
import { buildGameVisuals } from './fieldVisuals';
import { Btn } from '../components/ui';
import { TUBING_HOLDER_COLOR } from '../lib/tubing';
import { findBlobs, LIMELIGHT_3A, limelightCamera, limelightsOf, LL_ASPECT, PIPELINES, poseLimelight, type Blob, type Pipeline } from './limelight';

/** Layer of the Limelight's field-of-view outline (the main camera draws it, the Limelight's own view doesn't). */
const LL_LAYER = 2;
/** the Limelight view in the corner (CSS px) and the resolution its color pipeline runs at */
const LL_W = 320, LL_H = Math.round(LL_W / LL_ASPECT);
const LL_PIPE_W = 160, LL_PIPE_H = Math.round(LL_PIPE_W / LL_ASPECT);

/** Layer of the coarse shadow-casting copies of the robot (the main camera never draws them). */
const SHADOW_LAYER = 1;

const KEY_PAIRS: [string, string][] = [
  ['1', '2'],
  ['3', '4'],
  ['5', '6'],
  ['7', '8'],
  ['9', '0'],
  ['r', 'f'],
  ['t', 'g'],
  ['y', 'h'],
  ['u', 'j'],
  ['i', 'k'],
];
const PAD_LABELS = ['RT / LT', 'D-pad ↑ / ↓', 'RB / LB', 'Y / A', 'X / B'];

type Status = { phase: 'loading' | 'ready' | 'error'; msg: string };
type AimTarget = 'hive-red' | 'hive-blue' | 'flower';
/** the turret's motor, its turntable body and its front (turntable frame, unit, horizontal) */
type TurretAim = { act: number; body: number; front: Vector3; key: string; guessed: boolean };
const AIM_TARGETS: { k: AimTarget; label: string }[] = [
  { k: 'hive-red', label: 'Red HIVE' },
  { k: 'hive-blue', label: 'Blue HIVE' },
  { k: 'flower', label: 'Nearest FLOWER' },
];

// what the user said each motor is (kept per motor in this browser, so a fix sticks between runs)
const ROLE_KEY = 'ignite3d-sim-roles';
function loadRoles(): Record<string, RoleOverride> {
  try {
    return JSON.parse(localStorage.getItem(ROLE_KEY) ?? '{}') as Record<string, RoleOverride>;
  } catch {
    return {};
  }
}
function saveRoles(r: Record<string, RoleOverride>) {
  try {
    localStorage.setItem(ROLE_KEY, JSON.stringify(r));
  } catch {
    /* private mode */
  }
}

// continuous rotation or position, per servo (the 2000 Series Dual Mode servo is either, set by its programmer)
const SERVO_KEY = 'ignite3d-sim-servo-modes';
function loadServoModes(): Record<string, ServoMode> {
  try {
    return JSON.parse(localStorage.getItem(SERVO_KEY) ?? '{}') as Record<string, ServoMode>;
  } catch {
    return {};
  }
}
function saveServoModes(r: Record<string, ServoMode>) {
  try {
    localStorage.setItem(SERVO_KEY, JSON.stringify(r));
  } catch {
    /* private mode */
  }
}
/** Speed-controlled (slider): motors spinning things, and continuous-rotation servos. */
const speedCtl = (a: Actuator) => a.role === 'spinner' || (a.kind === 'servo' && !!a.continuous && a.role === 'arm');
/** Angle-controlled (dial): position servos. */
const angleCtl = (a: Actuator) => (a.kind === 'servo' && !a.continuous && a.role === 'arm') || a.role === 'turret';
const wrap180 = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;

export default function TestDrive() {
  const close = () => useCadStore.getState().set({ modal: null });
  const host = useRef<HTMLDivElement>(null);
  const simRef = useRef<Sim | null>(null);
  const [status, setStatus] = useState<Status>({ phase: 'loading', msg: 'Loading parts…' });
  const [rig, setRig] = useState<Rig | null>(null);
  const [tele, setTele] = useState<Telemetry | null>(null);
  const [follow, setFollow] = useState(true);
  const [toggles, setToggles] = useState<Record<number, number>>({}); // spinner power per actuator, −1…1 (+ = in)
  const lastMag = useRef<Record<number, number>>({}); // slider speed a key toggles back on to
  const [frontYaw, setFrontYaw] = useState(0);
  const [pad, setPad] = useState(false);
  // sim speed (1, ½, ¼) and pause: watch tubing / an intake in slow motion
  const [rate, setRate] = useState(1);
  const [paused, setPaused] = useState(false);
  const rateRef = useRef(1);
  const pausedRef = useRef(false);
  const stepOnce = useRef(0);
  rateRef.current = rate;
  pausedRef.current = paused;
  const togglesRef = useRef(toggles);
  togglesRef.current = toggles;
  const followRef = useRef(follow);
  followRef.current = follow;
  const spawnRef = useRef<(k: ElementKind, n: number) => void>(() => {});
  const [roles, setRoles] = useState<Record<string, RoleOverride>>(loadRoles);
  const setRole = (id: string, role: RoleOverride | null) =>
    setRoles((cur) => {
      const next = { ...cur };
      if (role) next[id] = role;
      else delete next[id];
      saveRoles(next);
      return next;
    });
  const [servoModes, setServoModes] = useState<Record<string, ServoMode>>(loadServoModes);
  const setServoMode = (id: string, m: ServoMode | null) =>
    setServoModes((cur) => {
      const next = { ...cur };
      if (m) next[id] = m;
      else delete next[id];
      saveServoModes(next);
      return next;
    });
  // position servos: the angle each one is told to hold (deg at the spline)
  const [targets, setTargets] = useState<Record<number, number>>({});
  const [aimErr, setAimErr] = useState<number | null>(null);
  // field: empty practice tiles, or the full game field (HIVES, FLOWERS) where a turret can auto-aim
  const [fieldMode, setFieldMode] = useState<FieldMode>(() => {
    try {
      return localStorage.getItem('ignite3d-sim-field') === 'game' ? 'game' : 'practice';
    } catch {
      return 'practice';
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('ignite3d-sim-field', fieldMode);
    } catch {
      /* private mode */
    }
  }, [fieldMode]);
  const [aim, setAim] = useState<{ on: boolean; target: AimTarget }>({ on: false, target: 'hive-red' });
  const aimRef = useRef(aim);
  aimRef.current = aim;
  const [picking, setPicking] = useState(false);
  const pickingRef = useRef(false);
  pickingRef.current = picking;
  const [turret, setTurret] = useState<TurretAim | null>(null);
  // Limelight 3A: how many the robot has, which one is shown, the view on / off and its color pipeline
  const [llCount, setLlCount] = useState(0);
  const [ll, setLl] = useState<{ on: boolean; idx: number; pipe: Pipeline }>({ on: true, idx: 0, pipe: 'pollen' });
  const llRef = useRef(ll);
  llRef.current = ll;
  const [llBlobs, setLlBlobs] = useState<Blob[]>([]);
  const turretRef = useRef<TurretAim | null>(null);
  turretRef.current = turret;
  const [score, setScore] = useState<{ flowers: number[]; cells: number[]; tips: number[] } | null>(null);
  // match practice (game field): AUTO 0:30 → TELEOP 2:00 with scoring, an optional defence robot
  const matchRef = useRef(new Match());
  const [matchUi, setMatchUi] = useState<{ phase: Phase; clock: string; score: { red: Score; blue: Score } | null; event: string | null }>({ phase: 'idle', clock: '', score: null, event: null });
  const [matchOpts, setMatchOpts] = useState<{ alliance: Alliance; defense: boolean }>({ alliance: 'red', defense: true });
  const matchOptsRef = useRef(matchOpts);
  matchOptsRef.current = matchOpts;
  const matchCtl = useRef<{ start: () => void; stop: () => void }>({ start: () => {}, stop: () => {} });
  // autonomous builder: the routine (saved in this browser), run now or in a match's AUTO
  const [routine, setRoutineRaw] = useState<AutoRoutine>(loadRoutine);
  const setRoutine = (r: AutoRoutine) => {
    setRoutineRaw(r);
    saveRoutine(r);
  };
  const routineRef = useRef(routine);
  routineRef.current = routine;
  const [autoStep, setAutoStep] = useState<number | null>(null);
  const [autoStart, setAutoStart] = useState<Pose2 | null>(null);
  const autoCtl = useRef<{ run: () => void; stop: () => void }>({ run: () => {}, stop: () => {} });
  const [best, setBest] = useState<number | null>(() => {
    try {
      const v = localStorage.getItem('ignite3d-best-match');
      return v ? Number(v) : null;
    } catch {
      return null;
    }
  });
  const targetsRef = useRef(targets);
  targetsRef.current = targets;
  const rolesKey = JSON.stringify([roles, servoModes]);

  // mechanisms the user controls (not the drivetrain)
  const controls = useMemo(() => (rig ? rig.actuators.filter((a) => a.role === 'spinner' || a.role === 'arm' || a.role === 'turret') : []), [rig]);
  const controlsRef = useRef<Actuator[]>([]);
  controlsRef.current = controls;

  useEffect(() => {
    if (simRef.current) simRef.current.frontYaw = frontYaw;
  }, [frontYaw]);

  useEffect(() => {
    let disposed = false;
    let raf = 0;
    const cleanup: (() => void)[] = [];
    (async () => {
      try {
        const st = useCadStore.getState();
        const insts = st.instances.filter((i) => !i.hidden && !i.ghosted);
        if (!insts.length) throw new Error('Build a robot first — the scene is empty.');
        await ensureMeshes(insts.map((i) => i.sku));
        // the lighter drawing meshes (simplified in the background) make the frames far cheaper: wait for them
        // (no shadows: they cost about half the frame rate)
        await liteSettled();
        if (disposed) return;
        setStatus({ phase: 'loading', msg: 'Finding motors, gears and wheels…' });
        const catalog = withMeshBounds(useCadStore.getState().catalog);
        const [rk, sk] = JSON.parse(rolesKey) as [Record<string, RoleOverride>, Record<string, ServoMode>];
        const r = buildRig(insts, catalog, { roles: rk, servoModes: sk });
        setTargets({});
        setStatus({ phase: 'loading', msg: 'Starting physics…' });
        const RAPIER = await loadRapier();
        if (disposed) return;
        const sim = new Sim(RAPIER, r, catalog, (p, i) => meshOf(p, i), { field: fieldMode });
        simRef.current = sim;
        setFrontYaw(sim.frontYaw);
        setRig(r);

        // ---------------------------------------------------------- three.js scene
        const el = host.current!;
        const quality = useCadStore.getState().quality;
        const renderer = new WebGLRenderer({ antialias: quality !== 'fast', preserveDrawingBuffer: true, powerPreference: 'high-performance' });
        // 1.5× is plenty sharp for a sim and keeps the frame rate up on high-DPI screens (Fast: 1×, no smoothing)
        renderer.setPixelRatio(Math.min(quality === 'high' ? 1.5 : quality === 'balanced' ? 1.25 : 1, window.devicePixelRatio));
        renderer.outputColorSpace = SRGBColorSpace;
        renderer.toneMapping = ACESFilmicToneMapping;
        renderer.shadowMap.enabled = false;
        el.appendChild(renderer.domElement);
        renderer.domElement.dataset.testid = 'sim-canvas';
        const scene = new Scene();
        scene.background = new Color(0x1b1d22);
        const cam = new PerspectiveCamera(45, 1, 0.01, 50);
        cam.position.set(0, 1.6, -2.2);
        const orbit = new OrbitControls(cam, renderer.domElement);
        orbit.target.set(0, 0.1, 0);
        orbit.enableDamping = true;
        orbit.maxPolarAngle = Math.PI * 0.49;
        scene.add(new HemisphereLight(0xffffff, 0x404048, 1.1), new AmbientLight(0xffffff, 0.25));
        const sun = new DirectionalLight(0xffffff, 2.2);
        sun.position.set(1.5, 3, 1);
        sun.castShadow = false;
        sun.shadow.mapSize.set(2048, 2048);
        // robot parts cast shadows from coarse copies that only the shadow camera sees
        sun.shadow.camera.layers.enable(SHADOW_LAYER);
        const shadowCasterMat = new MeshBasicMaterial({ colorWrite: false });
        const sc = sun.shadow.camera;
        const HALF = sim.half;
        const FIELD_TILES = Math.round((2 * HALF) / TILE);
        sc.left = sc.bottom = -HALF - 0.3;
        sc.right = sc.top = HALF + 0.3;
        scene.add(sun);

        // tiles (grey foam with seams) + walls
        const tex = tileTexture();
        tex.wrapS = tex.wrapT = RepeatWrapping;
        tex.repeat.set(FIELD_TILES, FIELD_TILES);
        const floor = new Mesh(new PlaneGeometry(FIELD_TILES * TILE, FIELD_TILES * TILE), new MeshStandardMaterial({ map: tex, roughness: 0.95 }));
        floor.rotation.x = -Math.PI / 2;
        floor.receiveShadow = true;
        scene.add(floor);
        const wallMat = new MeshStandardMaterial({ color: 0x9aa3ad, transparent: true, opacity: 0.35, roughness: 0.2 });
        const railMat = new MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.6 });
        for (const [x, z, sx, sz] of [
          [0, HALF + 0.012, 2 * HALF + 0.05, 0.025],
          [0, -HALF - 0.012, 2 * HALF + 0.05, 0.025],
          [HALF + 0.012, 0, 0.025, 2 * HALF],
          [-HALF - 0.012, 0, 0.025, 2 * HALF],
        ]) {
          const w = new Mesh(new BoxGeometry(sx, 0.31, sz), wallMat);
          w.position.set(x, 0.155, z);
          scene.add(w);
          const rail = new Mesh(new BoxGeometry(sx + 0.01, 0.02, sz + 0.01), railMat);
          rail.position.set(x, 0.31, z);
          scene.add(rail);
        }

        const gameVis = sim.game ? buildGameVisuals(scene, sim.game) : null;
        if (gameVis) cleanup.push(() => gameVis.dispose());
        // the turret (gear-driven turret, or any motor turning something about a vertical axis): which way its shooter
        // points, so it can aim itself on the game field
        const tAct = r.actuators.find((a) => a.role === 'turret' && r.bodies.some((b) => b.drive?.actuator === a.id && b.axis && Math.abs(b.axis.y) > 0.9))
          ?? r.actuators.find((a) => a.role === 'turret')
          ?? r.actuators.find((a) => a.role === 'arm' && r.bodies.some((b) => b.drive?.actuator === a.id && b.axis && Math.abs(b.axis.y) > 0.9));
        const tBody = tAct ? (r.bodies.filter((b) => b.drive?.actuator === tAct.id && b.axis && Math.abs(b.axis.y) > 0.9).sort((a, b) => b.parts.length - a.parts.length)[0] ?? null) : null;
        if (tAct && tBody && sim.moving.get(tBody.id)) {
          const key = `ignite3d-turret-front:${tBody.parts[0]?.inst.instanceId ?? ''}`;
          let front: Vector3 | null = null;
          try {
            const v = JSON.parse(localStorage.getItem(key) ?? 'null') as [number, number, number] | null;
            if (v) front = new Vector3(...v);
          } catch {
            /* none saved */
          }
          // first guess: from the turntable's axis toward the middle of what it carries
          if (!front) {
            const m = sim.moving.get(tBody.id)!;
            const c = new Vector3();
            let w = 0;
            for (const b of r.bodies) {
              let cur: number | null = b.id;
              while (cur !== null && cur !== tBody.id) cur = r.bodies[cur].parent;
              if (cur !== tBody.id) continue;
              for (const p of b.parts) {
                if (p.part.splitOf || !p.part.bounds) continue;
                const bx = p.part.bounds;
                c.addScaledVector(new Vector3((bx[0][0] + bx[1][0]) / 2, (bx[0][1] + bx[1][1]) / 2, (bx[0][2] + bx[1][2]) / 2).applyMatrix4(instanceMatrix(p.inst)).multiplyScalar(MM), p.part.massGrams);
                w += p.part.massGrams;
              }
            }
            const d = w ? c.multiplyScalar(1 / w).sub(m.pivot) : new Vector3(1, 0, 0);
            d.addScaledVector(m.axis, -d.dot(m.axis));
            front = d.lengthSq() > 1e-8 ? d.normalize() : new Vector3(1, 0, 0);
          }
          setTurret({ act: tAct.id, body: tBody.id, front, key, guessed: !localStorage.getItem(key) });
        } else setTurret(null);
        const aimLine = new Line(new BufferGeometry().setFromPoints([new Vector3(), new Vector3()]), new LineBasicMaterial({ color: 0xff7a1a }));
        const toTarget = new Line(new BufferGeometry().setFromPoints([new Vector3(), new Vector3()]), new LineDashedMaterial({ color: 0x8be9fd, dashSize: 0.05, gapSize: 0.04 }));
        aimLine.visible = toTarget.visible = false;
        scene.add(aimLine, toTarget);
        /** turret pivot, its front and the target, in the field */
        const aimGeom = () => {
          const t = turretRef.current;
          if (!t || !sim.game) return null;
          const m = sim.moving.get(t.body);
          if (!m) return null;
          const cmx = sim.chassisMatrix();
          const W = sim.bodyWorld(t.body, cmx);
          const pivot = m.pivot.clone().applyMatrix4(W);
          const fw = t.front.clone().transformDirection(W).setY(0).normalize();
          const tgt = aimRef.current.target === 'flower' ? sim.game.nearestFlower(pivot) : sim.game.upCell(aimRef.current.target === 'hive-red' ? 'red' : 'blue');
          const d = tgt.clone().sub(pivot).setY(0).normalize();
          const err = Math.atan2(fw.z * d.x - fw.x * d.z, fw.x * d.x + fw.z * d.z);
          const axisY = m.axis.clone().transformDirection(cmx).y;
          return { pivot, fw, tgt, err, axisY, m };
        };

        // robot: one Three group per rig body (parts in CAD mm, group carries the body's world pose)
        const groups = new Map<number, Group>();
        for (const b of r.bodies) {
          if (!b.parts.length) continue;
          const g = new Group();
          g.matrixAutoUpdate = false;
          // one merged mesh per material per body: a few draw calls instead of hundreds. Shadows are cast by a
          // separate, much coarser copy (one merged mesh per body, on the shadow-only layer)
          const batches = new Map<string, { material: Material; geos: BufferGeometry[] }>();
          const shadowGeos: BufferGeometry[] = [];
          const bake = (geometry: BufferGeometry, m: Matrix4, normals: boolean) => {
            const geo = new BufferGeometry();
            const src = geometry.index ? geometry.toNonIndexed() : geometry;
            geo.setAttribute('position', src.getAttribute('position').clone());
            if (normals) {
              if (src.getAttribute('normal')) geo.setAttribute('normal', src.getAttribute('normal').clone());
              else geo.computeVertexNormals();
            }
            return geo.applyMatrix4(m);
          };
          for (const p of b.parts) {
            const v = rigVisual(p.part);
            const m = instanceMatrix(p.inst);
            // a polyurethane plate: drawn on its bent shape (as its colliders are), not the flat catalog sheet
            const sh = p.part.plate ? plateShape(p.inst.instanceId) : null;
            if (p.part.plate && v.meshes.length) {
              const pm = plateMesh(p.part, sh && !sh.field.flat ? sh.field : null);
              const geo = new BufferGeometry();
              geo.setAttribute('position', new BufferAttribute(pm.position, 3));
              geo.setAttribute('normal', new BufferAttribute(pm.normal, 3));
              const mat0 = v.meshes[0].material;
              const mat = Array.isArray(mat0) ? mat0[0] : mat0;
              (batches.get(mat.uuid) ?? batches.set(mat.uuid, { material: mat, geos: [] }).get(mat.uuid)!).geos.push(geo.applyMatrix4(m));
              continue;
            }
            for (const vm of v.meshes) {
              const { material } = vm;
              // surgical tubing: only the holder here; the tubes are drawn bent (below)
              if (p.part.tubing && (material as MeshStandardMaterial).color?.getHexString() !== new Color(TUBING_HOLDER_COLOR).getHexString()) continue;
              const mat = Array.isArray(material) ? material[0] : material;
              (batches.get(mat.uuid) ?? batches.set(mat.uuid, { material: mat, geos: [] }).get(mat.uuid)!).geos.push(bake(drawGeometry(vm), m, true));
            }
          }
          const mergeAll = (geos: BufferGeometry[]) => {
            const merged = geos.length > 1 ? mergeGeometries(geos, false) : geos[0];
            if (merged && geos.length > 1) for (const x of geos) x.dispose();
            return merged ? [merged] : geos;
          };
          for (const { material, geos } of batches.values())
            for (const geo of mergeAll(geos)) {
              const mesh = new Mesh(geo, material);
              mesh.matrixAutoUpdate = false;
              g.add(mesh);
            }
          for (const geo of shadowGeos.length ? mergeAll(shadowGeos) : []) {
            const mesh = new Mesh(geo, shadowCasterMat);
            mesh.matrixAutoUpdate = false;
            mesh.castShadow = true;
            mesh.layers.set(SHADOW_LAYER);
            g.add(mesh);
          }
          scene.add(g);
          groups.set(b.id, g);
        }
        const S = new Matrix4().makeScale(MM, MM, MM);
        // Limelight 3A: its own camera at the lens (real FOV), an outline of what it sees, and a small render target its
        // color pipeline reads back
        const lls = limelightsOf(r.bodies);
        setLlCount(lls.length);
        const llCam = limelightCamera();
        const llTarget = new WebGLRenderTarget(LL_PIPE_W, LL_PIPE_H);
        llTarget.texture.colorSpace = SRGBColorSpace;
        const llPx = new Uint8Array(LL_PIPE_W * LL_PIPE_H * 4);
        let llBlobsNow: Blob[] = [];
        let llT = 0;
        cam.layers.enable(LL_LAYER);
        const llFrustum = (() => {
          const L = 0.9; // m drawn
          const tx = Math.tan(((LIMELIGHT_3A.hFovDeg / 2) * Math.PI) / 180) * L, ty = Math.tan(((LIMELIGHT_3A.vFovDeg / 2) * Math.PI) / 180) * L;
          const c = [new Vector3(-tx, -ty, -L), new Vector3(tx, -ty, -L), new Vector3(tx, ty, -L), new Vector3(-tx, ty, -L)];
          const o = new Vector3();
          const pts = [o, c[0], o, c[1], o, c[2], o, c[3], c[0], c[1], c[1], c[2], c[2], c[3], c[3], c[0]];
          const g = new BufferGeometry().setFromPoints(pts);
          const line = new LineSegments(g, new LineBasicMaterial({ color: 0x39ff6a, transparent: true, opacity: 0.55 }));
          line.layers.set(LL_LAYER);
          line.visible = false;
          scene.add(line);
          return line;
        })();
        cleanup.push(() => {
          llTarget.dispose();
          llFrustum.geometry.dispose();
        });
        // chains: links ride round the sprockets as they turn
        const chainMeshes = r.chains.map((c) => {
          const k = chainKind(c.rc.chain.sku);
          const mesh = new InstancedMesh(linkGeometry(k), new MeshStandardMaterial({ color: k.tread?.pad ?? k.color, metalness: k.tread ? 0.05 : 0.35, roughness: k.tread ? 0.85 : 0.5 }), c.rc.links);
          mesh.frustumCulled = false;
          mesh.castShadow = true;
          scene.add(mesh);
          return { c, mesh };
        });
        const syncChains = (cm: Matrix4) => {
          for (const { c, mesh } of chainMeshes) {
            // the frame the sprocket axles are fixed in, and how far the chain has moved (sprocket angle × radius)
            const ba = r.bodies[c.a], bb = r.bodies[c.b];
            const lead = sim.moving.get(c.a) ? ba : sim.moving.get(c.b) ? bb : null;
            const frame = sim.bodyWorld(lead?.parent ?? ba.parent ?? sim.chassisId, cm).clone().multiply(S);
            let phase = 0;
            if (lead) {
              const m = sim.moving.get(lead.id)!;
              const sp = lead === ba ? c.rc.a : c.rc.b;
              phase = m.angle * sp.r * (Math.sign(m.axis.dot(sp.d)) || 1) * (lead === ba ? 1 : Math.sign(c.rc.a.d.dot(c.rc.b.d)) || 1);
            }
            chainLinkMatrices(c.rc, phase, frame).forEach((m, i) => mesh.setMatrixAt(i, m));
            mesh.instanceMatrix.needsUpdate = true;
          }
        };

        // surgical tubing: each piece is a chain of short cylinders following its bend
        const SEG = 12;
        const tubeMesh = sim.tubes.length ? new InstancedMesh(new CylinderGeometry(1, 1, 1, 10, 1), new MeshStandardMaterial({ roughness: 0.5, metalness: 0 }), sim.tubes.length * SEG) : null;
        if (tubeMesh) {
          tubeMesh.frustumCulled = false;
          tubeMesh.castShadow = true;
          const latex = new Color('#d39a5b'), silicone = new Color('#c9cdd4');
          sim.tubes.forEach((t, k) => {
            for (let i = 0; i < SEG; i++) tubeMesh.setColorAt(k * SEG + i, t.silicone ? silicone : latex);
          });
          scene.add(tubeMesh);
        }
        const segM = new Matrix4(), segQ = new Quaternion(), segS = new Vector3(), segD = new Vector3(), segP = new Vector3(), Y = new Vector3(0, 1, 0);
        const syncTubes = (cm: Matrix4) => {
          if (!tubeMesh) return;
          sim.tubes.forEach((t, k) => {
            const pts = sim.tubePoints(t, t.phi, SEG, cm);
            for (let i = 0; i < SEG; i++) {
              segD.subVectors(pts[i + 1], pts[i]);
              const len = segD.length();
              segP.addVectors(pts[i], pts[i + 1]).multiplyScalar(0.5);
              segQ.setFromUnitVectors(Y, segD.multiplyScalar(1 / Math.max(1e-9, len)));
              segS.set(t.rad, len * 1.08, t.rad);
              tubeMesh.setMatrixAt(k * SEG + i, segM.compose(segP, segQ, segS));
            }
          });
          tubeMesh.instanceMatrix.needsUpdate = true;
        };

        // game elements
        const ballGeo = { pollen: new SphereGeometry(ELEMENTS.pollen.r, 22, 14), nectar: new SphereGeometry(ELEMENTS.nectar.r, 24, 16) };
        const ballMat = {
          pollen: new MeshStandardMaterial({ color: ELEMENTS.pollen.color, roughness: 0.55 }),
          nectarRed: new MeshStandardMaterial({ color: 0xd8262c, roughness: 0.5 }),
          nectarBlue: new MeshStandardMaterial({ color: 0x2459d6, roughness: 0.5 }),
        };
        const balls = new Map<number, Mesh>();
        const syncBalls = () => {
          for (const e of sim.elements)
            if (!balls.has(e.id)) {
              const m = new Mesh(e.kind === 'pollen' ? ballGeo.pollen : ballGeo.nectar, ballMat[e.kind]);
              m.castShadow = true;
              scene.add(m);
              balls.set(e.id, m);
            }
          for (const [id, m] of balls)
            if (!sim.elements.some((e) => e.id === id)) {
              scene.remove(m);
              balls.delete(id);
            }
        };
        spawnRef.current = (k, n) => {
          for (let i = 0; i < n; i++) sim.addElement(k);
          syncBalls();
        };
        // ---------------------------------------------------------- match practice
        const match = matchRef.current;
        match.stop();
        let bot: DefenseBot | null = null;
        let botMesh: Mesh | null = null;
        const dropBot = () => {
          bot?.dispose();
          bot = null;
          if (botMesh) scene.remove(botMesh);
          botMesh = null;
        };
        matchCtl.current = {
          start: () => {
            if (!sim.game) return;
            dropBot();
            const o = matchOptsRef.current;
            match.start(sim, o.alliance, () => {
              for (const e of gameLayout()) sim.addElement(e.kind, e.p);
            });
            if (o.defense) {
              bot = new DefenseBot(sim, o.alliance);
              const pose = bot.pose();
              botMesh = new Mesh(new BoxGeometry(pose.half * 2, pose.h, pose.half * 2), new MeshStandardMaterial({ color: bot.alliance === 'red' ? 0xb3262b : 0x2251c4, roughness: 0.6 }));
              const bumper = new Mesh(new BoxGeometry(pose.half * 2 + 0.03, 0.08, pose.half * 2 + 0.03), new MeshStandardMaterial({ color: bot.alliance === 'red' ? 0xe5484d : 0x3e8bff, roughness: 0.7 }));
              bumper.position.y = -pose.h / 2 + 0.06;
              botMesh.add(bumper);
              scene.add(botMesh);
            }
            syncBalls();
            setMatchUi({ phase: match.phase, clock: match.clock(), score: match.totals(sim), event: null });
          },
          stop: () => {
            match.stop();
            dropBot();
            setMatchUi({ phase: 'idle', clock: '', score: null, event: null });
          },
        };
        cleanup.push(dropBot);
        // autonomous: run now (practice) or in AUTO (match)
        const strafes = ['mecanum', 'omni', 'x-drive', 'swerve'].includes(r.drive.kind);
        let runner: AutoRunner | null = null;
        let matchRunner: AutoRunner | null = null;
        autoCtl.current = {
          run: () => {
            if (match.running()) return;
            runner = new AutoRunner(sim, r, routineRef.current, strafes);
          },
          stop: () => {
            runner = null;
            setAutoStep(null);
          },
        };
        let eventUntil = 0;
        let eventText: string | null = null;
        // POLLEN / NECTAR placed in the CAD start where they were put; otherwise a starter set round the robot
        const placed = insts.filter((i) => gameElement(i.sku));
        for (const i of placed) {
          const g = gameElement(i.sku)!;
          sim.addElement(g.kind, new Vector3(i.position[0] * MM, Math.max(i.position[1] * MM, g.d * MM * 0.5 + 0.002), i.position[2] * MM).add(sim.spawn.p));
        }
        if (sim.game) for (const e of gameLayout()) sim.addElement(e.kind, e.p);
        else if (!placed.length) {
          for (let i = 0; i < 8; i++) sim.addElement('pollen');
          sim.addElement('nectarRed');
          sim.addElement('nectarBlue');
        }
        syncBalls();

        // click the floor to drop a POLLEN there (Shift = NECTAR)
        const ray = new Raycaster();
        const onClick = (e: MouseEvent) => {
          if (pickingRef.current && turretRef.current) {
            // pick the turret's front: click the part of the turret that points where shots go
            const rect = renderer.domElement.getBoundingClientRect();
            ray.setFromCamera(new Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), cam);
            const hit = ray.intersectObjects([...groups.values()], true)[0];
            if (!hit) return;
            const t = turretRef.current;
            const m = sim.moving.get(t.body)!;
            const local = hit.point.clone().applyMatrix4(sim.bodyWorld(t.body, sim.chassisMatrix()).clone().invert()).sub(m.pivot);
            local.addScaledVector(m.axis, -local.dot(m.axis));
            if (local.lengthSq() < 1e-6) return;
            local.normalize();
            try {
              localStorage.setItem(t.key, JSON.stringify(local.toArray()));
            } catch {
              /* private mode */
            }
            setTurret({ ...t, front: local, guessed: false });
            setPicking(false);
            return;
          }
          if (!e.altKey) return;
          const rect = renderer.domElement.getBoundingClientRect();
          ray.setFromCamera(new Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), cam);
          const hit = ray.intersectObject(floor)[0];
          if (!hit) return;
          sim.addElement(e.shiftKey ? 'nectarRed' : 'pollen', new Vector3(hit.point.x, 0.25, hit.point.z));
          syncBalls();
        };
        renderer.domElement.addEventListener('click', onClick);

        // ---------------------------------------------------------- input
        const keys = new Set<string>();
        const onDown = (e: KeyboardEvent) => {
          const t = e.target as HTMLElement;
          if (t && ((t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range') || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
          const k = e.key.toLowerCase();
          if (k === 'escape') return;
          keys.add(k);
          if (e.repeat) return;
          // Enter: start a match on the game field (again: stop it)
          if (k === 'enter' && sim.game) {
            if (match.running()) matchCtl.current.stop();
            else matchCtl.current.start();
            return;
          }
          // spinners toggle: first key = forward on/off, second = reverse on/off
          controlsRef.current.forEach((a, i) => {
            const pair = KEY_PAIRS[i];
            if (!pair || !speedCtl(a)) return;
            const mag = lastMag.current[a.id] ?? 1;
            if (k === pair[0]) setToggles((s) => ({ ...s, [a.id]: (s[a.id] ?? 0) > 0 ? 0 : mag }));
            if (k === pair[1]) setToggles((s) => ({ ...s, [a.id]: (s[a.id] ?? 0) < 0 ? 0 : -mag }));
          });
          if (k === 'backspace') sim.resetRobot();
          if (k === 'v' && sim.game && turretRef.current) setAim((a) => ({ ...a, on: !a.on }));
          if (k === 'p') setPaused((v) => !v);
          if (k === '.' && pausedRef.current) stepOnce.current += 4; // one frame at 30 fps
          if (['w', 'a', 's', 'd', 'q', 'e', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
        };
        const onUp = (e: KeyboardEvent) => keys.delete(e.key.toLowerCase());
        const onBlur = () => keys.clear();
        window.addEventListener('keydown', onDown);
        window.addEventListener('keyup', onUp);
        window.addEventListener('blur', onBlur);

        const dz = (x: number) => (Math.abs(x) < 0.12 ? 0 : (x - Math.sign(x) * 0.12) / 0.88);
        const read = (): Commands => {
          const has = (...k: string[]) => k.some((x) => keys.has(x));
          let fwd = (has('w', 'arrowup') ? 1 : 0) - (has('s', 'arrowdown') ? 1 : 0);
          let strafe = (has('d') ? 1 : 0) - (has('a') ? 1 : 0);
          let turn = (has('e', 'arrowright') ? 1 : 0) - (has('q', 'arrowleft') ? 1 : 0);
          const slow = keys.has('shift') ? 0.4 : 1;
          const act: Record<number, number> = {};
          const target: Record<number, number> = {};
          const gp = navigator.getGamepads?.().find((g) => g && g.connected);
          if (gp) {
            fwd += -dz(gp.axes[1] ?? 0);
            strafe += dz(gp.axes[0] ?? 0);
            turn += dz(gp.axes[2] ?? 0);
          }
          controlsRef.current.forEach((a, i) => {
            const pair = KEY_PAIRS[i];
            let u = 0;
            if (a.role === 'spinner') u = (togglesRef.current[a.id] ?? 0) * (sim.inSign[a.id] ?? 1);
            else if (speedCtl(a)) u = togglesRef.current[a.id] ?? 0;
            else if (pair) u = (keys.has(pair[0]) ? 1 : 0) - (keys.has(pair[1]) ? 1 : 0);
            if (gp) {
              const b = (n: number) => gp.buttons[n]?.value ?? 0;
              const padU = [b(7) - b(6), b(12) - b(13), b(5) - b(4), b(3) - b(0), b(2) - b(1)][i] ?? 0;
              if (Math.abs(padU) > 0.1) u = a.role === 'spinner' ? padU * (sim.inSign[a.id] ?? 1) : padU;
            }
            if (angleCtl(a)) {
              // position servo: keys / pad nudge the angle it holds, at the servo's own speed
              if (Math.abs(u) > 0.1) {
                const half = (a.rangeDeg ?? 300) / 2;
                const step = ((a.role === 'turret' ? 120 : a.degPerS ?? 290) / 60) * u * slow;
                const cur = targetsRef.current[a.id] ?? 0;
                const next = a.role === 'turret' ? wrap180(cur + step) : Math.max(-half, Math.min(half, cur + step));
                targetsRef.current = { ...targetsRef.current, [a.id]: next };
                setTargets(targetsRef.current);
              }
              target[a.id] = targetsRef.current[a.id] ?? 0;
              return;
            }
            act[a.id] = Math.max(-1, Math.min(1, u)) * (armLike(a) && !speedCtl(a) ? 0.6 * slow : 1);
          });
          const t = turretRef.current;
          if (t && aimRef.current.on && sim.game) {
            const i = controlsRef.current.findIndex((a) => a.id === t.act);
            const pair = KEY_PAIRS[i];
            const manual = pair && (keys.has(pair[0]) || keys.has(pair[1]));
            const g = aimGeom();
            if (g && !manual) {
              const a = r.actuators[t.act];
              if (a.role === 'turret') {
                // the turntable angle that points the front at the target (the dial follows it)
                const want = wrap180(((g.m.angle + g.err * (Math.sign(g.axisY) || 1)) * 180) / Math.PI);
                target[t.act] = want;
                if (Math.abs((targetsRef.current[t.act] ?? 0) - want) > 0.5) {
                  targetsRef.current = { ...targetsRef.current, [t.act]: want };
                  setTargets(targetsRef.current);
                }
              } else {
                const d = r.bodies[t.body].drive!;
                const wmax = Math.abs(a.freeRadS * d.ratio) || 1;
                // power → turn rate about world up; full speed until ~0.12 s from the target, then ease in
                const k = Math.sign(a.freeRadS * d.ratio * g.axisY) || 1;
                const u = Math.max(-1, Math.min(1, g.err / (wmax * 0.12)));
                act[t.act] = Math.abs(g.err) < 0.004 ? 0 : u * k;
              }
            }
          }
          const c = (x: number) => Math.max(-1, Math.min(1, x)) * slow;
          return { fwd: c(fwd), strafe: c(strafe), turn: c(turn) * 0.8, act, target };
        };

        // ---------------------------------------------------------- loop
        const resize = () => {
          const w = el.clientWidth, h = el.clientHeight;
          renderer.setSize(w, h, false);
          renderer.domElement.style.width = '100%';
          renderer.domElement.style.height = '100%';
          cam.aspect = w / Math.max(1, h);
          cam.updateProjectionMatrix();
        };
        resize();
        const ro = new ResizeObserver(resize);
        ro.observe(el);
        let last = performance.now();
        let acc = 0;
        let teleT = 0;
        const prevChassis = new Vector3();
        const cm = new Matrix4();
        let stepMs = 0;
        const tick = () => {
          raf = requestAnimationFrame(tick);
          const now = performance.now();
          if (!pausedRef.current) acc += Math.min(0.1, (now - last) / 1000) * rateRef.current;
          else if (stepOnce.current > 0) {
            acc += stepOnce.current / 120;
            stepOnce.current = 0;
          }
          last = now;
          const cmd = read();
          let steps = 0;
          // at most 4 physics steps a frame: if the computer can't keep up, the sim slows down a little instead of
          // the frame rate collapsing (catching up costs more steps, which makes the next frame later still)
          // (when a step is expensive — a robot shoving a pile of balls — at most 2 a frame: the frame rate stays up and
          // the sim runs a touch slower than real time for those moments, instead of everything stuttering)
          const maxSteps = stepMs > 5 ? 2 : 4;
          while (acc >= 1 / 120 && steps < maxSteps) {
            const t0 = performance.now();
            // match: the robot is held outside AUTO / TELEOP; in AUTO it runs its autonomous routine (if any)
            let cmdNow = cmd;
            if (runner) {
              if (runner.done) {
                runner = null;
                setAutoStep(null);
              } else cmdNow = runner.cmd(1 / 120);
            }
            if (match.phase !== 'auto') matchRunner = null;
            if (match.running() && match.phase !== 'teleop') {
              if (match.phase === 'auto' && !matchRunner && routineRef.current.steps.length) matchRunner = new AutoRunner(sim, r, routineRef.current, strafes);
              cmdNow = match.phase === 'auto' && matchRunner && !matchRunner.done ? matchRunner.cmd(1 / 120) : { fwd: 0, strafe: 0, turn: 0, act: {}, target: cmd.target };
            }
            if (bot && match.running()) bot.update(1 / 120);
            sim.step(cmdNow, 1 / 120);
            if (match.phase !== 'idle') match.update(sim, 1 / 120);
            stepMs = stepMs * 0.9 + (performance.now() - t0) * 0.1;
            acc -= 1 / 120;
            steps++;
          }
          if (steps === maxSteps) acc = Math.min(acc, 1 / 120);
          setPad(!!navigator.getGamepads?.().some((g) => g && g.connected));
          if (balls.size !== sim.elements.length) syncBalls();
          // poses
          sim.chassisMatrix(cm);
          for (const [id, g] of groups) {
            g.matrix.copy(sim.bodyWorld(id, cm)).multiply(S);
            g.matrixWorldNeedsUpdate = true;
          }
          syncChains(cm);
          gameVis?.update();
          const ag = turretRef.current && sim.game ? aimGeom() : null;
          aimLine.visible = !!ag;
          toTarget.visible = !!ag && aimRef.current.on;
          if (ag) {
            const p0 = ag.pivot.clone().setY(ag.pivot.y + 0.02);
            aimLine.geometry.setFromPoints([p0, p0.clone().addScaledVector(ag.fw, 0.6)]);
            toTarget.geometry.setFromPoints([p0, ag.tgt]);
            toTarget.computeLineDistances();
          }
          syncTubes(cm);
          if (bot && botMesh) {
            const bp = bot.pose();
            botMesh.position.copy(bp.p);
            botMesh.quaternion.copy(bp.q);
          }
          for (const e of sim.elements) {
            const m = balls.get(e.id);
            if (!m) continue;
            const p = e.body.translation(), q = e.body.rotation();
            m.position.set(p.x, p.y, p.z);
            m.quaternion.set(q.x, q.y, q.z, q.w);
          }
          // follow camera: move the orbit target (and camera) with the robot
          const c = sim.com.clone().applyMatrix4(cm);
          if (followRef.current) {
            const d = c.clone().sub(prevChassis);
            if (prevChassis.lengthSq() > 0) {
              cam.position.add(d);
              orbit.target.add(d);
            } else orbit.target.copy(c);
          }
          prevChassis.copy(c);
          orbit.update();
          const llOn = llRef.current.on && lls.length > 0;
          const llSel = lls[Math.min(llRef.current.idx, lls.length - 1)];
          if (llSel) {
            poseLimelight(llCam, sim.bodyWorld(llSel.body, cm), llSel.inst, MM);
            llFrustum.position.copy(llCam.position);
            llFrustum.quaternion.copy(llCam.quaternion);
          }
          llFrustum.visible = llOn;
          renderer.render(scene, cam);
          if (llOn) {
            // its color pipeline, ~10× a second, on what it actually sees (so it can't see through the robot)
            if (now - llT > 100) {
              llT = now;
              renderer.setRenderTarget(llTarget);
              renderer.render(scene, llCam);
              renderer.readRenderTargetPixels(llTarget, 0, 0, LL_PIPE_W, LL_PIPE_H, llPx);
              renderer.setRenderTarget(null);
              llBlobsNow = findBlobs(llPx, LL_PIPE_W, LL_PIPE_H, llRef.current.pipe);
            }
            // the view, top right of the canvas
            const W = el.clientWidth, H = el.clientHeight;
            const x = W - LL_W - 12, y = H - LL_H - 12;
            renderer.setScissorTest(true);
            renderer.setScissor(x, y, LL_W, LL_H);
            renderer.setViewport(x, y, LL_W, LL_H);
            renderer.render(scene, llCam);
            renderer.setScissorTest(false);
            renderer.setViewport(0, 0, W, H);
          }
          if (match.phase !== 'idle') {
            const ev = match.events.shift();
            if (ev) {
              eventText = ev;
              eventUntil = now + 2200;
            }
            if (now > eventUntil) eventText = null;
          }
          if (now - teleT > 120) {
            teleT = now;
            setTele(sim.telemetry());
            setLlBlobs(llRef.current.on && lls.length ? llBlobsNow.slice(0, 6) : []);
            const running = runner ?? (match.phase === 'auto' ? matchRunner : null);
            setAutoStep(running && !running.done ? running.step : null);
            if (!running) {
              const p = robotPose(sim);
              setAutoStart((o) => (o && Math.abs(o.x - p.x) < 0.3 && Math.abs(o.y - p.y) < 0.3 && Math.abs(o.h - p.h) < 1 ? o : p));
            }
            if (match.phase !== 'idle') {
              const sc = match.final ?? match.totals(sim);
              setMatchUi({ phase: match.phase, clock: match.clock(), score: sc, event: eventText });
              if (match.phase === 'post' && match.final) {
                const mine = match.final[match.alliance].total;
                try {
                  const prev = Number(localStorage.getItem('ignite3d-best-match') ?? '-1');
                  if (mine > prev) {
                    localStorage.setItem('ignite3d-best-match', String(mine));
                    setBest(mine);
                  }
                } catch {
                  /* private mode */
                }
              }
            }
            if (sim.game) {
              setScore(sim.game.score(sim.elements.map((e) => { const p = e.body.translation(); return new Vector3(p.x, p.y, p.z); })));
              const ag = turretRef.current ? aimGeom() : null;
              setAimErr(ag ? (ag.err * 180) / Math.PI : null);
            }
          }
        };
        // first frame: frame the robot
        const c0 = sim.com.clone().applyMatrix4(sim.chassisMatrix());
        orbit.target.copy(c0);
        // behind the robot's front (W drives away from you), whichever CAD direction that is
        const back = sim.frontAxes().fwd.clone().transformDirection(sim.chassisMatrix()).setY(0).normalize().multiplyScalar(-1.1);
        cam.position.copy(c0).add(new Vector3(back.x, 0.75, back.z));
        prevChassis.copy(c0);
        raf = requestAnimationFrame(tick);
        setStatus({ phase: 'ready', msg: '' });
        (window as unknown as { __igniteSim?: unknown }).__igniteSim = { sim, rig: r, llCam, lls, llBlobs: () => llBlobsNow, keys, read, cam, orbit, setFollow, renderer, scene, Plane, groups, match, matchCtl, bot: () => bot, autoCtl };

        cleanup.push(() => {
          ro.disconnect();
          window.removeEventListener('keydown', onDown);
          window.removeEventListener('keyup', onUp);
          window.removeEventListener('blur', onBlur);
          renderer.domElement.removeEventListener('click', onClick);
          orbit.dispose();
          renderer.dispose();
          renderer.domElement.remove();
          tex.dispose();
          sim.dispose();
          delete (window as unknown as { __igniteSim?: unknown }).__igniteSim;
        });
      } catch (e) {
        console.error(e);
        if (!disposed) setStatus({ phase: 'error', msg: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      cleanup.forEach((f) => f());
      simRef.current = null;
    };
  }, [rolesKey, fieldMode]);

  const driveLabel = rig ? DRIVE_LABEL[rig.drive.kind] : '';
  const canStrafe = rig && ['mecanum', 'omni', 'x-drive', 'swerve'].includes(rig.drive.kind);

  return (
    <div data-testid="sim" className="dark fixed inset-0 z-50 flex bg-[#1b1d22] text-[13px] text-white">
      <div ref={host} className="relative min-w-0 flex-1" data-testid="sim-view">
        {status.phase !== 'ready' && (
          <div className="absolute inset-0 grid place-items-center">
            <div className="flex max-w-md flex-col items-center gap-3 text-center" data-testid="sim-status">
              {status.phase === 'loading' ? <Loader2 className="animate-spin text-accent" size={28} /> : <X className="text-red-400" size={28} />}
              <div className={status.phase === 'error' ? 'text-red-300' : 'text-white/80'}>{status.msg}</div>
              {status.phase === 'error' && <Btn onClick={close}>Back to CAD</Btn>}
            </div>
          </div>
        )}
        {status.phase === 'ready' && matchUi.phase !== 'idle' && (
          <MatchOverlay ui={matchUi} alliance={matchOpts.alliance} />
        )}
        {status.phase === 'ready' && tele && (
          <div className="pointer-events-none absolute bottom-3 left-3 rounded-md bg-black/55 px-3 py-2 font-mono text-[12px] leading-5 num" data-testid="sim-tele">
            <div>{(tele.speed / 0.0254 / 12).toFixed(1)} ft/s · heading {tele.heading.toFixed(0)}°</div>
            <div data-testid="sim-held">
              Holding {tele.held.pollen} POLLEN · {tele.held.nectar} NECTAR
            </div>
            {(paused || rate !== 1) && <div className="text-sky-300">{paused ? 'Paused — P resumes, . steps' : `Slow motion ${rate === 0.5 ? '½' : '¼'}×`}</div>}
            {tele.tipped && <div className="text-red-300">Tipped over — press Backspace to reset</div>}
          </div>
        )}
        {status.phase === 'ready' && llCount > 0 && ll.on && <LimelightOverlay blobs={llBlobs} pipe={ll.pipe} />}
      </div>

      <aside className="flex w-[330px] shrink-0 flex-col gap-3 overflow-y-auto border-l border-white/10 bg-[#202329] p-4" data-testid="sim-panel">
        <div className="flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2 text-[15px] font-semibold">
              Live Test <span className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-bold tracking-wide">BETA</span>
            </div>
            <div className="text-[11.5px] text-white/55">Drive your robot and try its mechanisms.</div>
          </div>
          <Btn tone="ghost" aria-label="Close Live Test" data-testid="sim-close" onClick={close}>
            <X size={16} />
          </Btn>
        </div>

        {rig && (
          <>
            <section className="rounded-lg bg-white/5 p-3">
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-white/50">Drive</span>
                <span className="text-[12px]" data-testid="sim-drive-kind">
                  {driveLabel}
                  {rig.drive.motors ? ` · ${rig.drive.motors} motor${rig.drive.motors > 1 ? 's' : ''}` : ''}
                </span>
              </div>
              {rig.drive.motors > 0 ? (
                <ul className="space-y-0.5 text-[12px] text-white/75">
                  <li>
                    <Kbd>W</Kbd>
                    <Kbd>S</Kbd> forward / back · <Kbd>Q</Kbd>
                    <Kbd>E</Kbd> turn
                  </li>
                  <li className={canStrafe ? '' : 'text-white/35'}>
                    <Kbd>A</Kbd>
                    <Kbd>D</Kbd> strafe{canStrafe ? '' : ' (this drivetrain can’t)'}
                  </li>
                  <li>
                    <Kbd>Shift</Kbd> slow · <Kbd>⌫</Kbd> reset robot · <Kbd>P</Kbd> pause
                  </li>
                </ul>
              ) : (
                <p className="text-[12px] text-amber-200">No powered wheels on the floor yet.</p>
              )}
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Btn data-testid="sim-front" onClick={() => setFrontYaw((y) => (y + Math.PI / 2) % (2 * Math.PI))} title="Change which side of the robot is the front">
                  Front ↻ {(((Math.round((frontYaw * 180) / Math.PI) % 360) + 360) % 360)}°
                </Btn>
                <Btn active={follow} onClick={() => setFollow((f) => !f)}>
                  Follow cam
                </Btn>
                <Btn onClick={() => simRef.current?.resetRobot()}>
                  <RotateCcw size={13} /> Reset
                </Btn>
                <Btn data-testid="sim-rate" active={rate !== 1} onClick={() => setRate((r) => (r === 1 ? 0.5 : r === 0.5 ? 0.25 : 1))} title="Slow motion: watch tubing and intakes up close">
                  Speed {rate === 1 ? '1' : rate === 0.5 ? '½' : '¼'}×
                </Btn>
                <Btn data-testid="sim-pause" active={paused} onClick={() => setPaused((v) => !v)} title="Pause (P); while paused, . steps one frame">
                  {paused ? 'Resume' : 'Pause'}
                </Btn>
              </div>
              {tele && rig.drive.motors > 0 && (
                <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11.5px] text-white/60 num">
                  {rig.actuators
                    .filter((a) => a.role === 'drive')
                    .map((a) => (
                      <Meter key={a.id} label={simRef.current?.driveLabel(a.id) ?? a.label.replace('Drive ', '')} v={tele.motors[a.id] ?? 0} />
                    ))}
                </div>
              )}
            </section>

            <section className="rounded-lg bg-white/5 p-3" data-testid="sim-field">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-white/50">Field</span>
                <div className="flex gap-1">
                  <Btn data-testid="sim-field-practice" active={fieldMode === 'practice'} onClick={() => setFieldMode('practice')} title="Empty 8 × 8 ft of tiles">
                    Practice
                  </Btn>
                  <Btn data-testid="sim-field-game" active={fieldMode === 'game'} onClick={() => setFieldMode('game')} title="The full BIOBUZZ field: HIVES, FLOWERS, POLLEN and NECTAR">
                    Game field
                  </Btn>
                </div>
              </div>
              {fieldMode === 'game' && score && (
                <div className="grid grid-cols-2 gap-x-3 text-[11.5px] text-white/70 num" data-testid="sim-score">
                  <div><span className="text-red-300">Red HIVE</span> · {score.cells[0]} in · {score.tips[0]} tips</div>
                  <div><span className="text-sky-300">Blue HIVE</span> · {score.cells[1]} in · {score.tips[1]} tips</div>
                  <div className="col-span-2">FLOWERS · {score.flowers.join(' / ')}</div>
                </div>
              )}
              {fieldMode === 'game' && (
                <div className="mt-2 border-t border-white/10 pt-2" data-testid="sim-match">
                  <div className="flex items-center justify-between">
                    <span className="font-medium">Match practice</span>
                    {best !== null && <span className="text-[11px] text-white/50 num">best {best}</span>}
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1">
                    <Btn data-testid="sim-match-red" active={matchOpts.alliance === 'red'} disabled={matchUi.phase !== 'idle' && matchUi.phase !== 'post'} onClick={() => setMatchOpts((o) => ({ ...o, alliance: 'red' }))}>
                      <span className="text-red-300">Red</span>
                    </Btn>
                    <Btn data-testid="sim-match-blue" active={matchOpts.alliance === 'blue'} disabled={matchUi.phase !== 'idle' && matchUi.phase !== 'post'} onClick={() => setMatchOpts((o) => ({ ...o, alliance: 'blue' }))}>
                      <span className="text-sky-300">Blue</span>
                    </Btn>
                    <label className="ml-1 flex items-center gap-1 text-[11.5px] text-white/70">
                      <input type="checkbox" data-testid="sim-match-defense" checked={matchOpts.defense} onChange={(e) => setMatchOpts((o) => ({ ...o, defense: e.target.checked }))} />
                      defence robot
                    </label>
                  </div>
                  {matchUi.phase === 'idle' || matchUi.phase === 'post' ? (
                    <Btn className="mt-1.5" tone="accent" data-testid="sim-match-start" onClick={() => matchCtl.current.start()}>
                      {matchUi.phase === 'post' ? 'Play again' : 'Start match'} <Kbd>↵</Kbd>
                    </Btn>
                  ) : (
                    <Btn className="mt-1.5" data-testid="sim-match-stop" onClick={() => matchCtl.current.stop()}>
                      Stop match <Kbd>↵</Kbd>
                    </Btn>
                  )}
                  <div className="mt-1 text-[10.5px] text-white/40">
                    0:30 AUTO ({routine.steps.length ? `runs your ${routine.steps.length}-step autonomous` : 'no autonomous yet: the robot waits'}), 0:08, 2:00 TELEOP. Scored by the BIOBUZZ manual: LEAVE 3, PARK 5, TIP 20, up CELL 2, FLOWER 2, bottom NECTAR 5, GARDEN 1.
                  </div>
                  {matchUi.phase === 'post' && matchUi.score && (
                    <table className="mt-2 w-full text-[11.5px] num" data-testid="sim-match-results">
                      <thead>
                        <tr className="text-white/50">
                          <th className="text-left font-normal" />
                          <th className="text-right font-normal text-red-300">Red</th>
                          <th className="text-right font-normal text-sky-300">Blue</th>
                        </tr>
                      </thead>
                      <tbody>
                        {SCORE_ROWS.map(([label, k]) => (
                          <tr key={k}>
                            <td className="text-white/60">{label}</td>
                            <td className="text-right">{matchUi.score!.red[k]}</td>
                            <td className="text-right">{matchUi.score!.blue[k]}</td>
                          </tr>
                        ))}
                        <tr className="border-t border-white/15 font-semibold">
                          <td>Total</td>
                          <td className="text-right text-red-300" data-testid="sim-match-red-total">{matchUi.score.red.total}</td>
                          <td className="text-right text-sky-300">{matchUi.score.blue.total}</td>
                        </tr>
                      </tbody>
                    </table>
                  )}
                </div>
              )}
              {turret && fieldMode === 'game' && (
                <div className="mt-2 border-t border-white/10 pt-2" data-testid="sim-turret">
                  <div className="flex items-center justify-between">
                    <span className="font-medium">Turret aim</span>
                    <span className="font-mono text-[11.5px] text-white/60 num">{aimErr === null ? '' : Math.abs(aimErr) < 0.5 ? 'on target' : `${aimErr > 0 ? '+' : ''}${aimErr.toFixed(0)}° off`}</span>
                  </div>
                  <div className="mt-1 text-[11px] text-white/50">
                    Front {turret.guessed ? '(a guess — the orange line)' : '(picked)'} ·{' '}
                    <button type="button" data-testid="sim-turret-pick" className={`underline ${picking ? 'text-accent' : 'text-white/80'}`} onClick={() => setPicking((v) => !v)}>
                      {picking ? 'now click the turret where it shoots from…' : 'pick front'}
                    </button>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {AIM_TARGETS.map((t) => (
                      <Btn key={t.k} data-testid={`sim-aim-${t.k}`} active={aim.target === t.k} onClick={() => setAim((a) => ({ ...a, target: t.k }))}>
                        {t.label}
                      </Btn>
                    ))}
                  </div>
                  <Btn className="mt-1.5" data-testid="sim-autoaim" tone={aim.on ? 'accent' : 'default'} onClick={() => setAim((a) => ({ ...a, on: !a.on }))}>
                    Auto-align {aim.on ? 'ON' : 'off'} <Kbd>V</Kbd>
                  </Btn>
                  <div className="mt-1 text-[10.5px] text-white/40">Turns the turret so its front points at the target (its keys still move it by hand).</div>
                </div>
              )}
              {turret && fieldMode === 'practice' && <p className="mt-1 text-[11px] text-white/45">Switch to the game field to pick the turret’s front and let it auto-align on a HIVE or FLOWER.</p>}
            </section>

            {rig.drive.motors > 0 && (
              <AutoPanel
                routine={routine}
                setRoutine={setRoutine}
                mechs={controls.filter((a) => a.role !== 'turret').map((a) => a.label)}
                hasTurret={controls.some((a) => a.role === 'turret')}
                canStrafe={!!canStrafe}
                start={autoStart}
                runningStep={autoStep}
                onRun={() => autoCtl.current.run()}
                onStop={() => autoCtl.current.stop()}
                game={fieldMode === 'game'}
              />
            )}

            {llCount > 0 && (
              <section className="rounded-lg bg-white/5 p-3" data-testid="sim-limelight">
                <div className="flex items-center justify-between">
                  <span className="font-medium">Limelight 3A</span>
                  <label className="flex items-center gap-1.5 text-[12px] text-white/75">
                    <input type="checkbox" data-testid="sim-limelight-on" checked={ll.on} onChange={(e) => setLl((o) => ({ ...o, on: e.target.checked }))} />
                    Camera view
                  </label>
                </div>
                <div className="mt-1 text-[11.5px] text-white/55">
                  FOV {LIMELIGHT_3A.hFovDeg}° × {LIMELIGHT_3A.vFovDeg}° · {LIMELIGHT_3A.res[0]}×{LIMELIGHT_3A.res[1]} @ {LIMELIGHT_3A.fps} fps (limelightvision.io)
                </div>
                {llCount > 1 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {Array.from({ length: llCount }, (_, i) => (
                      <Btn key={i} data-testid="sim-limelight-pick" active={ll.idx === i} onClick={() => setLl((o) => ({ ...o, idx: i }))}>
                        Camera {i + 1}
                      </Btn>
                    ))}
                  </div>
                )}
                <label className="mt-2 flex items-center justify-between gap-2 text-[12px] text-white/75">
                  Color pipeline
                  <select
                    data-testid="sim-limelight-pipe"
                    className="rounded bg-black/40 px-1.5 py-1 text-[12px] text-white"
                    value={ll.pipe}
                    onChange={(e) => setLl((o) => ({ ...o, pipe: e.target.value as Pipeline }))}
                  >
                    {PIPELINES.map((p) => (
                      <option key={p.k} value={p.k}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>
              </section>
            )}
            <section className="rounded-lg bg-white/5 p-3" data-testid="sim-mechanisms">
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-white/50">Mechanisms</div>
              {controls.length || rig.bodies.some((b) => b.passive) ? (
                <ul className="space-y-2.5">
                  {controls.map((a, i) => {
                    const pair = KEY_PAIRS[i];
                    const on = toggles[a.id] ?? 0;
                    const pct = Math.round(on * 100);
                    const setPower = (v: number) => {
                      if (v) lastMag.current[a.id] = Math.abs(v);
                      setToggles((s) => ({ ...s, [a.id]: v }));
                    };
                    return (
                      <li key={a.id} data-testid="sim-mech" data-role={a.role}>
                        <div className="min-w-0">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="truncate font-medium">{a.label}</span>
                            {speedCtl(a) && (
                              <span className={`shrink-0 font-mono text-[11.5px] num ${pct ? 'text-white' : 'text-white/40'}`} data-testid="sim-spin-pct">
                                {a.role === 'spinner' ? (pct > 0 ? `+${pct}% in` : pct < 0 ? `${pct}% out` : 'off') : pct ? `${pct > 0 ? '+' : ''}${pct}%` : 'stopped'}
                              </span>
                            )}
                            {angleCtl(a) && (
                              <span className="shrink-0 font-mono text-[11.5px] num text-white" data-testid="sim-servo-deg">
                                {(targets[a.id] ?? 0).toFixed(0)}°
                              </span>
                            )}
                          </div>
                          <div className="truncate text-[11px] text-white/45" title={a.name}>
                            {a.role === 'turret' ? 'turret · 360° · turn' : a.kind === 'servo' ? (a.continuous ? 'CR servo · on / off' : `servo ${a.rangeDeg ?? 300}° · turn`) : a.role === 'spinner' ? 'on / off' : 'hold'} {pair ? <><Kbd>{pair[0].toUpperCase()}</Kbd><Kbd>{pair[1].toUpperCase()}</Kbd></> : null}
                            {pad && PAD_LABELS[i] ? ` · pad ${PAD_LABELS[i]}` : ''}
                            {armLike(a) && !speedCtl(a) && tele?.angles[a.id] !== undefined ? ` · at ${(a.role === 'turret' ? wrap180(tele.angles[a.id]) : tele.angles[a.id]).toFixed(0)}°` : ''}
                            {tele?.stopped[a.id] ? <span className="text-amber-300" data-testid="sim-stop"> · hard stop</span> : ''}
                          </div>
                        </div>
                        {angleCtl(a) && (
                          <ServoDial
                            range={a.role === 'turret' ? 360 : a.rangeDeg ?? 300}
                            turret={a.role === 'turret'}
                            value={targets[a.id] ?? 0}
                            actual={tele?.angles[a.id] === undefined ? undefined : a.role === 'turret' ? wrap180(tele.angles[a.id]) : tele.angles[a.id]}
                            label={a.label}
                            onChange={(v) => setTargets((t) => ({ ...t, [a.id]: v }))}
                          />
                        )}
                        {speedCtl(a) && (
                          <div className="mt-1 flex items-center gap-1.5">
                            <span className="text-[10.5px] text-sky-300/80">{a.role === 'spinner' ? 'Out' : 'Rev'}</span>
                            <div className="relative flex-1">
                              <span className="pointer-events-none absolute left-1/2 top-1/2 h-3 w-px -translate-y-1/2 bg-white/30" />
                              <input
                                type="range"
                                min={-100}
                                max={100}
                                step={5}
                                value={pct}
                                aria-label={`${a.label} speed`}
                                data-testid="sim-spin-power"
                                className="relative w-full cursor-pointer accent-[#ff6a13]"
                                onChange={(e) => {
                                  const v = Number(e.target.value);
                                  setPower(Math.abs(v) < 8 ? 0 : v / 100);
                                }}
                                onPointerUp={(e) => e.currentTarget.blur()}
                                onKeyUp={(e) => e.currentTarget.blur()}
                              />
                            </div>
                            <span className="text-[10.5px] text-accent">{a.role === 'spinner' ? 'In' : 'Fwd'}</span>
                            <Btn tone="ghost" data-testid="sim-spin-stop" disabled={!pct} onClick={() => setPower(0)} title="Stop">
                              ■
                            </Btn>
                          </div>
                        )}
                      </li>
                    );
                  })}
                  {rig.bodies
                    .filter((b) => b.passive)
                    .map((b, k) => (
                      <li key={`p${b.id}`} className="flex items-baseline justify-between gap-2 text-white/75" data-testid="sim-pivot">
                        <span className="truncate">
                          Free pivot {rig.bodies.filter((x) => x.passive).length > 1 ? k + 1 : ''}
                          <span className="ml-1 text-[11px] text-white/40">swings on gravity</span>
                        </span>
                        <span className="font-mono text-[11.5px] num">{(tele?.pivots[b.id] ?? 0).toFixed(0)}°</span>
                      </li>
                    ))}
                </ul>
              ) : (
                <p className="text-[12px] text-white/50">No motor or servo drives anything besides the wheels.</p>
              )}
            </section>

            {rig.actuators.length > 0 && (
              <details className="rounded-lg bg-white/5 p-3" data-testid="sim-roles" open={Object.keys(roles).length + Object.keys(servoModes).length > 0}>
                <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wider text-white/50">Motor roles {Object.keys(roles).length + Object.keys(servoModes).length ? `· ${Object.keys(roles).length + Object.keys(servoModes).length} set by you` : '· auto'}</summary>
                <p className="mt-1.5 text-[11px] text-white/45">Guessed wrong? Tell it what each motor does — and whether each servo is continuous rotation (CR) or a normal position servo.</p>
                <ul className="mt-1.5 space-y-1.5">
                  {rig.actuators.map((a) => {
                    const own = roles[a.instanceId];
                    const short = a.label.replace(/ \(nothing attached\)/, '');
                    return (
                      <li key={a.instanceId} className={`flex items-center gap-2 text-[12px] ${a.kind === 'servo' ? 'flex-wrap' : ''}`}>
                        <span className={`min-w-0 truncate ${a.kind === 'servo' ? 'basis-full' : 'flex-1'}`} title={a.name}>
                          {short}
                        </span>
                        <select
                          data-testid="sim-role"
                          aria-label={`What ${short} does`}
                          className="rounded border border-white/15 bg-[#2a2e35] px-1 py-0.5 text-[11.5px]"
                          value={own ?? 'auto'}
                          onChange={(e) => setRole(a.instanceId, e.target.value === 'auto' ? null : (e.target.value as RoleOverride))}
                        >
                          <option value="auto">Auto ({a.role === 'spinner' ? 'intake' : a.role === 'idle' ? 'nothing' : a.role === 'steer' ? 'swerve steering' : a.role})</option>
                          <option value="drive">Drive wheel</option>
                          <option value="spinner">Intake / spinner</option>
                          <option value="arm">Arm / pivot</option>
                          <option value="turret">Turret (360°)</option>
                        </select>
                        {a.kind === 'servo' && (
                          <select
                            data-testid="sim-servo-mode"
                            aria-label={`${short}: continuous rotation or position servo`}
                            title="Continuous rotation (CR) spins at a speed you set; a position servo turns to an angle"
                            className="rounded border border-white/15 bg-[#2a2e35] px-1 py-0.5 text-[11.5px]"
                            value={servoModes[a.instanceId] ?? 'auto'}
                            onChange={(e) => setServoMode(a.instanceId, e.target.value === 'auto' ? null : (e.target.value as ServoMode))}
                          >
                            <option value="auto">Auto ({a.continuous ? 'CR' : 'position'})</option>
                            <option value="cr">CR (speed)</option>
                            <option value="position">Position (angle)</option>
                          </select>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </details>
            )}

            <section className="rounded-lg bg-white/5 p-3">
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-white/50">Game elements</div>
              <div className="flex flex-wrap gap-1.5">
                <Btn data-testid="sim-add-pollen" onClick={() => spawnRef.current('pollen', 5)}>
                  <Dot c="#f2cf1d" /> +5 Pollen
                </Btn>
                <Btn data-testid="sim-add-nectar" onClick={() => spawnRef.current('nectarRed', 1)}>
                  <Dot c="#d8262c" /> Nectar
                </Btn>
                <Btn onClick={() => spawnRef.current('nectarBlue', 1)}>
                  <Dot c="#2459d6" /> Nectar
                </Btn>
                <Btn
                  tone="ghost"
                  onClick={() => {
                    simRef.current?.removeElements();
                    spawnRef.current('pollen', 0);
                  }}
                >
                  <Trash2 size={13} /> Clear
                </Btn>
              </div>
              <p className="mt-1.5 text-[11px] text-white/45">Alt-click the floor to drop a POLLEN (Alt+Shift: NECTAR). Soft gecko / intake wheels squish and grip; POLLEN and NECTAR squish a little too.</p>
            </section>

            {rig.notes.length > 0 && (
              <section className="rounded-lg bg-amber-400/10 p-3 text-[12px] text-amber-100" data-testid="sim-notes">
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-amber-200/70">What the beta noticed</div>
                <ul className="list-disc space-y-1 pl-4">
                  {rig.notes.map((n, i) => (
                    <li key={i}>{n}</li>
                  ))}
                </ul>
              </section>
            )}
            <p className="flex items-center gap-1.5 text-[11px] text-white/40">
              <Gamepad2 size={13} /> {pad ? 'Gamepad connected: left stick drives, right stick turns.' : 'Plug in a gamepad to drive with sticks.'} Esc exits.
            </p>
          </>
        )}
      </aside>
    </div>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="mx-0.5 inline-block min-w-[18px] rounded border border-white/20 bg-white/10 px-1 text-center font-mono text-[10.5px] leading-[16px]">{children}</kbd>;
}
function Dot({ c }: { c: string }) {
  return <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: c }} />;
}
function Meter({ label, v }: { label: string; v: number }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="w-[70px] truncate">{label}</span>
      <span className="relative h-1.5 flex-1 overflow-hidden rounded bg-white/10">
        <span className={`absolute top-0 h-full ${v >= 0 ? 'left-1/2 bg-accent' : 'right-1/2 bg-sky-400'}`} style={{ width: `${Math.min(50, Math.abs(v) * 50)}%` }} />
      </span>
    </div>
  );
}

function tileTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#5b5f66';
  g.fillRect(0, 0, 256, 256);
  // foam speckle
  for (let i = 0; i < 1800; i++) {
    g.fillStyle = `rgba(${Math.random() < 0.5 ? 255 : 0},${Math.random() < 0.5 ? 255 : 0},${Math.random() < 0.5 ? 255 : 0},0.04)`;
    g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
  }
  // interlocking edge
  g.strokeStyle = '#3d4046';
  g.lineWidth = 3;
  g.beginPath();
  for (let i = 0; i <= 256; i += 32) {
    g.moveTo(i, 0);
    g.lineTo(i, 5);
  }
  g.stroke();
  g.strokeRect(1, 1, 254, 254);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

/** A position servo's angle: drag round the dial (or type it). The arc is the servo's range; the faint hand is where it is now. */
/** Match clock + phase + live score, over the 3D view. */
function MatchOverlay({ ui, alliance }: { ui: { phase: Phase; clock: string; score: { red: Score; blue: Score } | null; event: string | null }; alliance: Alliance }) {
  const label = { idle: '', countdown: 'GET READY', auto: 'AUTO', transition: 'PICK UP CONTROLLERS', teleop: 'TELEOP', post: 'MATCH OVER' }[ui.phase];
  const endgame = ui.phase === 'teleop' && /^0:[01]\d$|^0:20$/.test(ui.clock);
  return (
    <div className="pointer-events-none absolute left-1/2 top-3 flex -translate-x-1/2 flex-col items-center gap-1.5" data-testid="sim-match-overlay">
      <div className="flex items-stretch overflow-hidden rounded-lg bg-black/65 text-white shadow-lg">
        <div className={`px-3 py-1.5 text-center ${alliance === 'red' ? 'ring-2 ring-inset ring-red-400/70' : ''} bg-red-600/80`}>
          <div className="text-[10px] font-semibold uppercase tracking-wider text-white/80">Red</div>
          <div className="font-mono text-[22px] font-bold leading-6 num">{ui.score?.red.total ?? 0}</div>
        </div>
        <div className="min-w-[110px] px-4 py-1.5 text-center">
          <div className={`text-[10px] font-semibold uppercase tracking-wider ${endgame ? 'text-amber-300' : 'text-white/70'}`}>{endgame ? 'ENDGAME' : label}</div>
          <div className="font-mono text-[26px] font-bold leading-7 num" data-testid="sim-match-clock">
            {ui.clock}
          </div>
        </div>
        <div className={`px-3 py-1.5 text-center ${alliance === 'blue' ? 'ring-2 ring-inset ring-sky-300/70' : ''} bg-blue-600/80`}>
          <div className="text-[10px] font-semibold uppercase tracking-wider text-white/80">Blue</div>
          <div className="font-mono text-[22px] font-bold leading-6 num">{ui.score?.blue.total ?? 0}</div>
        </div>
      </div>
      {ui.event && <div className="rounded-md bg-amber-400/90 px-3 py-1 text-[13px] font-semibold text-black shadow">{ui.event}</div>}
    </div>
  );
}

function ServoDial({ range, value, actual, label, onChange, turret }: { range: number; value: number; actual?: number; label: string; onChange: (v: number) => void; turret?: boolean }) {
  const half = turret ? 180 : Math.min(range, 359) / 2;
  const R = 26, C = 32;
  // 0° points up; positive turns clockwise on the dial
  const pt = (deg: number, r = R) => {
    const t = ((deg - 90) * Math.PI) / 180;
    return [C + r * Math.cos(t), C + r * Math.sin(t)] as const;
  };
  const [x0, y0] = pt(-half), [x1, y1] = pt(half);
  const big = half * 2 > 180 ? 1 : 0;
  const fromEvent = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
    let deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
    if (deg > 180) deg -= 360;
    onChange(Math.round(Math.max(-half, Math.min(half, deg))));
  };
  const [hx, hy] = pt(value, R - 4);
  const show = turret ? 'turret: any angle · drag the dial' : range > 359 ? `${range}° (multi-turn: drag sets −180…180)` : `${range}° range`;
  return (
    <div className="mt-1 flex items-center gap-3">
      <svg
        width={64}
        height={64}
        viewBox="0 0 64 64"
        role="slider"
        aria-label={`${label} angle`}
        aria-valuemin={-half}
        aria-valuemax={half}
        aria-valuenow={Math.round(value)}
        data-testid="sim-servo-dial"
        className="shrink-0 cursor-pointer touch-none select-none"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          fromEvent(e);
        }}
        onPointerMove={(e) => {
          if (e.buttons) fromEvent(e);
        }}
      >
        <circle cx={C} cy={C} r={R + 4} fill="rgba(255,255,255,0.05)" />
        {turret ? (
          <circle cx={C} cy={C} r={R} fill="none" stroke="rgba(255,255,255,0.25)" strokeWidth={4} />
        ) : (
          <path d={`M ${x0} ${y0} A ${R} ${R} 0 ${big} 1 ${x1} ${y1}`} fill="none" stroke="rgba(255,255,255,0.25)" strokeWidth={4} strokeLinecap="round" />
        )}
        {actual !== undefined && (
          <line x1={C} y1={C} x2={pt(actual, R - 8)[0]} y2={pt(actual, R - 8)[1]} stroke="rgba(125,211,252,0.6)" strokeWidth={2} strokeLinecap="round" />
        )}
        <line x1={C} y1={C} x2={hx} y2={hy} stroke="#ff6a13" strokeWidth={3} strokeLinecap="round" />
        <circle cx={hx} cy={hy} r={4} fill="#ff6a13" />
        <circle cx={C} cy={C} r={3} fill="#ff6a13" />
      </svg>
      <div className="min-w-0 text-[11px] text-white/50">
        <label className="flex items-center gap-1">
          <input
            type="number"
            min={-half}
            max={half}
            step={5}
            value={Math.round(value)}
            aria-label={`${label} angle in degrees`}
            className="w-16 rounded border border-white/15 bg-[#2a2e35] px-1 py-0.5 text-[12px] text-white"
            onChange={(e) => onChange(Math.max(-half, Math.min(half, Number(e.target.value) || 0)))}
          />
          °
        </label>
        <div className="mt-0.5">{show}</div>
        <button type="button" className="mt-0.5 text-sky-300/80 hover:underline" onClick={() => onChange(0)}>
          centre (0°)
        </button>
      </div>
    </div>
  );
}

/** What the Limelight sees (drawn by the sim's renderer under this box) with its color pipeline's targets on top. */
function LimelightOverlay({ blobs, pipe }: { blobs: Blob[]; pipe: Pipeline }) {
  const k = LL_W / LL_PIPE_W;
  const best = blobs[0];
  return (
    <div className="pointer-events-none absolute right-3 top-3" style={{ width: LL_W }} data-testid="sim-limelight-view">
      <div className="relative overflow-hidden rounded-sm ring-1 ring-white/30" style={{ width: LL_W, height: LL_H }}>
        <svg className="absolute inset-0" width={LL_W} height={LL_H}>
          <line x1={LL_W / 2 - 9} x2={LL_W / 2 + 9} y1={LL_H / 2} y2={LL_H / 2} stroke="#39ff6a" strokeWidth={1} />
          <line y1={LL_H / 2 - 9} y2={LL_H / 2 + 9} x1={LL_W / 2} x2={LL_W / 2} stroke="#39ff6a" strokeWidth={1} />
          {blobs.map((b, i) => (
            <rect key={i} x={b.x0 * k} y={b.y0 * k} width={(b.x1 - b.x0) * k} height={(b.y1 - b.y0) * k} fill="none" stroke={i === 0 ? '#39ff6a' : '#39ff6a99'} strokeWidth={i === 0 ? 2 : 1} />
          ))}
          {best && <circle cx={best.cx * k} cy={best.cy * k} r={2.5} fill="#ff2fd0" />}
        </svg>
        <div className="absolute left-1.5 top-1 font-mono text-[10.5px] text-[#39ff6a]">LL3A · {PIPELINES.find((p) => p.k === pipe)?.label}</div>
      </div>
      <div className="mt-1 rounded-sm bg-black/60 px-2 py-1 font-mono text-[11px] num text-white/85" data-testid="sim-limelight-read">
        {best ? (
          <>
            tv 1 · tx {best.tx.toFixed(1)}° · ty {best.ty.toFixed(1)}° · ta {best.ta.toFixed(2)}%{blobs.length > 1 ? ` · ${blobs.length} blobs` : ''}
          </>
        ) : (
          <span className="text-white/50">tv 0 · no target</span>
        )}
      </div>
    </div>
  );
}
