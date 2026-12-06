import {
  Bolt,
  Box,
  Cloud,
  CircleHelp,
  ClipboardList,
  Crosshair,
  Download,
  FolderOpen,
  FlipHorizontal2,
  Github,
  Gamepad2,
  Magnet,
  Maximize,
  MessageSquare,
  PackagePlus,
  Moon,
  MousePointer2,
  Move3d,
  Redo2,
  Rotate3d,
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
} from 'lucide-react';
import { useStore } from 'zustand';
import { redo, undo, useCadStore } from '../store/useCadStore';
import { LogoMark, Wordmark } from './Logo';
import { Btn, Divider, Tip } from './ui';
import { APP_VERSION } from '../version';
import { viewportBus } from '../viewport/Viewport';
import { useCheckStore } from '../services/robotCheck';
import { FEEDBACK_FORM, PART_REQUEST_FORM } from '../config/links';
import { useCloudStore } from '../services/cloud';
import { useProjectStore } from '../services/projects';

export function Toolbar() {
  const s = useCadStore();
  const canUndo = useStore(useCadStore.temporal, (t) => t.pastStates.length > 0);
  const canRedo = useStore(useCadStore.temporal, (t) => t.futureStates.length > 0);
  const hasSel = s.selection.length > 0;
  const check = useCheckStore();
  const nCol = check.collisions.length;
  const cloud = useCloudStore();
  const project = useProjectStore((p) => p.list.find((m) => m.id === p.activeId));
  return (
    <header className="flex h-12 shrink-0 items-center gap-0.5 min-[1600px]:gap-1 border-b border-line bg-panel px-2">
      <div className="mr-2 flex items-center gap-2 pl-1">
        <LogoMark size={26} />
        <Wordmark />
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
      <Tip label="Smart Fasten tool — click an M4 hole in a joint" keys="F">
        <Btn data-testid="tool-fasten" active={s.tool === 'fasten'} onClick={() => s.set({ tool: s.tool === 'fasten' ? 'select' : 'fasten', placingSku: null })}>
          <Wrench size={16} />
          <span className="hidden min-[1600px]:inline">Fasten</span>
        </Btn>
      </Tip>
      <Tip label="Chain tool — click two sprockets to run a chain between them" keys="N">
        <Btn data-testid="tool-chain" active={s.tool === 'chain'} onClick={() => s.set({ tool: s.tool === 'chain' ? 'select' : 'chain', chainFirst: null, placingSku: null })}>
          <Link2 size={16} />
          <span className="hidden min-[2000px]:inline">Chain</span>
        </Btn>
      </Tip>
      <Tip label="Surgical tubing — click a shaft, pick tube count / size / length" keys="T">
        <Btn data-testid="tool-tubing" active={s.tool === 'tubing'} onClick={() => s.set({ tool: s.tool === 'tubing' ? 'select' : 'tubing', tubingTarget: null, placingSku: null })} aria-label="Surgical tubing tool">
          <Fan size={16} />
        </Btn>
      </Tip>
      <Tip label="Shaft — click a shaft, then the parts to put on it: they ride with the shaft and slide along it (drag or [ ]); click a part again to take it off" keys="Y">
        <Btn data-testid="tool-shaft" active={s.tool === 'shaft'} onClick={() => s.set({ tool: s.tool === 'shaft' ? 'select' : 'shaft', shaftPick: null, placingSku: null })} aria-label="Shaft tool">
          <GitCommitHorizontal size={16} />
        </Btn>
      </Tip>
      <Tip label="Mate faces — click a face of the part to move, then the face it should sit flat on (any angle); R then turns it about that face" keys="U">
        <Btn data-testid="tool-mate" active={s.tool === 'mate'} onClick={() => s.set({ tool: s.tool === 'mate' ? 'select' : 'mate', mateFrom: null, placingSku: null })} aria-label="Mate faces tool">
          <Layers2 size={16} />
        </Btn>
      </Tip>
      <Tip label="Pattern — repeat the selected parts N times along an axis or their shaft" keys="P">
        <Btn data-testid="tool-pattern" disabled={!s.selection.length} onClick={() => s.set({ modal: 'pattern' })} aria-label="Pattern tool">
          <Columns3 size={16} />
        </Btn>
      </Tip>
      <Tip label="Measure — click two points (holes snap); drag the arrows or use arrow keys to move a point" keys="D">
        <Btn data-testid="tool-measure" active={s.tool === 'measure'} onClick={() => s.set({ tool: s.tool === 'measure' ? 'select' : 'measure', measure: { a: null, b: null, active: null }, placingSku: null })} aria-label="Measure tool">
          <Ruler size={16} />
        </Btn>
      </Tip>
      <Tip label="Group — drag a box round parts (or Shift-drag anytime), then name the group" keys="Q">
        <Btn data-testid="tool-group" active={s.tool === 'group'} onClick={() => s.set({ tool: s.tool === 'group' ? 'select' : 'group', placingSku: null })} aria-label="Group tool">
          <BoxSelect size={16} />
        </Btn>
      </Tip>
      <Tip label="Fasten Joint — auto-screw every aligned joint of the selection (or whole robot)" keys="J">
        <Btn data-testid="fasten-joint" onClick={() => s.fastenJoint()}>
          <Bolt size={16} />
          <span className="hidden min-[1700px]:inline">Fasten Joint</span>
        </Btn>
      </Tip>
      <Divider />
      <Tip label={s.snapEnabled ? 'Hole snapping ON — click to turn off (free placement + gizmo)' : 'Hole snapping OFF — click to turn on'} keys="S">
        <Btn data-testid="snap-toggle" active={s.snapEnabled} onClick={() => s.set({ snapEnabled: !s.snapEnabled })}>
          <Magnet size={16} />
          <span>Snap {s.snapEnabled ? 'ON' : 'OFF'}</span>
          <kbd>S</kbd>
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
      {/* narrower screens: Mirror is in the part panel, zoom-to-fit is the . key */}
      <span className="hidden min-[1900px]:contents">
        <Tip label="Mirror selection across the left/right plane (Shift+M: front/back)" keys="M">
          <Btn disabled={!hasSel} onClick={() => s.mirrorSelected('x')} aria-label="Mirror">
            <FlipHorizontal2 size={16} />
          </Btn>
        </Tip>
      </span>
      {/* (B / C toggle these; on narrower screens the toolbar keeps its room for the tools) */}
      <span className="hidden min-[2140px]:contents">
      <Tip label='18" sizing cube' keys="B">
        <Btn data-testid="sizing-toggle" active={s.showSizingCube} onClick={() => s.set({ showSizingCube: !s.showSizingCube })}>
          <Box size={16} />
          <span className="hidden min-[2500px]:inline">18″</span>
        </Btn>
      </Tip>
      <Tip label="Center of gravity" keys="C">
        <Btn active={s.showCoG} onClick={() => s.set({ showCoG: !s.showCoG })}>
          <Crosshair size={16} />
          <span className="hidden min-[2500px]:inline">CoG</span>
        </Btn>
      </Tip>
      </span>
      <Tip label="Robot Check — collisions, joints & screws, tip-over stability" keys="K">
        <Btn data-testid="open-check" active={check.open} onClick={() => check.set({ open: !check.open, focus: null })} className="relative">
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
        <Btn data-testid="open-test" onClick={() => useCadStore.getState().set({ modal: 'test' })} className="relative">
          <Gamepad2 size={16} />
          <span className="hidden min-[2000px]:inline">Test</span>
          <span className="absolute -right-1.5 -top-1.5 rounded bg-accent px-1 text-[8.5px] font-bold leading-[13px] text-white">β</span>
        </Btn>
      </Tip>
      <span className="hidden min-[1900px]:contents">
        <Tip label="Zoom to fit" keys=".">
          <Btn onClick={() => viewportBus.fit()} aria-label="Zoom to fit">
            <Maximize size={16} />
          </Btn>
        </Tip>
      </span>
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
      {/* (also in Help and the parts list: on narrow screens the toolbar keeps room for the tools) */}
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
      <Tip label="GitHub parts repo & settings">
        <Btn onClick={() => s.set({ modal: 'settings' })} aria-label="Settings">
          <Github size={16} />
        </Btn>
      </Tip>
      <Tip label={s.theme === 'dark' ? 'Light mode' : 'Dark mode'}>
        <Btn data-testid="theme-toggle" onClick={() => s.set({ theme: s.theme === 'dark' ? 'light' : 'dark' })} aria-label="Toggle theme">
          {s.theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
        </Btn>
      </Tip>
      <Divider />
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
      <Tip label="Bill of materials">
        <Btn data-testid="open-bom" onClick={() => s.set({ modal: 'bom' })}>
          <ClipboardList size={16} />
          <span className="hidden min-[1900px]:inline">BOM</span>
        </Btn>
      </Tip>
      <Btn data-testid="open-export" tone="accent" className="ml-1 px-3" onClick={() => s.set({ modal: 'export' })}>
        <Download size={16} /> Export
      </Btn>
    </header>
  );
}
