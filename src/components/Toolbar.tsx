import {
  AlignVerticalJustifyStart,
  ArrowDownToLine,
  Bolt,
  Box,
  Camera,
  Cloud,
  CircleHelp,
  ClipboardList,
  Crosshair,
  Download,
  Eye,
  FocusIcon,
  FolderOpen,
  FlipHorizontal2,
  FlipVertical2,
  Github,
  Gamepad2,
  Ghost,
  Magnet,
  Maximize,
  MessageSquare,
  PackagePlus,
  Moon,
  MousePointer2,
  Move3d,
  Redo2,
  Rotate3d,
  Search,
  Share2,
  ShieldCheck,
  Sun,
  Undo2,
  Wrench,
  Link2,
  Fan,
  Ruler,
  BoxSelect,
  GitCommitHorizontal,
  Columns3,
  Layers2,
  Tractor,
  WifiOff,
  History,
  Settings,
  Cable,
  Spline,
  Boxes,
  Car,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { redo, undo, useCadStore } from '../store/useCadStore';
import { LogoMark, Wordmark } from './Logo';
import { Btn, Divider, Tip } from './ui';
import { APP_VERSION } from '../version';
import { viewportBus } from '../viewport/Viewport';
import { useCheckStore } from '../services/robotCheck';
import { FEEDBACK_FORM, PART_REQUEST_FORM } from '../config/links';
import { useCloudStore } from '../services/cloud';
import { usePresence } from '../services/presence';
import { useProjectStore } from '../services/projects';
import { loadExample } from '../lib/loadExample';
import { EXAMPLE_KINDS } from '../lib/example';
import { ASSEMBLIES } from '../lib/assemblies';
import { startAssembly } from '../lib/loadAssembly';

/** Save what the 3D view shows as a PNG (engineering notebook, sharing a design). */
export function saveScreenshot() {
  const canvas = document.querySelector('[data-testid="viewport"] canvas, canvas') as HTMLCanvasElement | null;
  if (!canvas) return;
  const a = document.createElement('a');
  a.href = canvas.toDataURL('image/png');
  a.download = `ignite3d-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`;
  a.click();
  useCadStore.getState().toast('Saved a screenshot of the 3D view', 'ok');
}

export interface ToolEntry {
  id: string;
  label: string;
  icon: LucideIcon;
  keys?: string;
  /** extra words the search matches */
  words?: string;
  run: () => void;
  active?: boolean;
  disabled?: boolean;
  testid?: string;
}

const USE_KEY = 'ignite3d-tool-uses';
function loadUses(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(USE_KEY) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
}
function countUse(id: string) {
  try {
    const u = loadUses();
    u[id] = (u[id] ?? 0) + 1;
    localStorage.setItem(USE_KEY, JSON.stringify(u));
  } catch {
    /* private mode */
  }
}

/** Every tool / view toggle / action, for the "All tools" search (the toolbar only shows the most used). */
function useToolList(): ToolEntry[] {
  const s = useCadStore();
  const check = useCheckStore();
  const hasSel = s.selection.length > 0;
  const toggleTool = (t: typeof s.tool, extra: Partial<ReturnType<typeof useCadStore.getState>> = {}) => s.set({ tool: s.tool === t ? 'select' : t, placingSku: null, ...extra });
  return [
    { id: 'select', label: 'Select & move', icon: MousePointer2, keys: 'Esc', run: () => s.set({ tool: 'select', placingSku: null }), active: s.tool === 'select' && !s.placingSku },
    { id: 'fasten', label: 'Smart Fasten — click an M4 hole in a joint', icon: Wrench, keys: 'F', words: 'screw bolt', run: () => toggleTool('fasten'), active: s.tool === 'fasten', testid: 'tool-fasten' },
    { id: 'chain', label: 'Chain — click two sprockets', icon: Link2, keys: 'N', words: 'sprocket roller chain', run: () => toggleTool('chain', { chainFirst: null }), active: s.tool === 'chain', testid: 'tool-chain' },
    { id: 'tread', label: 'Tread — click two track sprockets / pulleys for a track or belt', icon: Tractor, keys: 'Shift+N', words: 'track tank tread belt grid badlands conveyor', run: () => toggleTool('tread', { chainFirst: null }), active: s.tool === 'tread', testid: 'tool-tread' },
    { id: 'tubing', label: 'Surgical tubing — click a shaft', icon: Fan, keys: 'T', words: 'intake flaps', run: () => toggleTool('tubing', { tubingTarget: null }), active: s.tool === 'tubing', testid: 'tool-tubing' },
    { id: 'shaft', label: 'Shaft — put parts on a shaft (they ride and slide on it)', icon: GitCommitHorizontal, keys: 'Y', words: 'bind axle', run: () => toggleTool('shaft', { shaftPick: null }), active: s.tool === 'shaft', testid: 'tool-shaft' },
    { id: 'ziptie', label: 'Ziptie — tie any two holes together', icon: Cable, keys: 'Z', words: 'zip tie cable tie strap tie wrap hold slant', run: () => toggleTool('ziptie', { tiePick: null }), active: s.tool === 'ziptie', testid: 'tool-ziptie' },
    { id: 'plate', label: 'Polyurethane plate — draw a bendable sheet', icon: Spline, keys: 'Shift+P', words: 'polyurethane sheet plate flexible bend sketch draw custom shape polycarb ramp', run: () => s.set({ modal: 'plate', plateEdit: null }), testid: 'tool-plate' },
    { id: 'mate', label: 'Mate faces — sit one face flat on another (any angle)', icon: Layers2, keys: 'U', words: 'flush align face', run: () => toggleTool('mate', { mateFrom: null }), active: s.tool === 'mate', testid: 'tool-mate' },
    { id: 'pattern', label: 'Pattern — repeat the selection N times', icon: Columns3, keys: 'P', words: 'array copy repeat linear', run: () => s.set({ modal: 'pattern' }), disabled: !hasSel, testid: 'tool-pattern' },
    { id: 'measure', label: 'Measure — click two points', icon: Ruler, keys: 'D', words: 'distance dimension', run: () => toggleTool('measure', { measure: { a: null, b: null, active: null } }), active: s.tool === 'measure', testid: 'tool-measure' },
    { id: 'group', label: 'Group — drag a box round parts', icon: BoxSelect, keys: 'Q', words: 'assembly subassembly box select', run: () => toggleTool('group'), active: s.tool === 'group', testid: 'tool-group' },
    { id: 'fasten-joint', label: 'Fasten Joint — screw every aligned joint', icon: Bolt, keys: 'J', words: 'auto screws', run: () => s.fastenJoint(), testid: 'fasten-joint' },
    { id: 'mirror', label: 'Mirror left / right', icon: FlipHorizontal2, keys: 'M', words: 'flip symmetric', run: () => s.mirrorSelected('x'), disabled: !hasSel },
    { id: 'mirror-z', label: 'Mirror front / back', icon: FlipVertical2, keys: 'Shift+M', words: 'flip symmetric', run: () => s.mirrorSelected('z'), disabled: !hasSel },
    { id: 'align-min-y', label: 'Align bottoms (to the first part picked)', icon: AlignVerticalJustifyStart, words: 'align line up level', run: () => s.alignSelected(1, 'min'), disabled: s.selection.length < 2 },
    { id: 'drop', label: 'Drop selection to the floor', icon: ArrowDownToLine, words: 'ground floor level zero', run: () => s.dropSelectedToFloor(), disabled: !hasSel },
    { id: 'isolate', label: 'Isolate — show only the selection (again: show all)', icon: FocusIcon, keys: 'I', words: 'hide others solo', run: () => s.isolateSelected() },
    { id: 'xray', label: 'X-Ray the selection', icon: Ghost, keys: 'G', words: 'ghost transparent see through', run: () => s.toggleGhost(), disabled: !hasSel },
    { id: 'unhide', label: 'Unhide all', icon: Eye, keys: 'Alt+H', words: 'show hidden', run: () => s.unhideAll() },
    { id: 'sizing', label: '18″ sizing cube', icon: Box, keys: 'B', words: 'size 18 inch limit box', run: () => s.set({ showSizingCube: !s.showSizingCube }), active: s.showSizingCube, testid: 'sizing-toggle' },
    { id: 'cog', label: 'Centre of gravity', icon: Crosshair, keys: 'C', words: 'cog cg mass balance', run: () => s.set({ showCoG: !s.showCoG }), active: s.showCoG },
    { id: 'fit', label: 'Zoom to fit', icon: Maximize, keys: '.', words: 'view camera frame', run: () => viewportBus.fit() },
    { id: 'screenshot', label: 'Screenshot of the 3D view (PNG)', icon: Camera, words: 'image picture notebook export png', run: saveScreenshot },
    { id: 'check', label: 'Robot Check — collisions, joints, stability', icon: ShieldCheck, keys: 'K', words: 'collision interference', run: () => check.set({ open: !check.open, focus: null }), active: check.open },
    { id: 'test', label: 'Live Test — drive the robot', icon: Gamepad2, keys: 'L', words: 'simulate sim drive physics', run: () => s.set({ modal: 'test' }) },
    ...ASSEMBLIES.map((a) => ({ id: `assembly-${a.id}`, label: `Assembly: ${a.name}`, icon: Boxes, words: `${a.blurb} assembly module mechanism insert`, run: () => void startAssembly(a.id) })),
    ...EXAMPLE_KINDS.map((k) => ({ id: `example-${k.kind}`, label: `Example drivetrain: ${k.name}`, icon: Car, words: `${k.blurb} template starter`, run: () => void loadExample(k.kind) })),
    { id: 'projects', label: 'Projects — your saved robots', icon: FolderOpen, run: () => s.set({ modal: 'projects' }) },
    { id: 'bom', label: 'Bill of materials', icon: ClipboardList, words: 'bom parts list cost price', run: () => s.set({ modal: 'bom' }) },
    { id: 'share', label: 'Share link', icon: Share2, run: () => s.set({ modal: 'share' }) },
    { id: 'cloud', label: 'Cloud files', icon: Cloud, words: 'save online code', run: () => s.set({ modal: 'cloud' }) },
    { id: 'export', label: 'Export — STEP / STL / BOM', icon: Download, words: 'onshape step stl', run: () => s.set({ modal: 'export' }) },
    { id: 'versions', label: 'Version history — restore an earlier version', icon: History, words: 'version history restore undo backup revert older snapshot git', run: () => s.set({ modal: 'versions' }) },
    { id: 'offline', label: 'Offline mode — install the app, download parts', icon: WifiOff, words: 'offline install app pwa download parts step no internet', run: () => s.set({ modal: 'offline' }) },
    { id: 'request', label: 'Request a missing part', icon: PackagePlus, run: () => window.open(PART_REQUEST_FORM, '_blank', 'noopener') },
    { id: 'feedback', label: 'Send feedback / report a bug', icon: MessageSquare, run: () => window.open(FEEDBACK_FORM, '_blank', 'noopener') },
    { id: 'settings', label: 'Settings — theme, colour scheme, graphics, offline', icon: Settings, words: 'preferences options colour color scheme orange blue quality fps performance', run: () => s.set({ modal: 'settings' }), testid: 'open-settings' },
    { id: 'repo', label: 'GitHub parts repo — where part models come from', icon: Github, words: 'github repository team custom parts cdn', run: () => s.set({ modal: 'repo' }), testid: 'open-repo' },
    { id: 'theme', label: s.theme === 'dark' ? 'Light mode' : 'Dark mode', icon: s.theme === 'dark' ? Sun : Moon, words: 'theme dark light', run: () => s.set({ theme: s.theme === 'dark' ? 'light' : 'dark' }) },
    { id: 'help', label: 'Help & shortcuts', icon: CircleHelp, keys: '?', run: () => s.set({ modal: 'help' }) },
  ];
}

/** The searchable list of every tool (/ or Ctrl+K). */
function ToolSearch({ tools, onRun }: { tools: ToolEntry[]; onRun: (t: ToolEntry) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [k, setK] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener('ignite:tools', on);
    return () => window.removeEventListener('ignite:tools', on);
  }, []);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('mousedown', off);
    return () => window.removeEventListener('mousedown', off);
  }, [open]);
  const list = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return tools.filter((t) => words.every((w) => `${t.label} ${t.words ?? ''} ${t.keys ?? ''}`.toLowerCase().includes(w)));
  }, [q, tools]);
  const run = (t: ToolEntry | undefined) => {
    if (!t || t.disabled) return;
    setOpen(false);
    setQ('');
    onRun(t);
  };
  return (
    <div ref={box} className="relative">
      <Tip label="All tools — search every tool" keys="/">
        <Btn data-testid="tools-menu" active={open} onClick={() => setOpen((o) => !o)}>
          <Search size={16} />
          <span className="hidden min-[1440px]:inline">Tools</span>
        </Btn>
      </Tip>
      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 w-[340px] overflow-hidden rounded-lg border border-line bg-panel shadow-2xl" data-testid="tools-popover">
          <input
            autoFocus
            data-testid="tools-search"
            className="w-full border-b border-line bg-transparent px-3 py-2 text-[13px] outline-none"
            placeholder="Search tools… (tread, mirror, 18″, screenshot)"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setK(0);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') setOpen(false);
              if (e.key === 'ArrowDown') setK((x) => Math.min(list.length - 1, x + 1));
              if (e.key === 'ArrowUp') setK((x) => Math.max(0, x - 1));
              if (e.key === 'Enter') run(list[k]);
            }}
          />
          <ul className="max-h-[60vh] overflow-y-auto py-1">
            {list.map((t, i) => (
              <li key={t.id}>
                <button
                  type="button"
                  data-testid={`tools-item-${t.id}`}
                  disabled={t.disabled}
                  onMouseEnter={() => setK(i)}
                  onClick={() => run(t)}
                  className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] disabled:opacity-40 ${i === k ? 'bg-panel-2' : ''} ${t.active ? 'text-accent' : 'text-ink'}`}
                >
                  <t.icon size={15} className="shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{t.label}</span>
                  {t.keys && <kbd>{t.keys}</kbd>}
                </button>
              </li>
            ))}
            {!list.length && <li className="px-3 py-2 text-[12px] text-muted">No tool matches “{q}”.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Always on the toolbar; everything else is in the search, with your most used ones pinned next to it. */
const CORE = new Set(['select', 'fasten', 'chain', 'ziptie', 'plate', 'measure', 'group', 'sizing', 'check', 'test', 'help', 'cloud', 'share', 'export', 'projects', 'settings', 'repo', 'bom', 'feedback']);

export function Toolbar() {
  const s = useCadStore();
  const canUndo = useStore(useCadStore.temporal, (t) => t.pastStates.length > 0);
  const canRedo = useStore(useCadStore.temporal, (t) => t.futureStates.length > 0);
  const check = useCheckStore();
  const nCol = check.collisions.length;
  const cloud = useCloudStore();
  const project = useProjectStore((p) => p.list.find((m) => m.id === p.activeId));
  const tools = useToolList();
  const others = usePresence((p) => p.others);
  const byId = new Map(tools.map((t) => [t.id, t]));
  const [uses, setUses] = useState(loadUses);
  const run = (t: ToolEntry) => {
    countUse(t.id);
    setUses(loadUses());
    t.run();
  };
  // your most used tools beyond the core set (and the Tread / Shaft tools until you've used others)
  const pinned = useMemo(() => {
    const ranked = Object.entries(uses)
      .filter(([id, n]) => !CORE.has(id) && byId.has(id) && n >= 2)
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => id);
    for (const d of ['tread', 'shaft', 'mate']) if (!ranked.includes(d)) ranked.push(d);
    return ranked.slice(0, 3);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uses]);
  const ToolBtn = ({ id, label, wide }: { id: string; label?: string; wide?: string }) => {
    const t = byId.get(id)!;
    return (
      <Tip label={t.label} keys={t.keys}>
        <Btn data-testid={t.testid} active={t.active} disabled={t.disabled} onClick={() => run(t)} aria-label={t.label}>
          <t.icon size={16} />
          {label && <span className={`hidden ${wide ?? 'min-[1600px]:inline'}`}>{label}</span>}
        </Btn>
      </Tip>
    );
  };
  return (
    <header className="flex h-12 shrink-0 items-center gap-0.5 border-b border-line bg-panel px-2 min-[1600px]:gap-1">
      <div className="mr-2 flex items-center gap-2 pl-1">
        <LogoMark size={26} />
        <span className="hidden min-[1280px]:contents">
          <Wordmark />
        </span>
        <span data-testid="version" className="rounded bg-panel-2 px-1.5 py-0.5 font-mono text-[10px] text-muted">
          v{APP_VERSION}
        </span>
      </div>
      <Tip label="Projects — your saved robots">
        <Btn data-testid="open-projects" onClick={() => s.set({ modal: 'projects' })} className="max-w-[170px]">
          <FolderOpen size={16} className="shrink-0" />
          <span className="hidden truncate min-[2100px]:inline" data-testid="project-current">
            {project?.name ?? 'Projects'}
          </span>
        </Btn>
      </Tip>
      <Divider />
      <Tip label="Select & move" keys="Esc">
        <Btn active={s.tool === 'select' && !s.placingSku} onClick={() => s.set({ tool: 'select', placingSku: null })} aria-label="Select tool">
          <MousePointer2 size={16} />
        </Btn>
      </Tip>
      <ToolBtn id="fasten" label="Fasten" wide="min-[1700px]:inline" />
      <ToolBtn id="chain" label="Chain" wide="min-[2000px]:inline" />
      <ToolBtn id="ziptie" label="Ziptie" wide="min-[2300px]:inline" />
      <ToolBtn id="plate" label="Plate" wide="min-[2300px]:inline" />
      <ToolBtn id="measure" />
      <ToolBtn id="group" />
      <span className="hidden min-[1500px]:contents" data-testid="pinned-tools">
        {pinned.map((id) => (
          <ToolBtn key={id} id={id} />
        ))}
      </span>
      <ToolSearch tools={tools} onRun={run} />
      <Divider />
      <Tip label={s.snapEnabled ? 'Hole snapping ON — click to turn off (free placement + gizmo)' : 'Hole snapping OFF — click to turn on'} keys="S">
        <Btn data-testid="snap-toggle" active={s.snapEnabled} onClick={() => s.set({ snapEnabled: !s.snapEnabled })}>
          <Magnet size={16} />
          <span className="hidden min-[1360px]:inline">Snap {s.snapEnabled ? 'ON' : 'OFF'}</span>
        </Btn>
      </Tip>
      <Tip label="Gizmo: move" keys="W">
        <Btn active={s.gizmoMode === 'translate'} onClick={() => s.set({ gizmoMode: 'translate' })} aria-label="Translate gizmo">
          <Move3d size={16} />
        </Btn>
      </Tip>
      <Tip label="Gizmo: rotate" keys="E">
        <Btn active={s.gizmoMode === 'rotate'} onClick={() => s.set({ gizmoMode: 'rotate' })} aria-label="Rotate gizmo">
          <Rotate3d size={16} />
        </Btn>
      </Tip>
      <Tip label="Move increment">
        <select aria-label="Grid increment" className="field py-1 text-[12px]" value={s.gridStep} onChange={(e) => s.set({ gridStep: Number(e.target.value) })}>
          <option value={1}>1 mm</option>
          <option value={8}>8 mm</option>
          <option value={16}>16 mm</option>
          <option value={0}>Free</option>
        </select>
      </Tip>
      <Tip label="Rotate increment">
        <select aria-label="Angle increment" className="field py-1 text-[12px]" value={s.angleStep} onChange={(e) => s.set({ angleStep: Number(e.target.value) })}>
          <option value={15}>15°</option>
          <option value={45}>45°</option>
          <option value={90}>90°</option>
          <option value={0}>Free</option>
        </select>
      </Tip>
      <Divider />
      <ToolBtn id="sizing" label="18″" wide="min-[1700px]:inline" />
      <Tip label="Robot Check — collisions, joints & screws, tip-over stability" keys="K">
        <Btn data-testid="open-check" active={check.open} onClick={() => run(byId.get('check')!)} className="relative">
          <ShieldCheck size={16} />
          <span className="hidden min-[1500px]:inline">Check</span>
          {nCol > 0 && (
            <span data-testid="collision-badge" className="absolute -right-1 -top-1 min-w-[16px] rounded-full bg-red-600 px-1 text-center text-[10px] font-bold leading-4 text-white num">
              {nCol}
            </span>
          )}
        </Btn>
      </Tip>
      <Tip label="Live Test (beta) — drive the robot, run intakes / arms, push game elements" keys="L">
        <Btn data-testid="open-test" onClick={() => run(byId.get('test')!)} className="relative">
          <Gamepad2 size={16} />
          <span className="hidden min-[2000px]:inline">Test</span>
          <span className="absolute -right-1.5 -top-1.5 rounded bg-accent px-1 text-[8.5px] font-bold leading-[13px] text-white">β</span>
        </Btn>
      </Tip>
      <Divider />
      <Tip label="Undo" keys="Ctrl+Z">
        <Btn disabled={!canUndo} onClick={undo} aria-label="Undo">
          <Undo2 size={16} />
        </Btn>
      </Tip>
      <Tip label="Redo" keys="Ctrl+Y">
        <Btn disabled={!canRedo} onClick={redo} aria-label="Redo">
          <Redo2 size={16} />
        </Btn>
      </Tip>
      <div className="flex-1" />
      {/* (also in the tools search: on narrow screens the toolbar keeps room for the tools) */}
      <span className="hidden min-[2200px]:contents">
        <Tip label="Missing a part? Request it">
          <a data-testid="part-request-link" href={PART_REQUEST_FORM} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[12.5px] font-medium text-ink hover:bg-panel-2">
            <PackagePlus size={16} />
            <span className="hidden min-[2600px]:inline">Request a part</span>
          </a>
        </Tip>
        <Tip label="Send feedback / report a bug">
          <a data-testid="feedback-link" href={FEEDBACK_FORM} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[12.5px] font-medium text-ink hover:bg-panel-2">
            <MessageSquare size={16} />
            <span className="hidden min-[2600px]:inline">Feedback</span>
          </a>
        </Tip>
      </span>
      <Tip label="Help & shortcuts" keys="?">
        <Btn data-testid="open-help" onClick={() => s.set({ modal: 'help' })}>
          <CircleHelp size={16} />
          <span className="hidden min-[1850px]:inline">Help</span>
        </Btn>
      </Tip>
      <Tip label="Settings — theme, colour scheme, graphics, offline">
        <Btn data-testid="open-settings" onClick={() => s.set({ modal: 'settings' })} aria-label="Settings">
          <Settings size={16} />
          <span className="hidden min-[2400px]:inline">Settings</span>
        </Btn>
      </Tip>
      {/* (both are in Settings too; shown here on wide screens) */}
      <span className="hidden min-[1800px]:contents">
        <Tip label="GitHub parts repo — where part models come from">
          <Btn data-testid="open-repo" onClick={() => s.set({ modal: 'repo' })} aria-label="GitHub parts repo">
            <Github size={16} />
          </Btn>
        </Tip>
        <Tip label={s.theme === 'dark' ? 'Light mode' : 'Dark mode'}>
          <Btn data-testid="theme-toggle" onClick={() => s.set({ theme: s.theme === 'dark' ? 'light' : 'dark' })} aria-label="Toggle theme">
            {s.theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </Btn>
        </Tip>
      </span>
      <Divider />
      {others.length > 0 && (
        <span className="mr-1 flex -space-x-1.5" data-testid="toolbar-teammates">
          {others.slice(0, 4).map((o) => (
            <Tip key={o.sid} label={`${o.name} is in this file${o.sel.length ? ` · holding ${o.sel.length} part${o.sel.length > 1 ? 's' : ''}` : ''}`}>
              <span className="grid h-6 w-6 place-items-center rounded-full border-2 border-panel text-[10px] font-bold text-white" style={{ background: o.color }}>
                {o.name.slice(0, 1).toUpperCase()}
              </span>
            </Tip>
          ))}
        </span>
      )}
      <Tip label={cloud.code ? `Cloud file ${cloud.code} — saves online` : 'Cloud files — save online with a 6-digit code'}>
        <Btn data-testid="open-cloud" active={!!cloud.code} onClick={() => s.set({ modal: 'cloud' })}>
          <Cloud size={16} className={cloud.status === 'error' ? 'text-red-500' : cloud.status === 'saving' || cloud.status === 'connecting' ? 'animate-pulse' : ''} />
          <span className="hidden min-[1900px]:inline num">{cloud.code ?? 'Cloud'}</span>
        </Btn>
      </Tip>
      <Tip label="Share link">
        <Btn data-testid="open-share" onClick={() => s.set({ modal: 'share' })}>
          <Share2 size={16} />
          <span className="hidden min-[1900px]:inline">Share</span>
        </Btn>
      </Tip>
      <span className="hidden min-[1400px]:contents">
        <Tip label="Bill of materials">
          <Btn data-testid="open-bom" onClick={() => s.set({ modal: 'bom' })}>
            <ClipboardList size={16} />
            <span className="hidden min-[1900px]:inline">BOM</span>
          </Btn>
        </Tip>
      </span>
      <Btn data-testid="open-export" tone="accent" className="ml-1 px-3" onClick={() => s.set({ modal: 'export' })}>
        <Download size={16} /> <span className="hidden min-[1100px]:inline">Export</span>
      </Btn>
    </header>
  );
}
