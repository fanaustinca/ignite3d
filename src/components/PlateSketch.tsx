// Plate sketch: a side window to draw a polyurethane plate — rectangles, circles, slots and polygons added together
// or cut out, placed exactly with typed values and driving dimensions (like a simple Onshape sketch). The hole pattern
// (goBILDA or M4 8 mm) is punched automatically and shown live; thickness, bendiness and colour are set here too.
import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { Circle, Minus, MousePointer2, Pentagon, Plus, RectangleHorizontal, Ruler, Scissors, Trash2, X as XIcon } from 'lucide-react';
import { Btn } from './ui';
import { useCadStore } from '../store/useCadStore';
import {
  DEFAULT_PLATE,
  PLATE_COLORS,
  PLATE_THICKNESSES,
  applyDims,
  dimValue,
  moveShape,
  parsePlateSku,
  plateModulus,
  plateRegions,
  plateShore,
  regionHoles,
  shapeCentre,
  shapeRing,
  validPlate,
  type PlateSpec,
  type SketchDim,
  type SketchShape,
} from '../lib/plate/spec';
import type { Pt2 } from '../types/cad';

type SketchTool = 'select' | 'rect' | 'circle' | 'slot' | 'poly' | 'dim';
const LS = 'ignite3d-plate-last';
const newId = () => Math.random().toString(36).slice(2, 8);
const r1 = (x: number) => Math.round(x * 10) / 10;

function loadLast(): PlateSpec {
  try {
    const s = JSON.parse(localStorage.getItem(LS) ?? 'null') as PlateSpec | null;
    if (s && s.v === 1 && Array.isArray(s.shapes) && s.shapes.length) return s;
  } catch {
    /* none */
  }
  return DEFAULT_PLATE;
}

function Num({ label, value, set, step = 1, min, testid }: { label: string; value: number; set: (v: number) => void; step?: number; min?: number; testid?: string }) {
  const [text, setText] = useState(String(r1(value)));
  useEffect(() => setText(String(r1(value))), [value]);
  const commit = () => {
    // (a little arithmetic is fine: "96+24", "200/2")
    // (an emptied field is Number('') = 0: put the value back instead)
    let v = text.trim() ? Number(text) : NaN;
    if (!Number.isFinite(v) && /^[\d+\-*/. ()]+$/.test(text))
      try {
        v = Number(Function(`"use strict";return (${text})`)());
      } catch {
        v = NaN;
      }
    if (Number.isFinite(v)) set(min !== undefined ? Math.max(min, v) : v);
    else setText(String(r1(value)));
  };
  return (
    <label className="flex items-center gap-1.5 text-[12px]">
      <span className="w-14 shrink-0 text-muted">{label}</span>
      <input
        className="field w-full py-0.5 num"
        value={text}
        step={step}
        data-testid={testid}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            set(value + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 8 : 1));
          }
        }}
      />
      <span className="text-[11px] text-muted">mm</span>
    </label>
  );
}

export function PlateSketch() {
  const st = useCadStore.getState;
  const editId = useCadStore((s) => s.plateEdit);
  const editInst = useCadStore((s) => (s.plateEdit ? s.instances.find((i) => i.instanceId === s.plateEdit) : undefined));
  const [spec, setSpec] = useState<PlateSpec>(() => (editInst && parsePlateSku(editInst.sku)) || loadLast());
  const [tool, setTool] = useState<SketchTool>('select');
  const [sel, setSel] = useState<string | null>(spec.shapes[0]?.id ?? null);
  const [cutMode, setCutMode] = useState(false);
  const [snap8, setSnap8] = useState(true);
  const [view, setView] = useState({ cx: 0, cy: 0, s: 2.2 });
  const [draft, setDraftState] = useState<{ a: Pt2; b: Pt2 } | null>(null);
  // (kept in a ref too: pointer events can arrive faster than React re-renders)
  const draftRef = useRef<{ a: Pt2; b: Pt2 } | null>(null);
  const setDraft = (d: { a: Pt2; b: Pt2 } | null) => {
    draftRef.current = d;
    setDraftState(d);
  };
  const [polyPts, setPolyPts] = useState<Pt2[]>([]);
  const [hover, setHover] = useState<Pt2 | null>(null);
  const [dimA, setDimA] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 600, h: 520 });
  const drag = useRef<null | { kind: 'move'; id: string; from: Pt2; orig: SketchShape } | { kind: 'vertex'; id: string; k: number } | { kind: 'pan'; x: number; y: number; cx: number; cy: number }>(null);

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // fit the drawing on open
  useEffect(() => {
    const pts = spec.shapes.flatMap(shapeRing);
    if (!pts.length) return;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
    setView({ cx: (Math.max(...xs) + Math.min(...xs)) / 2, cy: (Math.max(...ys) + Math.min(...ys)) / 2, s: Math.min(6, Math.max(0.3, Math.min(size.w / (w + 60), size.h / (h + 60)))) });
  }, [size.w, size.h]); // eslint-disable-line react-hooks/exhaustive-deps

  const shapes = useMemo(() => applyDims(spec), [spec]);
  const regions = useMemo(() => plateRegions(spec), [spec]);
  const holes = useMemo(() => regions.flatMap((r) => regionHoles(r, spec.pattern)), [regions, spec.pattern]);
  const problem = validPlate(spec);
  const selected = shapes.find((s) => s.id === sel) ?? null;

  const X = (x: number) => size.w / 2 + (x - view.cx) * view.s;
  const Y = (y: number) => size.h / 2 - (y - view.cy) * view.s;
  const toMm = (e: { clientX: number; clientY: number }): Pt2 => {
    const r = svgRef.current!.getBoundingClientRect();
    return [view.cx + (e.clientX - r.left - size.w / 2) / view.s, view.cy - (e.clientY - r.top - size.h / 2) / view.s];
  };
  const snapPt = (p: Pt2): Pt2 => {
    const g = snap8 ? 8 : 1;
    return [Math.round(p[0] / g) * g, Math.round(p[1] / g) * g];
  };
  const path = (pts: Pt2[]) => (pts.length ? `M${pts.map((p) => `${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('L')}Z` : '');

  const update = (p: Partial<PlateSpec>) => setSpec((s) => ({ ...s, ...p }));
  const setShape = (id: string, f: (s: SketchShape) => SketchShape) => setSpec((s) => ({ ...s, shapes: s.shapes.map((x) => (x.id === id ? f(x) : x)) }));
  const addShape = (shape: SketchShape) => {
    setSpec((s) => ({ ...s, shapes: [...s.shapes, shape] }));
    setSel(shape.id);
  };
  const removeShape = (id: string) => {
    setSpec((s) => ({ ...s, shapes: s.shapes.filter((x) => x.id !== id), dims: (s.dims ?? []).filter((d) => d.a !== id && d.b !== id) }));
    setSel(null);
  };
  /** a shape moved by hand: its stored position is what applyDims starts from (driven shapes snap back to the dimension) */
  const shapeAt = (p: Pt2) => {
    for (let k = shapes.length - 1; k >= 0; k--) {
      const ring = shapeRing(shapes[k]);
      let inside = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
      }
      if (inside) return shapes[k];
    }
    return null;
  };

  function finishPoly() {
    if (polyPts.length >= 3) addShape({ id: newId(), kind: 'poly', pts: polyPts, ...(cutMode ? { cut: true } : {}) });
    setPolyPts([]);
  }

  function down(e: RPointerEvent<SVGSVGElement>) {
    (e.target as Element).setPointerCapture?.(e.pointerId);
    const raw = toMm(e);
    const p = snapPt(raw);
    if (e.button === 1 || e.button === 2 || (e.button === 0 && e.altKey)) {
      drag.current = { kind: 'pan', x: e.clientX, y: e.clientY, cx: view.cx, cy: view.cy };
      return;
    }
    if (tool === 'select') {
      // a polygon's corner handle
      if (selected?.kind === 'poly') {
        const k = selected.pts.findIndex((q) => Math.hypot(X(q[0]) - X(raw[0]), Y(q[1]) - Y(raw[1])) < 7);
        if (k >= 0) {
          drag.current = { kind: 'vertex', id: selected.id, k };
          return;
        }
      }
      const s = shapeAt(raw);
      setSel(s?.id ?? null);
      if (s) drag.current = { kind: 'move', id: s.id, from: p, orig: spec.shapes.find((x) => x.id === s.id)! };
      else drag.current = { kind: 'pan', x: e.clientX, y: e.clientY, cx: view.cx, cy: view.cy };
      return;
    }
    if (tool === 'poly') {
      if (polyPts.length >= 3 && Math.hypot(X(polyPts[0][0]) - X(p[0]), Y(polyPts[0][1]) - Y(p[1])) < 9) return finishPoly();
      setPolyPts((l) => [...l, p]);
      return;
    }
    if (tool === 'dim') {
      const near0 = Math.hypot(X(0) - X(raw[0]), Y(0) - Y(raw[1])) < 10;
      const s = near0 ? null : shapeAt(raw);
      const id = near0 ? 'origin' : s?.id;
      if (!id) return;
      if (!dimA) return setDimA(id);
      if (id === dimA || id === 'origin') return setDimA(id === dimA ? null : id);
      const a = dimA === 'origin' ? [0, 0] : shapeCentre(shapes.find((x) => x.id === dimA)!);
      const b = shapeCentre(shapes.find((x) => x.id === id)!);
      const dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1]);
      const axis: SketchDim['axis'] = dx > 2 * dy ? 'x' : dy > 2 * dx ? 'y' : 'd';
      const d: SketchDim = { id: newId(), a: dimA, b: id, axis, value: 0 };
      d.value = r1(dimValue(shapes, d));
      update({ dims: [...(spec.dims ?? []), d] });
      setDimA(null);
      return;
    }
    setDraft({ a: p, b: p });
  }
  function move(e: RPointerEvent<SVGSVGElement>) {
    const raw = toMm(e);
    const p = snapPt(raw);
    setHover(p);
    const d = drag.current;
    if (d?.kind === 'pan') {
      setView((v) => ({ ...v, cx: d.cx - (e.clientX - d.x) / v.s, cy: d.cy + (e.clientY - d.y) / v.s }));
      return;
    }
    if (d?.kind === 'move') {
      const dx = p[0] - d.from[0], dy = p[1] - d.from[1];
      setShape(d.id, () => moveShape(d.orig, dx, dy));
      return;
    }
    if (d?.kind === 'vertex') {
      setShape(d.id, (s) => (s.kind === 'poly' ? { ...s, pts: s.pts.map((q, i) => (i === d.k ? p : q)) } : s));
      return;
    }
    if (draftRef.current) setDraft({ a: draftRef.current.a, b: p });
  }
  function up() {
    drag.current = null;
    const d = draftRef.current;
    if (!d) return;
    const { a, b } = d;
    setDraft(null);
    const cut = cutMode ? { cut: true } : {};
    if (tool === 'rect') {
      const w = Math.abs(b[0] - a[0]), h = Math.abs(b[1] - a[1]);
      if (w < 2 || h < 2) return;
      addShape({ id: newId(), kind: 'rect', x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, w, h, ...cut });
    } else if (tool === 'circle') {
      const d = 2 * Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (d < 2) return;
      addShape({ id: newId(), kind: 'circle', x: a[0], y: a[1], d, ...cut });
    } else if (tool === 'slot') {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 2) return;
      addShape({ id: newId(), kind: 'slot', x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, len: len + 16, w: 16, rot: r1((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI), ...cut });
    }
  }
  function wheel(e: React.WheelEvent<SVGSVGElement>) {
    const p = toMm(e);
    const k = Math.exp(-e.deltaY * 0.0015);
    setView((v) => {
      const s = Math.min(20, Math.max(0.15, v.s * k));
      // keep the point under the mouse still
      return { s, cx: p[0] - ((p[0] - v.cx) * v.s) / s, cy: p[1] - ((p[1] - v.cy) * v.s) / s };
    });
  }

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (e.key === 'Enter' && tool === 'poly') finishPoly();
      if (e.key === 'Escape') {
        setPolyPts([]);
        setDraft(null);
        setDimA(null);
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel) removeShape(sel);
      const t = ({ v: 'select', r: 'rect', c: 'circle', s: 'slot', p: 'poly', d: 'dim' } as Record<string, SketchTool>)[e.key.toLowerCase()];
      if (t && !e.ctrlKey && !e.metaKey) {
        setTool(t);
        setPolyPts([]);
        setDimA(null);
      }
      e.stopPropagation();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });

  // grid lines (8 mm minor, 24 mm major — the goBILDA pattern pitch)
  const grid = useMemo(() => {
    const out: { x1: number; y1: number; x2: number; y2: number; major: boolean }[] = [];
    const step = view.s * 8 < 5 ? 24 : 8;
    const x0 = view.cx - size.w / 2 / view.s, x1 = view.cx + size.w / 2 / view.s;
    const y0 = view.cy - size.h / 2 / view.s, y1 = view.cy + size.h / 2 / view.s;
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) out.push({ x1: X(x), y1: 0, x2: X(x), y2: size.h, major: x % 24 === 0 });
    for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) out.push({ x1: 0, y1: Y(y), x2: size.w, y2: Y(y), major: y % 24 === 0 });
    return out;
  }, [view, size]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = () => {
    if (problem) return;
    try {
      localStorage.setItem(LS, JSON.stringify(spec));
    } catch {
      /* private mode */
    }
    const ok = st().applyPlate(editId, spec);
    if (ok) st().set({ modal: null, plateEdit: null });
  };
  const close = () => st().set({ modal: null, plateEdit: null });

  const xs = regions.flatMap((r) => r.outer.map((p) => p[0])), ys = regions.flatMap((r) => r.outer.map((p) => p[1]));
  const sizeText = xs.length ? `${r1(Math.max(...xs) - Math.min(...xs))} × ${r1(Math.max(...ys) - Math.min(...ys))} mm` : '';
  const tools: [SketchTool, typeof Circle, string, string][] = [
    ['select', MousePointer2, 'Select / move (drag empty space to pan, wheel to zoom)', 'V'],
    ['rect', RectangleHorizontal, 'Rectangle: drag corner to corner', 'R'],
    ['circle', Circle, 'Circle: drag from the centre', 'C'],
    ['slot', Minus, 'Slot: drag end to end', 'S'],
    ['poly', Pentagon, 'Polygon: click corners, click the first one (or Enter) to close', 'P'],
    ['dim', Ruler, 'Dimension: click two shapes (or the origin) — then type the distance', 'D'],
  ];

  return (
    <div className="fixed inset-y-0 right-0 z-50 flex w-[min(1080px,100vw)] flex-col border-l border-line bg-panel shadow-2xl" data-testid="plate-sketch">
      <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
        <div className="text-[14px] font-semibold">{editId ? 'Edit polyurethane plate' : 'New polyurethane plate'}</div>
        <span className="text-[12px] text-muted">{sizeText}</span>
        <span className="flex-1" />
        <Btn tone="ghost" onClick={close} title="Close (Esc)">
          <XIcon size={16} />
        </Btn>
      </div>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <div className="flex min-h-[320px] min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-1 border-b border-line px-2 py-1.5">
            {tools.map(([t, Icon, tip, k]) => (
              <Btn key={t} active={tool === t} title={`${tip} (${k})`} data-testid={`sketch-tool-${t}`} onClick={() => (setTool(t), setPolyPts([]), setDimA(null))}>
                <Icon size={15} />
              </Btn>
            ))}
            <span className="mx-1 h-5 w-px bg-line" />
            <Btn active={cutMode} title="New shapes cut a hole instead of adding plate" data-testid="sketch-cut" onClick={() => setCutMode((c) => !c)}>
              <Scissors size={14} /> Cut
            </Btn>
            <Btn active={snap8} title="Snap to the 8 mm grid (off: 1 mm)" onClick={() => setSnap8((v) => !v)}>
              {snap8 ? '8 mm' : '1 mm'}
            </Btn>
            <span className="ml-auto text-[11px] text-muted">
              {tool === 'poly' && polyPts.length ? `${polyPts.length} corners — click the first to close` : tool === 'dim' ? (dimA ? 'now the second shape' : 'click a shape or the origin') : hover ? `${r1(hover[0])}, ${r1(hover[1])}` : ''}
            </span>
          </div>
          <svg
            ref={svgRef}
            className="min-h-0 flex-1 touch-none select-none bg-panel-2"
            data-testid="sketch-canvas"
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onWheel={wheel}
            onDoubleClick={() => tool === 'poly' && finishPoly()}
            onContextMenu={(e) => e.preventDefault()}
            style={{ cursor: tool === 'select' ? 'default' : 'crosshair' }}
          >
            {grid.map((g, i) => (
              <line key={i} {...g} stroke="currentColor" className={g.major ? 'text-line' : 'text-line/40'} strokeWidth={g.major ? 1 : 0.5} />
            ))}
            <line x1={X(0)} y1={0} x2={X(0)} y2={size.h} stroke="#e5484d" strokeOpacity={0.5} />
            <line x1={0} y1={Y(0)} x2={size.w} y2={Y(0)} stroke="#30a46c" strokeOpacity={0.5} />
            <circle cx={X(0)} cy={Y(0)} r={dimA === 'origin' ? 6 : 4} fill={dimA === 'origin' ? '#ff6a13' : 'currentColor'} className="text-muted" />
            {/* the plate (shapes joined, cut-outs removed) */}
            {regions.map((r, i) => (
              <path key={i} d={path(r.outer) + r.holes.map(path).join('')} fill={spec.color} fillOpacity={0.55} fillRule="evenodd" stroke={spec.color} strokeWidth={1.5} />
            ))}
            {holes.map((h, i) => (
              <circle key={i} cx={X(h.x)} cy={Y(h.y)} r={(h.big ? 7 : 2.15) * view.s} className="fill-panel-2" stroke="currentColor" strokeOpacity={0.35} strokeWidth={0.6} />
            ))}
            {/* each shape's outline (cut shapes dashed red) */}
            {shapes.map((s) => (
              <path
                key={s.id}
                d={path(shapeRing(s))}
                fill="none"
                stroke={s.id === sel ? '#ff6a13' : s.cut ? '#e5484d' : 'currentColor'}
                className="text-ink/60"
                strokeWidth={s.id === sel ? 2 : 1}
                strokeDasharray={s.cut ? '5 3' : undefined}
                data-testid="sketch-shape"
              />
            ))}
            {selected?.kind === 'poly' && selected.pts.map((p, i) => <rect key={i} x={X(p[0]) - 4} y={Y(p[1]) - 4} width={8} height={8} fill="#ff6a13" />)}
            {/* dimensions */}
            {(spec.dims ?? []).map((d) => {
              const a = d.a === 'origin' ? ([0, 0] as Pt2) : shapes.find((x) => x.id === d.a) && shapeCentre(shapes.find((x) => x.id === d.a)!);
              const b = shapes.find((x) => x.id === d.b) && shapeCentre(shapes.find((x) => x.id === d.b)!);
              if (!a || !b) return null;
              const end: Pt2 = d.axis === 'x' ? [b[0], a[1]] : d.axis === 'y' ? [a[0], b[1]] : b;
              return (
                <g key={d.id} className="text-sky-600 dark:text-sky-400">
                  <line x1={X(a[0])} y1={Y(a[1])} x2={X(end[0])} y2={Y(end[1])} stroke="currentColor" strokeWidth={1.2} markerEnd="url(#arr)" markerStart="url(#arr)" />
                  {d.axis !== 'd' && <line x1={X(end[0])} y1={Y(end[1])} x2={X(b[0])} y2={Y(b[1])} stroke="currentColor" strokeDasharray="3 3" strokeWidth={0.8} />}
                  <text x={(X(a[0]) + X(end[0])) / 2 + 4} y={(Y(a[1]) + Y(end[1])) / 2 - 5} fontSize={12} fill="currentColor" className="font-mono">
                    {r1(d.value)}
                  </text>
                </g>
              );
            })}
            <defs>
              <marker id="arr" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                <path d="M0,0L10,5L0,10z" fill="currentColor" />
              </marker>
            </defs>
            {/* drawing in progress */}
            {draft && tool === 'rect' && <rect x={Math.min(X(draft.a[0]), X(draft.b[0]))} y={Math.min(Y(draft.a[1]), Y(draft.b[1]))} width={Math.abs(X(draft.b[0]) - X(draft.a[0]))} height={Math.abs(Y(draft.b[1]) - Y(draft.a[1]))} fill="#ff6a13" fillOpacity={0.15} stroke="#ff6a13" />}
            {draft && tool === 'circle' && <circle cx={X(draft.a[0])} cy={Y(draft.a[1])} r={Math.hypot(draft.b[0] - draft.a[0], draft.b[1] - draft.a[1]) * view.s} fill="#ff6a13" fillOpacity={0.15} stroke="#ff6a13" />}
            {draft && tool === 'slot' && <line x1={X(draft.a[0])} y1={Y(draft.a[1])} x2={X(draft.b[0])} y2={Y(draft.b[1])} stroke="#ff6a13" strokeOpacity={0.5} strokeWidth={16 * view.s} strokeLinecap="round" />}
            {polyPts.length > 0 && <polyline points={[...polyPts, ...(hover ? [hover] : [])].map((p) => `${X(p[0])},${Y(p[1])}`).join(' ')} fill="none" stroke="#ff6a13" strokeWidth={1.5} />}
            {draft && (
              <text x={X(draft.b[0]) + 10} y={Y(draft.b[1]) - 10} fontSize={12} className="fill-ink font-mono">
                {tool === 'rect' ? `${r1(Math.abs(draft.b[0] - draft.a[0]))} × ${r1(Math.abs(draft.b[1] - draft.a[1]))}` : tool === 'circle' ? `⌀${r1(2 * Math.hypot(draft.b[0] - draft.a[0], draft.b[1] - draft.a[1]))}` : `${r1(Math.hypot(draft.b[0] - draft.a[0], draft.b[1] - draft.a[1]) + 16)}`}
              </text>
            )}
          </svg>
        </div>

        <div className="w-full shrink-0 space-y-3 overflow-y-auto border-t border-line p-3 md:w-[300px] md:border-l md:border-t-0">
          <section>
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">{selected ? `Shape (${selected.kind === 'rect' ? 'rectangle' : selected.kind === 'poly' ? 'polygon' : selected.kind})` : 'Shape'}</div>
            {!selected && <div className="text-[12px] text-muted">Draw with the tools above, or click a shape to change it.</div>}
            {selected && (
              <div className="space-y-1" data-testid="sketch-props">
                {selected.kind !== 'poly' && (
                  <>
                    <Num label="X" value={selected.x} set={(v) => setShape(selected.id, (s) => moveShape(s, v - (s as { x: number }).x, 0))} testid="sk-x" />
                    <Num label="Y" value={selected.y} set={(v) => setShape(selected.id, (s) => moveShape(s, 0, v - (s as { y: number }).y))} testid="sk-y" />
                  </>
                )}
                {selected.kind === 'rect' && (
                  <>
                    <Num label="Width" value={selected.w} min={1} set={(v) => setShape(selected.id, (s) => ({ ...s, w: v }) as SketchShape)} testid="sk-w" />
                    <Num label="Height" value={selected.h} min={1} set={(v) => setShape(selected.id, (s) => ({ ...s, h: v }) as SketchShape)} testid="sk-h" />
                    <Num label="Corners" value={selected.r ?? 0} min={0} set={(v) => setShape(selected.id, (s) => ({ ...s, r: v }) as SketchShape)} testid="sk-r" />
                    <Num label="Turn °" value={selected.rot ?? 0} set={(v) => setShape(selected.id, (s) => ({ ...s, rot: v }) as SketchShape)} />
                  </>
                )}
                {selected.kind === 'circle' && <Num label="Diameter" value={selected.d} min={1} set={(v) => setShape(selected.id, (s) => ({ ...s, d: v }) as SketchShape)} testid="sk-d" />}
                {selected.kind === 'slot' && (
                  <>
                    <Num label="Length" value={selected.len} min={1} set={(v) => setShape(selected.id, (s) => ({ ...s, len: v }) as SketchShape)} />
                    <Num label="Width" value={selected.w} min={1} set={(v) => setShape(selected.id, (s) => ({ ...s, w: v }) as SketchShape)} />
                    <Num label="Turn °" value={selected.rot ?? 0} set={(v) => setShape(selected.id, (s) => ({ ...s, rot: v }) as SketchShape)} />
                  </>
                )}
                {selected.kind === 'poly' && <div className="text-[12px] text-muted">{selected.pts.length} corners — drag the orange handles.</div>}
                <div className="flex gap-1 pt-1">
                  <Btn active={!!selected.cut} onClick={() => setShape(selected.id, (s) => ({ ...s, cut: !s.cut }))} data-testid="sk-cut">
                    <Scissors size={13} /> {selected.cut ? 'Cut out' : 'Adds plate'}
                  </Btn>
                  <Btn tone="danger" onClick={() => removeShape(selected.id)}>
                    <Trash2 size={13} /> Delete
                  </Btn>
                </div>
              </div>
            )}
          </section>

          {!!spec.dims?.length && (
            <section>
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">Dimensions</div>
              <div className="space-y-1" data-testid="sketch-dims">
                {spec.dims.map((d) => (
                  <div key={d.id} className="flex items-center gap-1">
                    <select className="field py-0.5 text-[12px]" value={d.axis} onChange={(e) => update({ dims: spec.dims!.map((x) => (x.id === d.id ? { ...x, axis: e.target.value as SketchDim['axis'] } : x)) })}>
                      <option value="x">↔ X</option>
                      <option value="y">↕ Y</option>
                      <option value="d">⤢ apart</option>
                    </select>
                    <div className="flex-1">
                      <Num label="" value={d.value} min={0} set={(v) => update({ dims: spec.dims!.map((x) => (x.id === d.id ? { ...x, value: v } : x)) })} testid="sk-dim" />
                    </div>
                    <Btn tone="ghost" onClick={() => update({ dims: spec.dims!.filter((x) => x.id !== d.id) })}>
                      <XIcon size={12} />
                    </Btn>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">Plate</div>
            <input className="field w-full" placeholder="Name (optional), e.g. Intake ramp" value={spec.name ?? ''} maxLength={60} onChange={(e) => update({ name: e.target.value })} data-testid="plate-name" />
            <label className="block text-[12px]">
              <span className="text-muted">Hole pattern</span>
              <select className="field mt-0.5 w-full" value={spec.pattern} onChange={(e) => update({ pattern: e.target.value as PlateSpec['pattern'] })} data-testid="plate-pattern">
                <option value="gobilda">goBILDA pattern (as on U-channel: 14 mm bores + M4)</option>
                <option value="m4">M4 only, 8 mm grid</option>
                <option value="none">No holes</option>
              </select>
            </label>
            <label className="block text-[12px]">
              <span className="text-muted">Thickness</span>
              <select className="field mt-0.5 w-full" value={spec.t} onChange={(e) => update({ t: Number(e.target.value) })} data-testid="plate-thickness">
                {PLATE_THICKNESSES.map((t) => (
                  <option key={t.t} value={t.t}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-[12px]">
              <span className="flex justify-between text-muted">
                <span>Bendiness</span>
                <span className="num">
                  {spec.bend} · ≈{plateShore(spec.bend)} · E {plateModulus(spec.bend) >= 10 ? Math.round(plateModulus(spec.bend)) : plateModulus(spec.bend).toFixed(1)} MPa
                </span>
              </span>
              <input type="range" min={1} max={100} value={spec.bend} className="w-full accent-[var(--accent,#ff6a13)]" onChange={(e) => update({ bend: Number(e.target.value) })} data-testid="plate-bend" />
              <span className="flex justify-between text-[10.5px] text-muted">
                <span>stiff</span>
                <span>floppy</span>
              </span>
            </label>
            <div className="flex flex-wrap gap-1.5">
              {PLATE_COLORS.map((c) => (
                <button key={c} type="button" title={c} onClick={() => update({ color: c })} className={`h-6 w-6 rounded-full border-2 ${spec.color === c ? 'border-accent' : 'border-line'}`} style={{ background: c }} />
              ))}
              <input type="color" value={spec.color} onChange={(e) => update({ color: e.target.value })} className="h-6 w-8 cursor-pointer rounded border border-line bg-transparent" title="Any colour" />
            </div>
            <div className="text-[11.5px] text-muted">{holes.length} holes{regions[0] ? ` · ${Math.round(regions.reduce((a, r) => a + Math.abs(r.outer.reduce((s, p, i, arr) => s + p[0] * arr[(i + 1) % arr.length][1] - arr[(i + 1) % arr.length][0] * p[1], 0) / 2), 0) / 100) / 100} dm²` : ''}</div>
          </section>

          {problem && <div className="rounded-md bg-red-500/10 px-2 py-1.5 text-[12px] text-red-600 dark:text-red-400" data-testid="plate-problem">{problem}</div>}
          <div className="flex gap-2">
            <Btn tone="accent" className="flex-1 justify-center" disabled={!!problem} onClick={save} data-testid="plate-save">
              <Plus size={14} /> {editId ? 'Update plate' : 'Place plate'}
            </Btn>
            <Btn onClick={close}>Cancel</Btn>
          </div>
          <p className="text-[11px] leading-snug text-muted">
            The plate bends: screw a solid part on and the sheet lies flat on it there; zip tie a hole to something and it bends toward it, as far as the tie can pull. Thinner and bendier sheets give more.
          </p>
        </div>
      </div>
    </div>
  );
}
