import { useMemo } from 'react';
import { useCadStore } from '../store/useCadStore';
import { massProps } from '../lib/metrics';
import { CHAIN_KINDS, TREAD_KINDS } from '../lib/chain';
import { APP_VERSION, TEAM_CREDIT } from '../version';
import { useCheckStore } from '../services/robotCheck';
import { useCloudStore } from '../services/cloud';
import { CloudStatusText } from './CloudModal';
import { useOffline } from '../services/offline';

export function StatusBar() {
  const online = useOffline((o) => o.online);
  const st = useCadStore();
  const m = useMemo(() => massProps(st.instances, st.catalog), [st.instances, st.catalog]);
  const placing = st.placingSku ? st.catalog[st.placingSku] : null;
  const nCol = useCheckStore((c) => c.collisions.length);
  const cloudCode = useCloudStore((c) => c.code);
  const openCheck = () => useCheckStore.getState().set({ open: true });
  let hint: React.ReactNode;
  if (placing)
    hint = (
      <>
        Placing <b className="text-accent">{placing.name}</b> — click to place · <kbd>R</kbd> rotate 90° · <kbd>Shift+R</kbd> 45° · <kbd>Tab</kbd> next hole · <kbd>S</kbd> snap {st.snapEnabled ? 'on' : 'off'} ·{' '}
        <kbd>Esc</kbd> done
      </>
    );
  else if (st.tool === 'tread')
    hint = (
      <>
        <b className="text-accent">Tread</b> — {st.chainFirst ? 'now click the second one' : 'click a track sprocket (24 mm pitch) or a timing-belt pulley'} (in line, same pitch; any direction — flat runs work too).{' '}
        <select
          data-testid="tread-kind"
          aria-label="Tread type"
          className="field py-0 text-[11.5px]"
          value={st.treadSku ?? ''}
          onChange={(e) => st.set({ treadSku: e.target.value || null })}
        >
          <option value="">Auto (first that fits)</option>
          {TREAD_KINDS.map((k) => (
            <option key={k.sku} value={k.sku}>
              {k.name.replace(/ - \d+ Pack/, '')}
            </option>
          ))}
        </select>{' '}
        <kbd>Esc</kbd> exit
      </>
    );
  else if (st.tool === 'chain')
    hint = (
      <>
        <b className="text-accent">Chain</b> — {st.chainFirst ? 'now click the second sprocket' : 'click the first sprocket'} (in line, same pitch).{' '}
        <button type="button" data-testid="chain-kind" className="underline decoration-dotted hover:text-accent" onClick={() => st.set({ chainSku: st.chainSku === CHAIN_KINDS[0].sku ? CHAIN_KINDS[1].sku : CHAIN_KINDS[0].sku })}>
          {st.chainSku === CHAIN_KINDS[0].sku ? 'Plastic' : 'Steel'} chain
        </button>{' '}
        <kbd>Esc</kbd> exit
      </>
    );
  else if (st.tool === 'tubing')
    hint = (
      <>
        <b className="text-accent">Surgical tubing</b> — click a shaft where the roller should go; then pick tubes, size and length. <kbd>Esc</kbd> exit
      </>
    );
  else if (st.tool === 'measure') {
    const { a, b, active } = st.measure;
    const d = a && b ? Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) : null;
    hint = (
      <>
        <b className="text-accent">Measure</b> —{' '}
        {d !== null ? (
          <span data-testid="measure-readout">
            <b className="num text-ink">{d.toFixed(1)} mm</b> <span className="num">({(d / 25.4).toFixed(2)}″)</span> · Δ{' '}
            <span className="num">
              {(b![0] - a![0]).toFixed(1)}, {(b![1] - a![1]).toFixed(1)}, {(b![2] - a![2]).toFixed(1)}
            </span>{' '}
            · {active ? <>moving point {active.toUpperCase()}: drag the arrows or <kbd>←</kbd><kbd>→</kbd><kbd>↑</kbd><kbd>↓</kbd> <kbd>PgUp</kbd>/<kbd>PgDn</kbd></> : 'click a point to move it · click elsewhere to start over'}
          </span>
        ) : a ? (
          'click the second point'
        ) : (
          'click the first point (snaps to hole centres)'
        )}{' '}
        <kbd>Esc</kbd> exit
      </>
    );
  } else if (st.tool === 'group')
    hint = (
      <>
        <b className="text-accent">Group</b> — drag a box round parts (Shift adds), click to add / remove one, then <kbd>Ctrl+G</kbd> or <b>Group</b> on the right to name it. {st.selection.length ? `${st.selection.length} selected · ` : ''}
        <kbd>Esc</kbd> exit
      </>
    );
  else if (st.tool === 'fasten')
    hint = (
      <>
        <b className="text-accent">Smart Fasten</b> — click an M4 hole where two parts overlap. Screw length is picked from the stack thickness. <kbd>Esc</kbd> exit
      </>
    );
  else if (st.selection.length)
    hint = (
      <>
        Drag an arrow to move, a ring to rotate ({st.angleStep ? `${st.angleStep}° steps` : 'free'}) · <kbd>W</kbd>/<kbd>E</kbd> move/rotate · <kbd>[</kbd> <kbd>]</kbd> slide on axis · <kbd>H</kbd> hide · <kbd>G</kbd> x-ray · <kbd>Del</kbd> delete · <kbd>Ctrl+D</kbd> duplicate
      </>
    );
  else
    hint = (
      <>
        Pick a part on the left · drag to orbit · right-drag to pan · scroll to zoom · <kbd>?</kbd> help
      </>
    );
  return (
    <footer className="flex h-8 shrink-0 items-center gap-4 border-t border-line bg-panel px-3 text-[11.5px] text-muted">
      <div className="min-w-0 flex-1 truncate" data-testid="hint">
        {hint}
      </div>
      {st.lastSnapInfo && <div className="hidden max-w-[34%] truncate text-ink/80 xl:block" data-testid="snap-info">{st.lastSnapInfo}</div>}
      {nCol > 0 && (
        <button type="button" data-testid="status-collisions" onClick={openCheck} className="whitespace-nowrap font-medium text-red-600 hover:underline dark:text-red-400">
          ⚠ {nCol} collision{nCol > 1 ? 's' : ''}
        </button>
      )}
      <div className="num whitespace-nowrap" data-testid="mass-readout">
        {m.count} parts · {(m.grams / 1000).toFixed(2)} kg ({m.lbs.toFixed(2)} lb) · ${m.priceUsd.toFixed(0)}
      </div>
      {cloudCode && (
        <button type="button" data-testid="cloud-indicator" className="whitespace-nowrap hover:underline" onClick={() => st.set({ modal: 'cloud' })} title="Cloud file — click for the code">
          ☁ <span className="font-mono num">{cloudCode}</span> · <CloudStatusText />
        </button>
      )}
      {st.instances.length > 0 && !cloudCode && (
        <div className="whitespace-nowrap" data-testid="save-state" title="Your build is saved in this browser automatically">
          {st.savedAt ? <span className="text-green-600 dark:text-green-400">● Saved</span> : <span>○ Saving…</span>}
        </div>
      )}
      {!online && (
        <button type="button" data-testid="offline-indicator" className="whitespace-nowrap text-amber-600 hover:underline dark:text-amber-400" onClick={() => st.set({ modal: 'offline' })} title="No internet: using the parts on this computer">
          ⚡ Offline
        </button>
      )}
      <div className="whitespace-nowrap border-l border-line pl-3" data-testid="credit">
        <span className="font-medium text-accent">{TEAM_CREDIT}</span> · v{APP_VERSION}
      </div>
    </footer>
  );
}
