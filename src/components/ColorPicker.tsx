// A drawing-app style colour picker: shade square (saturation × brightness), hue strip, hex / RGB / HSV fields,
// eyedropper (where the browser has one) and recent colours. `onPreview` fires while dragging (cheap), `onPick` once
// on release / Enter (saves).
import { useEffect, useRef, useState } from 'react';

type HSV = { h: number; s: number; v: number };
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

export function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  let s = m[1];
  if (s.length === 3) s = s.split('').map((c) => c + c).join('');
  const n = parseInt(s, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export const rgbToHex = (r: number, g: number, b: number) => '#' + [r, g, b].map((x) => clamp(Math.round(x), 0, 255).toString(16).padStart(2, '0')).join('');
export function rgbToHsv(r: number, g: number, b: number): HSV {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max };
}
export function hsvToRgb({ h, s, v }: HSV): [number, number, number] {
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}
const hsvToHex = (c: HSV) => rgbToHex(...hsvToRgb(c));

const RECENT_KEY = 'ignite3d-recent-colours';
function loadRecent(): string[] {
  try {
    return (JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as string[]).filter((c) => hexToRgb(c)).slice(0, 12);
  } catch {
    return [];
  }
}
function pushRecent(c: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([c, ...loadRecent().filter((x) => x !== c)].slice(0, 12)));
  } catch {
    /* private mode */
  }
}

const PRESETS = ['#ff6a13', '#e5484d', '#f5c518', '#2fb36b', '#2f7fe0', '#8a4fe0', '#ec4899', '#f2f2ee', '#8a8f98', '#2a2b2f'];

export function ColorPicker({ value, onPreview, onPick }: { value: string; onPreview: (hex: string) => void; onPick: (hex: string) => void }) {
  const [hsv, setHsv] = useState<HSV>(() => rgbToHsv(...(hexToRgb(value) ?? [255, 106, 19])));
  const [hexTxt, setHexTxt] = useState(value);
  const [recent, setRecent] = useState(loadRecent);
  const hsvRef = useRef(hsv);
  hsvRef.current = hsv;
  // follow outside changes (another part picked, reset to original)
  useEffect(() => {
    const rgb = hexToRgb(value);
    if (rgb && hsvToHex(hsvRef.current).toLowerCase() !== value.toLowerCase()) setHsv(rgbToHsv(...rgb));
    setHexTxt(value);
  }, [value]);
  const hex = hsvToHex(hsv);
  const rgb = hsvToRgb(hsv).map(Math.round) as [number, number, number];
  const preview = (c: HSV) => {
    setHsv(c);
    setHexTxt(hsvToHex(c));
    onPreview(hsvToHex(c));
  };
  const commit = (c: HSV = hsvRef.current) => {
    const h = hsvToHex(c);
    onPick(h);
    pushRecent(h);
    setRecent(loadRecent());
  };
  const pickHex = (h: string) => {
    const v = hexToRgb(h);
    if (!v) return;
    const c = rgbToHsv(...v);
    setHsv(c);
    setHexTxt(rgbToHex(...v));
    commit(c);
  };
  // drag on the shade square / hue strip
  const drag = (el: HTMLElement, e: React.PointerEvent, fn: (fx: number, fy: number) => HSV) => {
    const r = el.getBoundingClientRect();
    const at = (ev: { clientX: number; clientY: number }) => preview(fn(clamp((ev.clientX - r.left) / r.width, 0, 1), clamp((ev.clientY - r.top) / r.height, 0, 1)));
    el.setPointerCapture(e.pointerId);
    at(e);
    const move = (ev: PointerEvent) => at(ev);
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      commit();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };
  const eye = (window as unknown as { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } }).EyeDropper;
  const numField = (label: string, val: number, max: number, set: (x: number) => void, tid?: string) => (
    <label className="flex min-w-0 flex-col items-center gap-0.5 text-[10px] text-muted">
      <input
        data-testid={tid}
        type="number"
        min={0}
        max={max}
        value={Math.round(val)}
        className="field w-full min-w-0 px-1 py-0.5 text-center font-mono text-[11.5px] num"
        onChange={(e) => set(clamp(Number(e.target.value) || 0, 0, max))}
        onBlur={() => commit()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') commit();
        }}
      />
      {label}
    </label>
  );
  return (
    <div className="space-y-2" data-testid="color-picker">
      <div
        data-testid="cp-square"
        className="relative h-28 w-full cursor-crosshair touch-none select-none rounded"
        style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hsv.h} 100% 50%))` }}
        onPointerDown={(e) => drag(e.currentTarget, e, (fx, fy) => ({ ...hsvRef.current, s: fx, v: 1 - fy }))}
      >
        <span
          className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.5)]"
          style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: hex }}
        />
      </div>
      <div
        data-testid="cp-hue"
        className="relative h-3 w-full cursor-pointer touch-none select-none rounded-full"
        style={{ background: 'linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)' }}
        onPointerDown={(e) => drag(e.currentTarget, e, (fx) => ({ ...hsvRef.current, h: Math.min(359.9, fx * 360) }))}
      >
        <span className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.5)]" style={{ left: `${(hsv.h / 360) * 100}%`, background: `hsl(${hsv.h} 100% 50%)` }} />
      </div>
      <div className="flex items-center gap-1.5">
        <span className="h-7 w-7 shrink-0 rounded border border-line" style={{ background: hex }} />
        <input
          data-testid="cp-hex"
          className="field w-[76px] px-1.5 py-1 font-mono text-[12px] uppercase"
          value={hexTxt}
          onChange={(e) => setHexTxt(e.target.value)}
          onBlur={() => (hexToRgb(hexTxt) ? pickHex(hexTxt) : setHexTxt(hex))}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />
        {eye && (
          <button
            type="button"
            className="rounded px-1.5 py-1 text-[11px] text-accent hover:bg-panel"
            title="Pick a colour from anywhere on the screen"
            onClick={async () => {
              try {
                pickHex((await new eye().open()).sRGBHex);
              } catch {
                /* cancelled */
              }
            }}
          >
            eyedropper
          </button>
        )}
      </div>
      <div className="grid grid-cols-6 gap-1">
        {numField('R', rgb[0], 255, (x) => preview(rgbToHsv(x, rgb[1], rgb[2])), 'cp-r')}
        {numField('G', rgb[1], 255, (x) => preview(rgbToHsv(rgb[0], x, rgb[2])), 'cp-g')}
        {numField('B', rgb[2], 255, (x) => preview(rgbToHsv(rgb[0], rgb[1], x)), 'cp-b')}
        {numField('H°', hsv.h, 359, (x) => preview({ ...hsv, h: x }))}
        {numField('S%', hsv.s * 100, 100, (x) => preview({ ...hsv, s: x / 100 }))}
        {numField('V%', hsv.v * 100, 100, (x) => preview({ ...hsv, v: x / 100 }))}
      </div>
      <div className="flex flex-wrap gap-1">
        {PRESETS.map((c) => (
          <button key={c} type="button" title={c} aria-label={`Colour ${c}`} data-testid="tint-swatch" onClick={() => pickHex(c)} className={`h-5 w-5 rounded-full border ${hex.toLowerCase() === c ? 'ring-2 ring-accent ring-offset-1 ring-offset-panel' : 'border-line'}`} style={{ background: c }} />
        ))}
      </div>
      {recent.length > 0 && (
        <div>
          <div className="mb-0.5 text-[10.5px] text-muted">Recent</div>
          <div className="flex flex-wrap gap-1" data-testid="cp-recent">
            {recent.map((c) => (
              <button key={c} type="button" title={c} aria-label={`Recent colour ${c}`} onClick={() => pickHex(c)} className="h-5 w-5 rounded border border-line" style={{ background: c }} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
