// Live Test "Autonomous" panel: build a routine from blocks (or click the field map to add drive-to points), run it on
// the robot, export it as a RoadRunner 1.0 OpMode.
import { useState } from 'react';
import { ArrowDown, ArrowUp, Download, Play, Square, Trash2 } from 'lucide-react';
import { Btn } from '../components/ui';
import { FLOWERS, FRAME, GAME_HALF, ZONES } from './field';
import { IN, plan, toJava, type AutoRoutine, type AutoStep, type Pose2 } from './auto';

const HALF_IN = GAME_HALF / IN; // 72
const MAP = 236;
const S = MAP / (2 * HALF_IN); // px per inch
const px = (x: number) => MAP / 2 + x * S;
const py = (y: number) => MAP / 2 - y * S;

const NEW: Record<AutoStep['kind'], () => AutoStep> = {
  drive: () => ({ kind: 'drive', inches: 24, speed: 0.8 }),
  strafe: () => ({ kind: 'strafe', inches: 12, speed: 0.8 }),
  turn: () => ({ kind: 'turn', deg: 90, speed: 0.8 }),
  goto: () => ({ kind: 'goto', x: 0, y: 0, heading: 0, speed: 0.8 }),
  mech: () => ({ kind: 'mech', label: '', power: 1, seconds: 1, wait: true }),
  turret: () => ({ kind: 'turret', deg: 0 }),
  wait: () => ({ kind: 'wait', seconds: 0.5 }),
};
const KIND_NAME: Record<AutoStep['kind'], string> = { drive: 'Drive', strafe: 'Strafe', turn: 'Turn', goto: 'Go to', mech: 'Mechanism', turret: 'Turret', wait: 'Wait' };

function Num({ v, on, step = 1, w = 'w-14', tid }: { v: number; on: (x: number) => void; step?: number; w?: string; tid?: string }) {
  return (
    <input
      type="number"
      data-testid={tid}
      step={step}
      value={Math.round(v * 100) / 100}
      onChange={(e) => on(Number(e.target.value) || 0)}
      onKeyDown={(e) => e.stopPropagation()}
      className={`${w} rounded border border-white/15 bg-[#2a2e35] px-1 py-0.5 text-right font-mono text-[11.5px] num`}
    />
  );
}

export function AutoPanel(props: {
  routine: AutoRoutine;
  setRoutine: (r: AutoRoutine) => void;
  mechs: string[];
  hasTurret: boolean;
  canStrafe: boolean;
  start: Pose2 | null;
  runningStep: number | null;
  onRun: () => void;
  onStop: () => void;
  game: boolean;
}) {
  const { routine, setRoutine, mechs, start } = props;
  const [name, setName] = useState('Ignite Auto');
  const set = (k: number, s: AutoStep) => setRoutine({ steps: routine.steps.map((x, i) => (i === k ? s : x)) });
  const move = (k: number, d: number) => {
    const j = k + d;
    if (j < 0 || j >= routine.steps.length) return;
    const st = routine.steps.slice();
    [st[k], st[j]] = [st[j], st[k]];
    setRoutine({ steps: st });
  };
  const add = (kind: AutoStep['kind']) => {
    const s = NEW[kind]();
    if (s.kind === 'mech') s.label = mechs[0] ?? '';
    setRoutine({ steps: [...routine.steps, s] });
  };
  const poses = start ? plan(routine, start) : [];
  // click the map: drive to that point, facing the way it travels
  const onMap = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * MAP, y = ((e.clientY - r.top) / r.height) * MAP;
    const fx = (x - MAP / 2) / S, fy = (MAP / 2 - y) / S;
    const last = poses.at(-1)?.pose ?? { x: 0, y: 0, h: 0 };
    const heading = Math.round((Math.atan2(fy - last.y, fx - last.x) * 180) / Math.PI);
    setRoutine({ steps: [...routine.steps, { kind: 'goto', x: Math.round(fx), y: Math.round(fy), heading, speed: 0.8 }] });
  };
  const exportJava = () => {
    if (!start) return;
    const src = toJava(routine, start, { name, strafes: props.canStrafe, mechanisms: mechs });
    const cls = name.replace(/[^A-Za-z0-9]/g, '') || 'IgniteAuto';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([src], { type: 'text/x-java' }));
    a.download = `${cls}.java`;
    a.click();
    void navigator.clipboard?.writeText(src).catch(() => {});
  };
  const zone = (r: { x0: number; x1: number; z0: number; z1: number }, c: string) => (
    <rect x={px(r.x0 / IN)} y={py(-r.z0 / IN)} width={((r.x1 - r.x0) / IN) * S} height={((r.z1 - r.z0) / IN) * S} fill={c} opacity={0.5} />
  );
  return (
    <section className="rounded-lg bg-white/5 p-3" data-testid="sim-auto">
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-white/50">Autonomous</span>
        {props.runningStep !== null ? (
          <Btn data-testid="sim-auto-stop" onClick={props.onStop}>
            <Square size={12} /> Stop
          </Btn>
        ) : (
          <Btn data-testid="sim-auto-run" disabled={!routine.steps.length} onClick={props.onRun} title="Run the routine from where the robot is">
            <Play size={12} /> Run
          </Btn>
        )}
      </div>
      <svg data-testid="sim-auto-map" viewBox={`0 0 ${MAP} ${MAP}`} className="w-full cursor-crosshair rounded bg-[#3a3d43]" onClick={onMap}>
        {/* tiles */}
        {Array.from({ length: 5 }, (_, i) => (
          <g key={i} stroke="rgba(255,255,255,0.12)">
            <line x1={((i + 1) * MAP) / 6} y1={0} x2={((i + 1) * MAP) / 6} y2={MAP} />
            <line x1={0} y1={((i + 1) * MAP) / 6} x2={MAP} y2={((i + 1) * MAP) / 6} />
          </g>
        ))}
        {props.game && (
          <>
            {zone(ZONES.loading.red, '#e5484d')}
            {zone(ZONES.loading.blue, '#3e8bff')}
            {zone(ZONES.garden.red, '#e5484d')}
            {zone(ZONES.garden.blue, '#3e8bff')}
            <rect x={px(-FRAME.halfW / IN)} y={py(FRAME.halfD / IN)} width={((2 * FRAME.halfW) / IN) * S} height={((2 * FRAME.halfD) / IN) * S} fill="none" stroke="#c9cdd4" strokeWidth={1.5} />
            {FLOWERS.map((f, i) => (
              <circle key={i} cx={px(f.x / IN)} cy={py(-f.z / IN)} r={3.5} fill={f.alliance === 'red' ? '#e5484d' : '#3e8bff'} />
            ))}
          </>
        )}
        {poses.length > 1 && <polyline points={poses.map((p) => `${px(p.pose.x)},${py(p.pose.y)}`).join(' ')} fill="none" stroke="#ff6a13" strokeWidth={2} strokeLinejoin="round" />}
        {poses.map((p, i) => {
          const h = (p.pose.h * Math.PI) / 180;
          const active = props.runningStep !== null && i === props.runningStep + 1;
          return (
            <g key={i}>
              <circle cx={px(p.pose.x)} cy={py(p.pose.y)} r={i === 0 ? 5 : active ? 4.5 : 3} fill={i === 0 ? '#2fb36b' : active ? '#fff' : '#ff6a13'} />
              {(i === 0 || i === poses.length - 1) && <line x1={px(p.pose.x)} y1={py(p.pose.y)} x2={px(p.pose.x + Math.cos(h) * 9)} y2={py(p.pose.y + Math.sin(h) * 9)} stroke={i === 0 ? '#2fb36b' : '#ff6a13'} strokeWidth={2} />}
            </g>
          );
        })}
      </svg>
      <div className="mt-1 text-[10.5px] text-white/40">Click the field to add a “Go to” point · green = where the robot is now · inches / degrees (0° = toward blue, CCW +)</div>
      <ol className="mt-2 space-y-1" data-testid="sim-auto-steps">
        {routine.steps.map((s, k) => (
          <li key={k} className={`flex flex-wrap items-center gap-1 rounded px-1 py-0.5 text-[11.5px] ${props.runningStep === k ? 'bg-accent/25' : 'bg-white/5'}`} data-testid="sim-auto-step">
            <span className="w-14 shrink-0 font-medium">{KIND_NAME[s.kind]}</span>
            {s.kind === 'drive' && (<><Num v={s.inches} on={(v) => set(k, { ...s, inches: v })} tid="auto-inches" /> in</>)}
            {s.kind === 'strafe' && (<><Num v={s.inches} on={(v) => set(k, { ...s, inches: v })} /> in →</>)}
            {s.kind === 'turn' && (<><Num v={s.deg} on={(v) => set(k, { ...s, deg: v })} /> ° ⟲</>)}
            {s.kind === 'goto' && (
              <>
                x <Num v={s.x} on={(v) => set(k, { ...s, x: v })} w="w-11" /> y <Num v={s.y} on={(v) => set(k, { ...s, y: v })} w="w-11" /> h <Num v={s.heading} on={(v) => set(k, { ...s, heading: v })} w="w-11" />
              </>
            )}
            {s.kind === 'mech' && (
              <>
                <select className="max-w-[86px] rounded border border-white/15 bg-[#2a2e35] px-0.5 py-0.5 text-[11px]" value={s.label} onChange={(e) => set(k, { ...s, label: e.target.value })}>
                  {mechs.length ? mechs.map((m) => <option key={m}>{m}</option>) : <option value="">(no mechanism)</option>}
                </select>
                <Num v={s.power * 100} on={(v) => set(k, { ...s, power: Math.max(-1, Math.min(1, v / 100)) })} w="w-11" step={10} />%
                <Num v={s.seconds} on={(v) => set(k, { ...s, seconds: Math.max(0, v) })} w="w-10" step={0.5} />s
                <label className="flex items-center gap-0.5 text-white/60" title="Wait for it to finish before the next step">
                  <input type="checkbox" checked={s.wait} onChange={(e) => set(k, { ...s, wait: e.target.checked })} /> wait
                </label>
              </>
            )}
            {s.kind === 'turret' && (<><Num v={s.deg} on={(v) => set(k, { ...s, deg: v })} /> °</>)}
            {s.kind === 'wait' && (<><Num v={s.seconds} on={(v) => set(k, { ...s, seconds: Math.max(0, v) })} step={0.5} /> s</>)}
            {'speed' in s && (
              <span className="text-white/50">
                @<Num v={s.speed * 100} on={(v) => set(k, { ...s, speed: Math.max(0.1, Math.min(1, v / 100)) } as AutoStep)} w="w-11" step={10} />%
              </span>
            )}
            <span className="ml-auto flex">
              <button type="button" className="p-0.5 text-white/50 hover:text-white" aria-label="Move up" onClick={() => move(k, -1)}>
                <ArrowUp size={12} />
              </button>
              <button type="button" className="p-0.5 text-white/50 hover:text-white" aria-label="Move down" onClick={() => move(k, 1)}>
                <ArrowDown size={12} />
              </button>
              <button type="button" className="p-0.5 text-white/50 hover:text-red-300" aria-label="Delete step" onClick={() => setRoutine({ steps: routine.steps.filter((_, i) => i !== k) })}>
                <Trash2 size={12} />
              </button>
            </span>
          </li>
        ))}
      </ol>
      <div className="mt-2 flex flex-wrap gap-1">
        {(Object.keys(NEW) as AutoStep['kind'][])
          .filter((k) => (k === 'strafe' ? props.canStrafe : k === 'turret' ? props.hasTurret : k === 'mech' ? mechs.length > 0 : true))
          .map((k) => (
            <Btn key={k} data-testid={`sim-auto-add-${k}`} onClick={() => add(k)}>
              + {KIND_NAME[k]}
            </Btn>
          ))}
      </div>
      <div className="mt-2 flex items-center gap-1.5 border-t border-white/10 pt-2">
        <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.stopPropagation()} className="min-w-0 flex-1 rounded border border-white/15 bg-[#2a2e35] px-1.5 py-0.5 text-[11.5px]" aria-label="OpMode name" />
        <Btn data-testid="sim-auto-export" disabled={!routine.steps.length || !start} onClick={exportJava} title="Download a RoadRunner 1.0 OpMode (.java), also copied to the clipboard">
          <Download size={12} /> Java
        </Btn>
      </div>
      <div className="mt-1 text-[10.5px] text-white/40">{props.game ? 'In a match it runs during the 0:30 AUTO period.' : 'Switch to the game field to run it in a match’s AUTO period.'}</div>
    </section>
  );
}
