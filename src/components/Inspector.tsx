import { plateConstraints } from '../lib/plate/state';
import { plateShape } from '../lib/plate/registry';
import { PLATE_THICKNESSES, plateShore, type PlateSpec } from '../lib/plate/spec';
import { TIE_REACH, tiePath } from '../lib/ziptie';
import { shownSku } from '../export/files';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { Bolt, Copy, Eye, EyeOff, FlipHorizontal2, Ghost, Group, LogOut, Pencil, Trash2, Ungroup } from 'lucide-react';
import { Euler, Quaternion, Vector3 } from 'three';
import { useCadStore } from '../store/useCadStore';
import { massProps, robotBounds, sizeCheck } from '../lib/metrics';
import { SNAP_COLORS } from '../lib/snap';
import { chainKind, isChainSku, isTreadSku, resolveChains } from '../lib/chain';
import type { Quat, SnapType, Vec3 } from '../types/cad';
import { Btn, Section } from './ui';
import { ColorPicker } from './ColorPicker';
import { boundAlong, shaftSpan } from '../lib/shaftBind';
import { selectionGroups, subgroupsOf } from '../lib/groups';
import { fitTurret, turnTurretMap, turretInstances, turretRiders } from '../lib/turretPose';
import { withMeshBounds } from '../services/robotCheck';
import { loadExample } from '../lib/loadExample';
import { EXAMPLE_KINDS } from '../lib/example';
import { viewportBus } from '../viewport/Viewport';
import { holderDims, tubeSizeLabel } from '../lib/tubing';
import type { PlacedInstance } from '../types/cad';

function NumField({ value, onCommit, suffix, testid, label }: { value: number; onCommit: (v: number) => void; suffix: string; testid?: string; label?: string }) {
  const [txt, setTxt] = useState(value.toFixed(2));
  useEffect(() => setTxt(value.toFixed(2)), [value]);
  const commit = () => {
    // (an emptied field is Number('') = 0: put the value back instead of moving the part to 0)
    const v = txt.trim() ? Number(txt) : NaN;
    if (Number.isFinite(v) && Math.abs(v - value) > 1e-9) onCommit(v);
    else setTxt(value.toFixed(2));
  };
  return (
    <label className="flex items-center gap-1">
      <input
        data-testid={testid}
        aria-label={label}
        className="field w-full px-1.5 py-1 text-right font-mono text-[12px] num"
        value={txt}
        onChange={(e) => setTxt(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') setTxt(value.toFixed(2));
          e.stopPropagation();
        }}
      />
      <span className="w-5 text-[10px] text-muted">{suffix}</span>
    </label>
  );
}

/** Named groups (sub-assemblies): select, rename, hide, ungroup. */
function GroupsPanel() {
  const instances = useCadStore((s) => s.instances);
  const selection = useCadStore((s) => s.selection);
  const st = useCadStore.getState;
  const [editing, setEditing] = useState<string | null>(null);
  const [txt, setTxt] = useState('');
  const groups = useMemo(() => {
    const m = new Map<string, { id: string; name: string; parts: PlacedInstance[] }>();
    for (const i of instances) {
      if (!i.groupId) continue;
      const g = m.get(i.groupId) ?? m.set(i.groupId, { id: i.groupId, name: i.groupName || 'Group', parts: [] }).get(i.groupId)!;
      g.parts.push(i);
    }
    return [...m.values()];
  }, [instances]);
  if (!groups.length) return null;
  const sel = new Set(selection);
  const commit = (id: string) => {
    st().renameGroup(id, txt);
    setEditing(null);
  };
  return (
    <Section title={`Groups (${groups.length})`}>
      <ul className="space-y-0.5" data-testid="groups-list">
        {groups.map((g) => {
          const hidden = g.parts.every((p) => p.hidden);
          const on = g.parts.every((p) => sel.has(p.instanceId));
          return (
            <Fragment key={g.id}>
            <li className={`group/row flex items-center gap-1 rounded-md px-1 py-0.5 ${on ? 'bg-accent-soft' : 'hover:bg-panel-2'}`}>
              {editing === g.id ? (
                <input
                  autoFocus
                  data-testid="group-rename"
                  className="field min-w-0 flex-1 px-1.5 py-0.5 text-[12.5px]"
                  value={txt}
                  maxLength={40}
                  onChange={(e) => setTxt(e.target.value)}
                  onBlur={() => commit(g.id)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') commit(g.id);
                    if (e.key === 'Escape') setEditing(null);
                  }}
                />
              ) : (
                <button
                  type="button"
                  data-testid="group-item"
                  className={`min-w-0 flex-1 truncate text-left text-[12.5px] ${hidden ? 'text-muted line-through' : ''}`}
                  title="Select the group"
                  onClick={() => st().selectGroup(g.id)}
                  onDoubleClick={() => (setEditing(g.id), setTxt(g.name))}
                >
                  {g.name} <span className="text-muted num">· {g.parts.length}</span>
                </button>
              )}
              <button type="button" aria-label="Rename group" title="Rename" className="rounded p-0.5 text-muted opacity-0 hover:text-ink group-hover/row:opacity-100" onClick={() => (setEditing(g.id), setTxt(g.name))}>
                <Pencil size={12} />
              </button>
              <button
                type="button"
                aria-label={hidden ? 'Show group' : 'Hide group'}
                title={hidden ? 'Show' : 'Hide'}
                className="rounded p-0.5 text-muted hover:text-ink"
                onClick={() => {
                  const ids = new Set(g.parts.map((p) => p.instanceId));
                  useCadStore.setState((s) => ({ instances: s.instances.map((i) => (ids.has(i.instanceId) ? { ...i, hidden: !hidden } : i)), selection: s.selection.filter((x) => !ids.has(x)) }));
                }}
              >
                {hidden ? <EyeOff size={13} /> : <Eye size={13} />}
              </button>
              <button
                type="button"
                aria-label="Ungroup"
                title={subgroupsOf(instances, g.id).subs.length ? 'Ungroup (back into the groups it was merged from)' : 'Ungroup'}
                className="rounded p-0.5 text-muted hover:text-ink"
                onClick={() => {
                  st().selectGroup(g.id);
                  st().ungroupSelected();
                }}
              >
                <Ungroup size={13} />
              </button>
            </li>
            {subgroupsOf(instances, g.id).subs.map((sg) => (
              <li key={`${g.id}/${sg.ref.id}`} className="group/sub flex items-center gap-1 rounded-md py-0.5 pl-4 pr-1 hover:bg-panel-2" data-testid="subgroup-item">
                <span className="min-w-0 flex-1 truncate text-[12px] text-muted">
                  ↳ {sg.ref.name} <span className="num">· {sg.n}</span>
                </span>
                <button
                  type="button"
                  data-testid="subgroup-out"
                  aria-label={`Take ${sg.ref.name} out of ${g.name}`}
                  title={`Take “${sg.ref.name}” out of “${g.name}” (it stays a group of its own)`}
                  className="rounded p-0.5 text-muted hover:text-ink"
                  onClick={() => st().takeOutSubgroup(g.id, sg.ref.id)}
                >
                  <LogOut size={12} />
                </button>
              </li>
            ))}
            </Fragment>
          );
        })}
      </ul>
      <div className="mt-1.5 text-[10.5px] text-muted">Click to select · double-click to rename · Alt+click a part in the view to pick it alone · Shift+click more parts / groups, then Ctrl+G to add them to a group or merge groups</div>
    </Section>
  );
}

const AX = ['X', 'Y', 'Z'] as const;
const AXC = ['text-red-500', 'text-green-500', 'text-blue-500'];

function RobotSummary() {
  const instances = useCadStore((s) => s.instances);
  const catalog = useCadStore((s) => s.catalog);
  const vv = useCadStore((s) => s.visualVersion);
  const m = useMemo(() => massProps(instances, catalog), [instances, catalog]);
  const chk = useMemo(() => sizeCheck(robotBounds(instances, catalog)), [instances, catalog, vv]); // eslint-disable-line react-hooks/exhaustive-deps
  const st = useCadStore();
  return (
    <>
      <Section title="Robot">
        <dl className="grid grid-cols-2 gap-y-1.5 text-[12.5px]">
          <dt className="text-muted">Parts</dt>
          <dd className="text-right num" data-testid="part-count">
            {m.count}
          </dd>
          <dt className="text-muted">Weight</dt>
          <dd className="text-right num">
            {(m.grams / 1000).toFixed(2)} kg · {m.lbs.toFixed(2)} lb
          </dd>
          <dt className="text-muted">Cost</dt>
          <dd className="text-right num">${m.priceUsd.toFixed(2)}</dd>
          <dt className="text-muted">Size (in)</dt>
          <dd className={`text-right num ${chk.over ? 'font-semibold text-danger' : ''}`}>
            {(chk.size.x / 25.4).toFixed(1)} × {(chk.size.z / 25.4).toFixed(1)} × {(chk.size.y / 25.4).toFixed(1)}
          </dd>
          <dt className="text-muted">CoG (mm)</dt>
          <dd className="text-right num">{m.cog ? `${m.cog.x.toFixed(0)}, ${m.cog.y.toFixed(0)}, ${m.cog.z.toFixed(0)}` : '—'}</dd>
        </dl>
        {chk.over && <div className="mt-2 rounded-md bg-red-500/10 px-2 py-1.5 text-[12px] text-danger">Over 18″ in {chk.axes.join(', ')}. FTC robots must start inside an 18″ cube.</div>}
      </Section>
      <Section title="Get started">
        <ol className="list-decimal space-y-1.5 pl-4 text-[12.5px] text-muted">
          <li>
            Click a part in the <b className="text-ink">catalog</b> on the left.
          </li>
          <li>
            Hover a hole on a placed part — <span className="text-accent">orange rings</span> show where it can snap. Click to place.
          </li>
          <li>
            <kbd>R</kbd> rotates 90°, <kbd>Tab</kbd> picks a different hole, <kbd>Esc</kbd> stops placing.
          </li>
          <li>
            Press <kbd>J</kbd> (Fasten Joint) to add screws and nuts automatically.
          </li>
          <li>
            <b className="text-ink">Export → STEP</b> and import it into Onshape.
          </li>
        </ol>
        <div className="mt-2 text-[12px] text-muted">
          Build in chunks: drag a box with <b className="text-ink">Group</b> (<kbd>Q</kbd>) or Shift-drag, then <kbd>Ctrl+G</kbd> to name it.
        </div>
        {instances.length === 0 && (
          <div className="mt-3">
            <div className="mb-1 text-[11.5px] text-muted">Start from an example drivetrain (goBILDA parts only):</div>
            <div className="grid grid-cols-2 gap-1.5">
              {EXAMPLE_KINDS.map((k, i) => (
                <Btn
                  key={k.kind}
                  data-testid={i === 0 ? 'load-example' : `load-example-${k.kind}`}
                  tone={i === 0 ? 'accent' : 'default'}
                  className="justify-center"
                  title={k.blurb}
                  onClick={() => {
                    void loadExample(k.kind);
                    setTimeout(() => viewportBus.fit(), 50);
                  }}
                >
                  {k.name}
                </Btn>
              ))}
            </div>
          </div>
        )}
        {instances.length < (st.backupBuild?.instances.length ?? 0) / 2 && st.backupBuild && (
          <Btn
            data-testid="restore-backup"
            className="mt-2 w-full justify-center whitespace-normal text-center"
            onClick={() => {
              const b = st.backupBuild!;
              st.setInstances(b.instances);
              st.toast(`Restored your earlier build (${b.instances.length} parts) — Ctrl+Z to undo`, 'ok');
              setTimeout(() => viewportBus.fit(), 50);
            }}
          >
            Restore earlier build ({st.backupBuild.instances.length} parts · {new Date(st.backupBuild.savedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })})
          </Btn>
        )}
      </Section>
    </>
  );
}

/** A gear-driven turret in the selection: turn what rides on it, or find the angle that fits the 18" cube. */
function TurretPose() {
  const st = useCadStore();
  const t = turretInstances(st.instances, st.catalog).find((i) => st.selection.includes(i.instanceId) || st.instances.some((x) => x.groupId && x.groupId === i.groupId && st.selection.includes(x.instanceId)));
  const [deg, setDeg] = useState(15);
  if (!t) return null;
  const riders = () => turretRiders(st.instances, withMeshBounds(st.catalog), t.instanceId);
  const turn = (d: number) => {
    const r = riders();
    if (!r || !r.ids.size) return st.toast('Nothing rides on this turret yet', 'info');
    st.updateTransforms(turnTurretMap(st.instances, r, d));
  };
  const fit = () => {
    const r = riders();
    if (!r || !r.ids.size) return st.toast('Nothing rides on this turret yet', 'info');
    const best = fitTurret(st.instances, withMeshBounds(st.catalog), r);
    if (best.deg) st.updateTransforms(turnTurretMap(st.instances, r, best.deg));
    st.toast(best.over < 0.5 ? `Turret turned ${best.deg}° — the robot fits in the 18″ cube` : `Best turret angle ${best.deg}° — still ${(best.over / 25.4).toFixed(1)}″ over: something else sticks out`, best.over < 0.5 ? 'ok' : 'warn');
  };
  return (
    <div className="mt-2 rounded-md bg-panel-2 p-2 text-[12px]" data-testid="turret-pose">
      <div className="font-medium">Turret</div>
      <div className="mt-1 flex items-center gap-1.5">
        <span className="text-muted">Turn</span>
        <input data-testid="turret-deg" type="number" className="field w-16 px-1.5 py-1 font-mono text-[12px] num" value={deg} onChange={(e) => setDeg(Number(e.target.value) || 0)} onKeyDown={(e) => e.stopPropagation()} />
        <span className="text-muted">°</span>
        <Btn data-testid="turret-ccw" onClick={() => turn(-deg)}>⟲</Btn>
        <Btn data-testid="turret-cw" onClick={() => turn(deg)}>⟳</Btn>
      </div>
      <Btn className="mt-1.5" data-testid="turret-fit" onClick={fit} title="Turn the turret to the angle that fits the robot in the 18″ starting cube">
        Fit in 18″
      </Btn>
      <div className="mt-1 text-[11px] text-muted">Turns everything on the turntable about the turret's axis (the base stays).</div>
    </div>
  );
}

/** Turn the selection by any angle about its mated axis (after a snap / Mate faces) or world up. */
function TurnBy({ axisLabel, onTurn }: { axisLabel: string; onTurn: (deg: number) => void }) {
  const [deg, setDeg] = useState(15);
  return (
    <div className="mt-2 flex items-center gap-1.5 text-[11.5px]" data-testid="turn-by">
      <span className="text-muted">Turn</span>
      <input
        data-testid="turn-deg"
        type="number"
        className="field w-16 px-1.5 py-1 font-mono text-[12px] num"
        value={deg}
        step={1}
        onChange={(e) => setDeg(Number(e.target.value) || 0)}
        onKeyDown={(e) => e.stopPropagation()}
      />
      <span className="text-muted">°</span>
      <Btn data-testid="turn-ccw" title={`Turn −${deg}° about ${axisLabel}`} onClick={() => onTurn(-deg)}>
        ⟲
      </Btn>
      <Btn data-testid="turn-cw" title={`Turn +${deg}° about ${axisLabel}`} onClick={() => onTurn(deg)}>
        ⟳
      </Btn>
      <span className="truncate text-muted" title={axisLabel}>about {axisLabel}</span>
    </div>
  );
}

/** Colour of a custom (printed / uploaded) part: every copy of it, saved with the part. */
function TintPicker({ sku, tint }: { sku: string; tint?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2 rounded-md bg-panel-2 p-2 text-[12px]" data-testid="tint-picker">
      <div className="flex items-center justify-between gap-2">
        <button type="button" data-testid="tint-open" className="flex items-center gap-1.5 hover:text-accent" onClick={() => setOpen((o) => !o)}>
          <span className="h-4 w-4 rounded border border-line" style={{ background: tint ?? 'repeating-linear-gradient(45deg,#bbb 0 3px,#eee 3px 6px)' }} />
          <span className="text-muted">Colour (every copy)</span>
          <span className="text-[10px] text-muted">{open ? '▴' : '▾'}</span>
        </button>
        <button type="button" className="text-[11px] text-accent hover:underline disabled:opacity-40" disabled={!tint} onClick={() => void useCadStore.getState().setPartTint(sku, null)} data-testid="tint-reset">
          original
        </button>
      </div>
      {open && (
        <div className="mt-2">
          <ColorPicker value={tint ?? '#ff6a13'} onPreview={(c) => useCadStore.getState().previewPartTint(sku, c)} onPick={(c) => void useCadStore.getState().setPartTint(sku, c)} />
        </div>
      )}
    </div>
  );
}

/** Move / turn by an amount (relative), for one part or a whole selection. */
function RelativeMove() {
  const st = useCadStore.getState;
  const [mv, setMv] = useState<[number, number, number]>([0, 0, 0]);
  const [rt, setRt] = useState<[number, number, number]>([0, 0, 0]);
  const field = (v: number, on: (x: number) => void, id: string) => (
    <input
      data-testid={id}
      type="number"
      className="field w-full min-w-0 px-1.5 py-1 text-right font-mono text-[12px] num"
      value={v}
      onChange={(e) => on(Number(e.target.value) || 0)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') (e.currentTarget.closest('[data-rel]')?.querySelector('button') as HTMLButtonElement | null)?.click();
      }}
    />
  );
  return (
    <div className="mt-3 rounded-md bg-panel-2 p-2" data-testid="relative-move">
      <div className="mb-1 text-[11px] text-muted">Move by (mm, relative)</div>
      <div className="grid grid-cols-[1fr_1fr_1fr_auto] items-center gap-1" data-rel>
        {[0, 1, 2].map((k) => (
          <label key={k} className="flex items-center gap-0.5">
            <span className={`text-[10px] font-semibold ${AXC[k]}`}>{AX[k]}</span>
            {field(mv[k], (x) => setMv((m) => m.map((y, j) => (j === k ? x : y)) as [number, number, number]), `move-${AX[k]}`)}
          </label>
        ))}
        <Btn data-testid="move-by" disabled={!mv.some(Boolean)} onClick={() => st().transformSelectedBy(mv, [0, 0, 0])}>
          Move
        </Btn>
      </div>
      <div className="mb-1 mt-2 text-[11px] text-muted">Turn by (°, about the selection’s centre)</div>
      <div className="grid grid-cols-[1fr_1fr_1fr_auto] items-center gap-1" data-rel>
        {[0, 1, 2].map((k) => (
          <label key={k} className="flex items-center gap-0.5">
            <span className={`text-[10px] font-semibold ${AXC[k]}`}>{AX[k]}</span>
            {field(rt[k], (x) => setRt((m) => m.map((y, j) => (j === k ? x : y)) as [number, number, number]), `rot-by-${AX[k]}`)}
          </label>
        ))}
        <Btn data-testid="turn-by-xyz" disabled={!rt.some(Boolean)} onClick={() => st().transformSelectedBy([0, 0, 0], rt)}>
          Turn
        </Btn>
      </div>
      <div className="mt-1 flex gap-1 text-[10.5px]">
        <button type="button" className="text-accent hover:underline" onClick={() => st().transformSelectedBy(mv.map((x) => -x) as [number, number, number], [0, 0, 0])} disabled={!mv.some(Boolean)}>
          move back
        </button>
        <span className="text-muted">·</span>
        <button type="button" className="text-accent hover:underline" onClick={() => st().transformSelectedBy([0, 0, 0], rt.map((x) => -x) as [number, number, number])} disabled={!rt.some(Boolean)}>
          turn back
        </button>
        <span className="ml-auto text-muted">Enter applies</span>
      </div>
    </div>
  );
}

/** Shaft tool binding: where a part sits on its shaft (editable), or what rides on a selected shaft. */
function ShaftInfo({ id }: { id: string }) {
  const st = useCadStore();
  const inst = st.instances.find((i) => i.instanceId === id);
  if (!inst) return null;
  const riders = st.instances.filter((i) => i.bound?.shaft === id);
  if (inst.bound) {
    const shaft = st.instances.find((i) => i.instanceId === inst.bound!.shaft);
    const [lo, hi] = shaftSpan(shaft ? st.catalog[shaft.sku] : undefined);
    return (
      <div className="mt-2 rounded-md bg-panel-2 p-2 text-[12px]" data-testid="shaft-info">
        <div className="font-medium">On {(shaft ? st.catalog[shaft.sku]?.name : 'a shaft')?.replace(/\s*\(.*$/, '')}</div>
        <div className="mt-1 flex items-center gap-1.5">
          <span className="text-muted">at</span>
          <div className="flex-1">
            <NumField testid="shaft-along" label="Position along the shaft (mm)" value={boundAlong(inst)} suffix="mm" onCommit={(v) => st.slideBound(id, v)} />
          </div>
        </div>
        <div className="mt-0.5 text-[11px] text-muted num">
          {lo.toFixed(0)} … {hi.toFixed(0)} mm · rides with the shaft · <kbd>[</kbd> <kbd>]</kbd> slide
        </div>
        <Btn className="mt-1.5" data-testid="shaft-unbind" onClick={st.unbindSelected}>
          Take off the shaft
        </Btn>
      </div>
    );
  }
  if (riders.length)
    return (
      <div className="mt-2 rounded-md bg-panel-2 p-2 text-[12px]" data-testid="shaft-riders">
        {riders.length} part{riders.length > 1 ? 's ride' : ' rides'} on this shaft — they move with it.
      </div>
    );
  return null;
}

export function Inspector() {
  const st = useCadStore();
  const sel = useMemo(() => st.instances.filter((i) => st.selection.includes(i.instanceId)), [st.instances, st.selection]);
  const one = sel.length === 1 ? sel[0] : null;
  const part = one ? st.catalog[one.sku] : null;

  if (!sel.length)
    return (
      <aside data-testid="inspector" className="w-72 shrink-0 overflow-y-auto border-l border-line bg-panel">
        <RobotSummary />
        <GroupsPanel />
      </aside>
    );

  const setPos = (k: number, v: number) => {
    if (!one) return;
    const p = [...one.position] as Vec3;
    p[k] = v;
    st.updateTransforms({ [one.instanceId]: { position: p, quaternion: one.quaternion } });
  };
  const euler = one ? new Euler().setFromQuaternion(new Quaternion(...one.quaternion), 'XYZ') : null;
  const setRot = (k: number, deg: number) => {
    if (!one || !euler) return;
    const e = [euler.x, euler.y, euler.z];
    e[k] = (deg * Math.PI) / 180;
    const q = new Quaternion().setFromEuler(new Euler(e[0], e[1], e[2], 'XYZ'));
    st.updateTransforms({ [one.instanceId]: { position: one.position, quaternion: [q.x, q.y, q.z, q.w] as Quat } });
  };
  // a chain: what this loop uses, not the whole pack
  const chain = one && isChainSku(one.sku) ? (resolveChains(st.instances, st.catalog).find((c) => c.chain.instanceId === one.instanceId)?.resolved ?? null) : undefined;
  const groupInfo = selectionGroups(st.instances, st.selection);
  const totalMass = sel.reduce((a, i) => a + (st.catalog[i.sku]?.massGrams ?? 0), 0);
  const snapCounts: Partial<Record<SnapType, number>> = {};
  part?.snapPoints.forEach((s) => (snapCounts[s.type] = (snapCounts[s.type] ?? 0) + 1));

  return (
    <aside data-testid="inspector" className="w-72 shrink-0 overflow-y-auto border-l border-line bg-panel">
      <Section title={one ? 'Part' : `${sel.length} parts selected`}>
        {one && part ? (
          <div>
            <div className="text-[14px] font-semibold leading-snug" data-testid="sel-name">
              {part.name}
            </div>
            <div className="mt-0.5 font-mono text-[11.5px] text-muted">{shownSku(part.sku)}</div>
            {chain !== undefined ? (
              <div className="mt-2 rounded-md bg-panel-2 p-2 text-[12px]" data-testid="chain-info">
                {chain ? (
                  <>
                    <div className="num font-medium">
                      {chain.links} {chainKind(one.sku).on === 'pulley' ? 'teeth' : 'links'} · {chain.links * chainKind(one.sku).pitch} mm · {(chain.links * chainKind(one.sku).gPerLink).toFixed(1)} g
                    </div>
                    <div className="text-muted">
                      {chain.a.teeth}T → {chain.b.teeth}T ({(chain.b.teeth / chain.a.teeth).toFixed(2)}:1){chain.slack > chainKind(one.sku).pitch * 0.6 ? ` · ${chain.slack.toFixed(1)} mm slack` : ' · tight'}
                    </div>
                  </>
                ) : (
                  <div className="text-danger">This {isTreadSku(one.sku) ? 'tread' : 'chain'} lost its sprockets — delete it and draw it again with the {isTreadSku(one.sku) ? 'Tread' : 'Chain'} tool.</div>
                )}
              </div>
            ) : (
            <div className="mt-2 grid grid-cols-3 gap-2 text-center text-[11.5px]">
              <div className="rounded-md bg-panel-2 py-1.5">
                <div className="text-muted">Mass</div>
                <div className="num font-medium">{part.massGrams} g</div>
              </div>
              <div className="rounded-md bg-panel-2 py-1.5">
                <div className="text-muted">Price</div>
                <div className="num font-medium">${part.priceUsd.toFixed(2)}</div>
              </div>
              <div className="rounded-md bg-panel-2 py-1.5">
                <div className="text-muted">Holes</div>
                <div className="num font-medium">{part.snapPoints.length}</div>
              </div>
            </div>
            )}
            {part.tubing && (
              <div className="mt-2 rounded-md bg-panel-2 p-2 text-[12px]" data-testid="tubing-info">
                <div className="num font-medium">
                  {part.tubing.count} × {part.tubing.length} mm of {tubeSizeLabel(part.tubing)} · {part.tubing.duro}A
                </div>
                <div className="text-muted num">
                  ⌀{(2 * holderDims(part.tubing).tip).toFixed(0)} mm tip to tip · holder {holderDims(part.tubing).w} mm wide · <kbd>[</kbd> <kbd>]</kbd> slide on the shaft
                </div>
              </div>
            )}
            {part.plate && <PlateInfoPanel inst={one} part={part} />}
            {one.tie && <TieInfoPanel inst={one} />}
            <ShaftInfo id={one.instanceId} />
            {part.isCustom && <TintPicker sku={part.sku} tint={part.tint} />}
            {one.groupId && <div className="mt-2 text-[11.5px] text-muted">In group “{one.groupName || 'Group'}” (Ctrl+Shift+G to ungroup)</div>}
          </div>
        ) : (
          <div className="text-[12.5px] text-muted">
            Total mass <span className="num text-ink">{totalMass.toFixed(1)} g</span>
          </div>
        )}
      </Section>
      {one && euler && (
        <Section title="Transform">
          <div className="mb-1 text-[11px] text-muted">Position (mm)</div>
          <div className="grid grid-cols-[14px_1fr] items-center gap-x-1.5 gap-y-1">
            {AX.map((a, k) => (
              <div key={a} className="contents">
                <span className={`text-[11px] font-semibold ${AXC[k]}`}>{a}</span>
                <NumField testid={`pos-${a}`} label={`Position ${a} (mm)`} value={one.position[k]} suffix="mm" onCommit={(v) => setPos(k, v)} />
              </div>
            ))}
          </div>
          <div className="mb-1 mt-3 text-[11px] text-muted">Rotation (°, XYZ Euler)</div>
          <div className="grid grid-cols-[14px_1fr] items-center gap-x-1.5 gap-y-1">
            {AX.map((a, k) => (
              <div key={a} className="contents">
                <span className={`text-[11px] font-semibold ${AXC[k]}`}>{a}</span>
                <NumField testid={`rot-${a}`} label={`Rotation ${a} (°)`} value={([euler.x, euler.y, euler.z][k] * 180) / Math.PI} suffix="°" onCommit={(v) => setRot(k, v)} />
              </div>
            ))}
          </div>
          {one.snapAxis && (
            <div className="mt-2 text-[11px] text-muted">
              Mated axis ({new Vector3(...one.snapAxis).toArray().map((x) => x.toFixed(2)).join(', ')}) — <kbd>[</kbd> <kbd>]</kbd> slide, <kbd>R</kbd> rotate
            </div>
          )}
          <RelativeMove />
        </Section>
      )}
      {!one && (
        <Section title="Transform">
          <RelativeMove />
        </Section>
      )}
      <Section title="Actions">
        <div className="grid grid-cols-2 gap-1.5">
          <Btn onClick={st.toggleHidden}>
            <EyeOff size={14} /> Hide <kbd className="ml-auto">H</kbd>
          </Btn>
          <Btn active={sel.every((i) => i.ghosted)} onClick={st.toggleGhost}>
            <Ghost size={14} /> X-Ray <kbd className="ml-auto">G</kbd>
          </Btn>
          <Btn onClick={st.duplicateSelected}>
            <Copy size={14} /> Duplicate
          </Btn>
          <Btn onClick={() => st.mirrorSelected('x')}>
            <FlipHorizontal2 size={14} /> Mirror
          </Btn>
          <Btn data-testid="group-selection" onClick={() => st.set({ modal: 'group' })} disabled={sel.length < 2}>
            <Group size={14} /> {groupInfo.whole.length && groupInfo.whole.length + groupInfo.loose.length + groupInfo.partial.length > 1 ? 'Add / merge' : 'Group'}
          </Btn>
          <Btn onClick={st.ungroupSelected} disabled={!sel.some((i) => i.groupId)}>
            <Ungroup size={14} /> Ungroup
          </Btn>
          {groupInfo.partial.length > 0 && groupInfo.whole.length === 0 && (
            <Btn data-testid="group-remove-part" className="col-span-2" onClick={st.removeSelectedFromGroup} title="Take just the selected part(s) out of the group; the rest stays grouped">
              <LogOut size={14} /> Remove from “{groupInfo.partial[0].name}”
            </Btn>
          )}
          <Btn onClick={() => st.fastenJoint()}>
            <Bolt size={14} /> Fasten
          </Btn>
          <Btn tone="danger" onClick={st.removeSelected}>
            <Trash2 size={14} /> Delete
          </Btn>
        </div>
        <TurretPose />
        <TurnBy axisLabel={sel[0]?.snapAxis ? 'the mated axis' : 'world up (Y)'} onTurn={(d) => st.rotateSelected(d)} />
        <Btn tone="ghost" className="mt-1.5" onClick={st.unhideAll}>
          <Eye size={14} /> Unhide all
        </Btn>
      </Section>
      <GroupsPanel />
      {part && (
        <Section title="Snap points">
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(snapCounts).map(([t, n]) => (
              <span key={t} className="inline-flex items-center gap-1 rounded-full bg-panel-2 px-2 py-0.5 text-[11px]">
                <span className="h-2 w-2 rounded-full" style={{ background: SNAP_COLORS[t as SnapType] }} />
                {t} <span className="text-muted num">×{n}</span>
              </span>
            ))}
          </div>
          <details className="mt-2 text-[11px]">
            <summary className="cursor-pointer text-muted">Local coordinates</summary>
            <div className="mt-1 max-h-48 overflow-y-auto font-mono text-[10.5px]">
              {part.snapPoints.slice(0, 200).map((s) => (
                <div key={s.id} className="flex justify-between gap-2 border-b border-line/50 py-0.5">
                  <span style={{ color: SNAP_COLORS[s.type] }}>{s.id}</span>
                  <span className="text-muted num">
                    {s.position.map((x) => x.toFixed(1)).join(',')} n({s.normal.map((x) => x.toFixed(0)).join(',')})
                    {s.tapped ? ' T' : ''}
                    {s.male ? ' M' : ''}
                  </span>
                </div>
              ))}
            </div>
          </details>
        </Section>
      )}
    </aside>
  );
}

/** A polyurethane plate: what holds it, and its bendiness / thickness (changed right here, it re-bends live). */
function PlateInfoPanel({ inst, part }: { inst: PlacedInstance; part: import('../types/cad').CatalogPart }) {
  useCadStore((s) => s.plateVersion);
  const spec = part.plate!.spec;
  const c = plateConstraints(inst.instanceId);
  const sh = plateShape(inst.instanceId);
  const set = (p: Partial<PlateSpec>) => useCadStore.getState().applyPlate(inst.instanceId, { ...spec, ...p });
  const ties = c?.ties.filter((t) => t.kind === 'tie').length ?? 0;
  const tiePull = sh?.field.ties ?? [];
  return (
    <div className="mt-2 space-y-2 rounded-md bg-panel-2 p-2 text-[12px]" data-testid="plate-info">
      <div className="text-muted">
        {c?.clamps.length ? `Flat where ${c.clamps.length} solid part${c.clamps.length > 1 ? 's are' : ' is'} screwed on` : 'Nothing screwed on yet'}
        {ties ? ` · ${ties} zip tie${ties > 1 ? 's' : ''}` : ''}
        {sh && !sh.field.flat ? ` · bent (tightest radius ${Math.round(1 / Math.max(1e-6, sh.field.maxCurvature))} mm)` : ' · flat'}
      </div>
      {tiePull.some((t) => t.gap > 0.5) && (
        <div className="text-amber-600 dark:text-amber-400" data-testid="plate-taut">
          Too stiff to close {tiePull.filter((t) => t.gap > 0.5).length === 1 ? 'a tie' : `${tiePull.filter((t) => t.gap > 0.5).length} ties`}: {tiePull
            .filter((t) => t.gap > 0.5)
            .map((t) => `${t.gap.toFixed(1)} mm short at ${Math.round(t.force)} N`)
            .join(', ')}{' '}
          — make it bendier or thinner, or move the tie
        </div>
      )}
      <label className="block">
        <span className="flex justify-between text-muted">
          <span>Bendiness</span>
          <span className="num">
            {spec.bend} · ≈{plateShore(spec.bend)}
          </span>
        </span>
        {/* (applied when you let go: each value is a new plate) */}
        <input
          type="range"
          min={1}
          max={100}
          defaultValue={spec.bend}
          key={inst.sku}
          className="w-full"
          data-testid="plate-bend-inspector"
          onPointerUp={(e) => set({ bend: Number((e.target as HTMLInputElement).value) })}
          onKeyUp={(e) => set({ bend: Number((e.target as HTMLInputElement).value) })}
        />
      </label>
      <div className="flex items-center gap-2">
        <select className="field flex-1 py-0.5 text-[12px]" value={spec.t} onChange={(e) => set({ t: Number(e.target.value) })} aria-label="Thickness">
          {PLATE_THICKNESSES.map((t) => (
            <option key={t.t} value={t.t}>
              {t.label}
            </option>
          ))}
        </select>
        <Btn data-testid="plate-edit" onClick={() => useCadStore.getState().set({ modal: 'plate', plateEdit: inst.instanceId })}>
          Edit sketch…
        </Btn>
      </div>
    </div>
  );
}

/** A zip tie: which holes it runs through and how far apart they are. */
function TieInfoPanel({ inst }: { inst: PlacedInstance }) {
  const instances = useCadStore((s) => s.instances);
  const catalog = useCadStore((s) => s.catalog);
  useCadStore((s) => s.plateVersion);
  const path = tiePath(inst, new Map(instances.map((i) => [i.instanceId, i])), catalog);
  const name = (id: string) => (catalog[instances.find((i) => i.instanceId === id)?.sku ?? '']?.name ?? 'a removed part').replace(/\s*\(.*$/, '');
  return (
    <div className="mt-2 rounded-md bg-panel-2 p-2 text-[12px]" data-testid="tie-info">
      <div>
        Ties {name(inst.tie!.a[0])} to {name(inst.tie!.b[0])}
      </div>
      {path ? (
        <div className={path.span > TIE_REACH ? 'text-amber-600 dark:text-amber-400' : 'text-muted'}>
          Holes {path.span.toFixed(1)} mm apart{path.span > TIE_REACH ? ' — too far for one 100 mm zip tie' : path.span > 3 ? ' — runs taut' : ' — cinched tight'}
        </div>
      ) : (
        <div className="text-red-600 dark:text-red-400">A part it held was removed — delete this tie</div>
      )}
    </div>
  );
}
