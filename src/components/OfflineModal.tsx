// Offline mode: install Ignite3D as an app, and download the goBILDA parts (and optionally their STEP data) so it
// works with no internet.
import { useEffect, useState } from 'react';
import { CheckCircle2, Download, MonitorDown, WifiOff } from 'lucide-react';
import { Btn, Modal } from './ui';
import { useCadStore } from '../store/useCadStore';
import { cancelDownload, downloadOffline, installApp, refreshOfflineStatus, useOffline, type Scope } from '../services/offline';

const mb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${Math.round(b / 1e6)} MB`);

function Choice({ name, value, set, opts, testid }: { name: string; value: Scope; set: (s: Scope) => void; opts: { v: Scope; label: string; note: string }[]; testid: string }) {
  return (
    <fieldset className="rounded-lg border border-line p-3" data-testid={testid}>
      <legend className="px-1 text-[12.5px] font-semibold">{name}</legend>
      <div className="space-y-1.5">
        {opts.map((o) => (
          <label key={o.v} className="flex cursor-pointer items-start gap-2 text-[12.5px]">
            <input type="radio" className="mt-0.5" name={testid} checked={value === o.v} onChange={() => set(o.v)} data-testid={`${testid}-${o.v}`} />
            <span>
              {o.label}
              <span className="block text-[11.5px] text-muted">{o.note}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function OfflineModal() {
  const st = useCadStore.getState;
  const o = useOffline();
  const [models, setModels] = useState<Scope>('all');
  const [step, setStep] = useState<Scope>('none');
  useEffect(() => {
    void refreshOfflineStatus();
  }, []);
  const h = o.have;
  const pct = o.total ? Math.round((o.done / o.total) * 100) : 0;
  return (
    <Modal title="Offline mode" onClose={() => st().set({ modal: null })} testid="offline-modal">
      <div className="space-y-4 p-5 text-[13px]">
        <section className="flex items-start gap-3 rounded-lg bg-panel-2 p-3">
          <MonitorDown size={22} className="mt-0.5 shrink-0 text-accent" />
          <div className="min-w-0 flex-1">
            <div className="font-semibold">Install Ignite3D as an app</div>
            <div className="text-[12px] text-muted">
              Its own window and desktop icon, and it opens with no internet (Chrome / Edge on Windows, Mac, Chromebook, Linux).
            </div>
            {o.installed ? (
              <div className="mt-1.5 flex items-center gap-1 text-[12px] text-green-600 dark:text-green-400">
                <CheckCircle2 size={14} /> Running as an installed app
              </div>
            ) : o.canInstall ? (
              <Btn tone="accent" className="mt-2" data-testid="offline-install" onClick={() => void installApp()}>
                <MonitorDown size={14} /> Install app
              </Btn>
            ) : (
              <div className="mt-1.5 text-[12px] text-muted">Use the install icon at the right end of the address bar (or the browser menu → “Install Ignite3D”).</div>
            )}
          </div>
        </section>

        <div className="grid gap-3 sm:grid-cols-2">
          <Choice
            name="Part models (to build)"
            value={models}
            set={setModels}
            testid="offline-models"
            opts={[
              { v: 'all', label: 'All goBILDA parts', note: `${h?.modelsTotal ?? 1185} parts · about 215 MB` },
              { v: 'mine', label: 'Only the parts in my robots', note: 'every saved project + what’s on screen, and all screws & nuts' },
              { v: 'none', label: 'None', note: 'keep only parts already used' },
            ]}
          />
          <Choice
            name="STEP export data (exact CAD)"
            value={step}
            set={setStep}
            testid="offline-step"
            opts={[
              { v: 'none', label: 'None', note: 'STEP export then needs internet' },
              { v: 'mine', label: 'Only the parts in my robots', note: 'export your robots to Onshape offline' },
              { v: 'all', label: 'All parts', note: `${h?.stepTotal ?? 1172} parts · about 1.4 GB` },
            ]}
          />
        </div>

        <div className="rounded-lg border border-line p-3" data-testid="offline-status">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px]">
            <span>
              Part models on this computer: <b className="num">{h ? `${h.models} / ${h.modelsTotal}` : '…'}</b>
            </span>
            <span>
              STEP data: <b className="num">{h ? `${h.step} / ${h.stepTotal}` : '…'}</b>
            </span>
            {o.usage && (
              <span className="text-muted">
                Ignite3D uses {mb(o.usage.used)}
                {o.persisted ? ' · kept permanently' : o.persisted === false ? ' · the browser may clear it if space runs low' : ''}
              </span>
            )}
            {!o.online && (
              <span className="flex items-center gap-1 text-amber-600 dark:text-amber-400">
                <WifiOff size={13} /> offline now
              </span>
            )}
          </div>
          {o.running && (
            <div className="mt-2">
              <div className="flex justify-between text-[12px]">
                <span>{o.phase === 'step' ? 'STEP data' : 'Part models'} · {o.done} / {o.total}</span>
                <span className="num">{mb(o.bytes)}</span>
              </div>
              <div className="mt-1 h-2 overflow-hidden rounded-full bg-panel-2">
                <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${pct}%` }} data-testid="offline-progress" />
              </div>
            </div>
          )}
          {o.message && <div className="mt-2 text-[12px]" data-testid="offline-message">{o.message}</div>}
          <div className="mt-3 flex gap-2">
            {o.running ? (
              <Btn data-testid="offline-cancel" onClick={cancelDownload}>
                Stop
              </Btn>
            ) : (
              <Btn tone="accent" data-testid="offline-download" disabled={(models === 'none' && step === 'none') || !o.online} onClick={() => void downloadOffline({ models, step })}>
                <Download size={14} /> Download
              </Btn>
            )}
            <span className="self-center text-[11.5px] text-muted">Already downloaded parts are skipped. Run it again after an update to get new parts.</span>
          </div>
        </div>
        <p className="text-[11.5px] text-muted">
          Offline you can build, fasten, run Robot Check and Live Test, and export STL / GLB / BOM. Cloud files sync again when you’re back online; your custom
          parts are always kept on this computer.
        </p>
      </div>
    </Modal>
  );
}
