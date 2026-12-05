// Dialogs for the Tubing tool (surgical tubing roller settings) and for naming a group.
import { useMemo, useState } from 'react';
import { useCadStore, nextGroupName, patternDir, type PatternAxis } from '../store/useCadStore';
import { Box3, Vector3 } from 'three';
import { instanceMatrix, v3 } from '../lib/snap';
import { selectionGroups } from '../lib/groups';
import { holderDims, TUBING_PRESETS, tubeSizeLabel, validTubing, type TubingSpec } from '../lib/tubing';
import { Btn, Modal } from './ui';

function Num({ label, value, onChange, step = 0.1, min, max, suffix, testid, hint }: { label: string; value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number; suffix: string; testid: string; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11.5px] font-medium text-muted">{label}</span>
      <span className="flex items-center gap-1.5">
        <input
          data-testid={testid}
          type="number"
          className="field w-full px-2 py-1.5 font-mono text-[13px] num"
          value={Number.isFinite(value) ? Math.round(value * 100) / 100 : ''}
          step={step}
          min={min}
          max={max}
          onChange={(e) => onChange(Number(e.target.value))}
          onKeyDown={(e) => e.stopPropagation()}
        />
        <span className="w-6 text-[11px] text-muted">{suffix}</span>
      </span>
      {hint && <span className="mt-0.5 block text-[10.5px] text-muted">{hint}</span>}
    </label>
  );
}

/** End view of the roller: holder, bore and the tubes, to scale. */
function TubingPreview({ spec }: { spec: TubingSpec }) {
  const d = holderDims(spec);
  const R = d.tip + 4;
  const s = 90 / R;
  return (
    <svg viewBox="-100 -100 200 200" className="h-44 w-44 shrink-0" aria-label="Roller end view">
      <circle r={d.tip * s} fill="none" stroke="currentColor" strokeOpacity={0.18} strokeDasharray="3 4" />
      {Array.from({ length: spec.count }, (_, k) => {
        const a = (2 * Math.PI * k) / spec.count;
        const x0 = (d.r - 5) * s, x1 = d.tip * s;
        const h = (spec.od / 2) * s;
        return (
          <g key={k} transform={`rotate(${(a * 180) / Math.PI})`}>
            <rect x={x0} y={-h} width={x1 - x0} height={2 * h} rx={h} fill={spec.duro >= 45 ? '#c9cdd4' : '#d39a5b'} />
            <rect x={x0} y={(-spec.id / 2) * s} width={x1 - x0} height={spec.id * s} fill="#00000033" />
          </g>
        );
      })}
      <circle r={d.r * s} fill="#2b2d31" />
      <polygon points={Array.from({ length: 6 }, (_, k) => `${4.6 * s * Math.cos((k * Math.PI) / 3)},${4.6 * s * Math.sin((k * Math.PI) / 3)}`).join(' ')} fill="var(--panel, #fff)" />
      <text y={96} textAnchor="middle" fontSize={10} fill="currentColor" opacity={0.6}>
        ⌀{(2 * d.tip).toFixed(0)} mm tip to tip
      </text>
    </svg>
  );
}

export function TubingModal() {
  const st = useCadStore();
  const [spec, setSpec] = useState<TubingSpec>(st.tubingSpec);
  const [holders, setHolders] = useState(1);
  const d = holderDims(spec);
  const [spacing, setSpacing] = useState(d.w + 4);
  const err = validTubing(spec);
  const shaft = st.tubingTarget ? st.instances.find((i) => i.instanceId === st.tubingTarget!.instanceId) : null;
  const shaftPart = shaft ? st.catalog[shaft.sku] : null;
  const shaftLen = shaftPart?.bounds ? shaftPart.bounds[1][1] - shaftPart.bounds[0][1] : null;
  const span = (holders - 1) * Math.max(d.w, spacing) + d.w;
  const tooLong = shaftLen !== null && span > shaftLen;
  const preset = TUBING_PRESETS.findIndex((p) => Math.abs(p.id - spec.id) < 0.01 && Math.abs(p.od - spec.od) < 0.01 && p.duro === spec.duro);
  const close = () => st.set({ modal: null, tubingTarget: null });
  const add = () => {
    if (err || tooLong) return;
    st.addTubing(spec, holders, spacing);
    st.set({ modal: null });
  };
  const set = (p: Partial<TubingSpec>) => setSpec((s) => ({ ...s, ...p }));
  const totalMm = useMemo(() => holders * spec.count * spec.length, [holders, spec]);
  return (
    <Modal testid="tubing-modal" title="Surgical tubing roller" onClose={close}>
      <div className="mb-3 text-[12.5px] text-muted">
        On <b className="text-ink">{shaftPart?.name ?? 'shaft'}</b>
        {shaftLen ? ` (${shaftLen.toFixed(0)} mm)` : ''}. A printed holder with an 8 mm REX bore locks onto the shaft; each tube is cut to length and pushed into a radial hole.
      </div>
      <div className="flex flex-wrap gap-5">
        <TubingPreview spec={spec} />
        <div className="min-w-[260px] flex-1 space-y-3">
          <div>
            <span className="mb-1 block text-[11.5px] font-medium text-muted">Tubes per holder</span>
            <div className="flex gap-1" role="radiogroup">
              {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                <button
                  type="button"
                  key={n}
                  data-testid={`tubing-count-${n}`}
                  onClick={() => set({ count: n })}
                  className={`h-8 w-8 rounded-md text-[13px] font-semibold num ${spec.count === n ? 'bg-accent text-white' : 'bg-panel-2 hover:ring-1 hover:ring-accent/40'}`}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>
          <label className="block">
            <span className="mb-1 block text-[11.5px] font-medium text-muted">Tubing</span>
            <select
              data-testid="tubing-preset"
              className="field w-full py-1.5 text-[12.5px]"
              value={preset}
              onChange={(e) => {
                const p = TUBING_PRESETS[Number(e.target.value)];
                if (p) set({ id: p.id, od: p.od, duro: p.duro });
              }}
            >
              {preset < 0 && <option value={-1}>Custom — {tubeSizeLabel(spec)}, {spec.duro}A</option>}
              {TUBING_PRESETS.map((p, k) => (
                <option key={p.label} value={k}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <Num label="Inner diameter (ID)" testid="tubing-id" value={spec.id} onChange={(v) => set({ id: v })} suffix="mm" hint={`${(spec.id / 25.4).toFixed(3)}″`} />
            <Num label="Outer diameter (OD)" testid="tubing-od" value={spec.od} onChange={(v) => set({ od: v })} suffix="mm" hint={`${(spec.od / 25.4).toFixed(3)}″`} />
            <Num label="Durometer" testid="tubing-duro" value={spec.duro} onChange={(v) => set({ duro: Math.round(v) })} step={5} min={10} max={95} suffix="A" hint="Latex ≈ 35A, silicone ≈ 50A" />
            <Num label="Cut length (each)" testid="tubing-length" value={spec.length} onChange={(v) => set({ length: Math.round(v) })} step={5} min={20} max={300} suffix="mm" hint={`${d.out.toFixed(0)} mm sticks out · ${d.insert.toFixed(0)} mm in the holder`} />
            <Num label="Holders along the shaft" testid="tubing-holders" value={holders} onChange={(v) => setHolders(Math.max(1, Math.min(8, Math.round(v) || 1)))} step={1} min={1} max={8} suffix="×" />
            <Num label="Holder spacing" testid="tubing-spacing" value={spacing} onChange={setSpacing} step={1} min={d.w} suffix="mm" hint={`holder is ${d.w} mm wide`} />
          </div>
          <div className="rounded-md bg-panel-2 p-2 text-[12px]" data-testid="tubing-summary">
            Cut <b className="num">{holders * spec.count}</b> pieces × <b className="num">{spec.length} mm</b> = <b className="num">{(totalMm / 304.8).toFixed(2)} ft</b> of {tubeSizeLabel(spec)} tubing · ⌀{(2 * d.tip).toFixed(0)} mm roller
          </div>
          {(err || tooLong) && (
            <div className="text-[12px] text-danger" data-testid="tubing-error">
              {err ?? `${holders} holders need ${span.toFixed(0)} mm — the shaft is only ${shaftLen?.toFixed(0)} mm.`}
            </div>
          )}
        </div>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Btn onClick={close}>Cancel</Btn>
        <Btn tone="accent" data-testid="tubing-add" disabled={!!err || tooLong} onClick={add}>
          Add to shaft
        </Btn>
      </div>
    </Modal>
  );
}

export function GroupNameModal() {
  const st = useCadStore();
  const info = selectionGroups(st.instances, st.selection);
  const units = info.whole.length + info.loose.length + info.partial.length;
  // selection that already holds group(s): add to one of them, or merge them; a fresh group is still an option
  const canAdd = info.whole.length >= 1 && units > 1;
  const merging = info.whole.length >= 2;
  const [name, setName] = useState(() => (merging ? info.whole.map((g) => g.name).join(' + ').slice(0, 40) : nextGroupName(st.instances)));
  const close = () => st.set({ modal: null });
  const ok = () => {
    if (merging) st.mergeSelectedGroups(name);
    else st.groupSelected(name);
    close();
  };
  return (
    <Modal testid="group-modal" title={merging ? `Merge ${info.whole.length} groups` : `Group ${st.selection.length} parts`} onClose={close}>
      {canAdd && (
        <div className="mb-4 space-y-1.5" data-testid="group-add-options">
          {info.whole.map((g) => (
            <Btn key={g.id} className="w-full justify-start" data-testid="group-add-to" onClick={() => (st.addSelectionToGroup(g.id), close())}>
              Add the rest to “{g.name}” <span className="ml-auto text-muted">keeps it as it is</span>
            </Btn>
          ))}
          <div className="pt-1 text-[11.5px] text-muted">…or {merging ? 'merge them into one new group (each group is kept inside it and can be taken out again):' : 'make a new group:'}</div>
        </div>
      )}
      {!canAdd && <p className="mb-3 text-muted">Grouped parts move, rotate, copy and mirror together — build the robot in chunks (drivetrain, intake, arm…) and snap the chunks together.</p>}
      <input
        data-testid="group-name"
        autoFocus
        className="field w-full px-2 py-2 text-[14px]"
        value={name}
        maxLength={40}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') ok();
          if (e.key === 'Escape') close();
        }}
        onFocus={(e) => e.target.select()}
      />
      <div className="mt-4 flex justify-end gap-2">
        <Btn onClick={close}>Cancel</Btn>
        <Btn tone="accent" data-testid="group-ok" onClick={ok} disabled={!name.trim()}>
          {merging ? 'Merge' : 'Group'}
        </Btn>
      </div>
    </Modal>
  );
}

/** Pattern tool: repeat the selection along an axis. */
export function PatternModal() {
  const st = useCadStore();
  const sel = st.instances.filter((i) => st.selection.includes(i.instanceId));
  const axes: { k: PatternAxis; label: string }[] = [
    { k: 'shaft', label: 'Along its shaft' },
    { k: 'hole', label: 'Mated hole axis' },
    { k: 'x', label: 'X' },
    { k: 'y', label: 'Y (up)' },
    { k: 'z', label: 'Z' },
  ];
  const ok = axes.filter((a) => patternDir(st.instances, sel, a.k));
  const [axis, setAxis] = useState<PatternAxis>(ok[0]?.k ?? 'x');
  // default spacing: the selection's size along that axis, rounded up to the 8 mm hole pitch
  const size = useMemo(() => {
    const d = patternDir(st.instances, sel, axis);
    if (!d || !sel.length) return 24;
    const box = new Box3();
    for (const i of sel) {
      const p = st.catalog[i.sku];
      const b = p?.bounds;
      if (b) box.union(new Box3(v3(b[0]), v3(b[1])).applyMatrix4(instanceMatrix(i)));
      else box.expandByPoint(v3(i.position));
    }
    const s = box.getSize(new Vector3());
    const ext = Math.abs(s.x * d.x) + Math.abs(s.y * d.y) + Math.abs(s.z * d.z);
    return Math.max(8, Math.ceil((ext + 0.5) / 8) * 8);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [axis, st.selection]);
  const [count, setCount] = useState(3);
  const [spacing, setSpacing] = useState<number | null>(null);
  const sp = spacing ?? size;
  const close = () => st.set({ modal: null });
  const go = () => {
    if (st.patternSelected(count, sp, axis)) close();
  };
  return (
    <Modal testid="pattern-modal" title={`Pattern ${sel.length} part${sel.length === 1 ? '' : 's'}`} onClose={close}>
      <div className="space-y-3">
        <div>
          <span className="mb-1 block text-[11.5px] font-medium text-muted">Direction</span>
          <div className="flex flex-wrap gap-1.5">
            {axes.map((a) => {
              const can = ok.some((o) => o.k === a.k);
              return (
                <Btn key={a.k} data-testid={`pattern-axis-${a.k}`} active={axis === a.k} disabled={!can} onClick={() => can && (setAxis(a.k), setSpacing(null))} title={can ? '' : a.k === 'shaft' ? 'Put the part on a shaft first (Shaft tool, Y)' : 'Snap the part to a hole first'}>
                  {a.label}
                </Btn>
              );
            })}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Num label="Copies in total" value={count} onChange={(v) => setCount(Math.max(2, Math.min(40, Math.round(v) || 2)))} step={1} min={2} max={40} suffix="×" testid="pattern-count" />
          <Num label="Spacing" value={sp} onChange={(v) => setSpacing(v)} step={8} suffix="mm" testid="pattern-spacing" hint="8 mm = one goBILDA hole" />
        </div>
        <p className="text-[11.5px] text-muted">Copies of parts on a shaft stay on it, and slide with [ ] like the original.</p>
        <div className="flex justify-end gap-2">
          <Btn onClick={close}>Cancel</Btn>
          <Btn data-testid="pattern-go" tone="accent" onClick={go}>
            Add {count - 1} cop{count - 1 === 1 ? 'y' : 'ies'}
          </Btn>
        </div>
      </div>
    </Modal>
  );
}
