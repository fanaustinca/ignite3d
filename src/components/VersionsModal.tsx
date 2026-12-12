// Version history: every saved version of the robot on screen (its cloud file's or its project's), restorable.
import { useEffect, useState } from 'react';
import { Copy, History, RotateCcw, Save, Trash2, WifiOff } from 'lucide-react';
import { Btn, Modal } from './ui';
import { useCadStore } from '../store/useCadStore';
import { useCloudStore } from '../services/cloud';
import { deleteVersionHere, openVersionAsCopy, refreshVersions, restoreVersion, saveVersionNow, useVersions } from '../services/versions';
import type { VersionKind } from '../services/history';

const when = (t: number) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const TAG: Record<VersionKind, { text: string; cls: string }> = {
  auto: { text: 'auto', cls: 'bg-panel-2 text-muted' },
  manual: { text: 'saved', cls: 'bg-accent-soft text-accent' },
  'before-restore': { text: 'before restore', cls: 'bg-panel-2 text-muted' },
  'offline-edits': { text: 'yours', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' },
  teammates: { text: 'teammates', cls: 'bg-sky-500/15 text-sky-700 dark:text-sky-300' },
  merged: { text: 'merged', cls: 'bg-green-500/15 text-green-700 dark:text-green-300' },
  opened: { text: 'opened', cls: 'bg-panel-2 text-muted' },
};

export function VersionsModal() {
  const v = useVersions();
  const c = useCloudStore();
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void refreshVersions();
  }, [c.code]);
  const close = () => useCadStore.getState().set({ modal: null });
  return (
    <Modal title="Version history" onClose={close} testid="versions-modal">
      <div className="space-y-3 text-[13px]">
        <p className="text-[12px] text-muted">
          {c.code ? (
            <>
              Versions of cloud file <span className="font-mono">{c.code}</span> kept on this computer. Edits made offline are merged with teammates’ changes when you’re back
              online — if you both changed the same part, both versions are kept here.
            </>
          ) : (
            'Versions of this project kept on this computer: taken automatically while you edit, and whenever you save one.'
          )}
        </p>
        {c.code && (c.status === 'offline' || c.unsynced) && (
          <div className="flex items-center gap-2 rounded-md bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-300" data-testid="versions-offline">
            <WifiOff size={14} /> {c.status === 'offline' ? 'Offline — your edits are saved on this computer and sync when the connection is back.' : 'Some edits haven’t reached the cloud yet.'}
          </div>
        )}
        <div className="flex gap-2">
          <input className="field flex-1" placeholder="Name this version, e.g. Before intake rebuild" value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} data-testid="versions-label" />
          <Btn
            tone="accent"
            data-testid="versions-save"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await saveVersionNow(label);
              setLabel('');
              setBusy(false);
              useCadStore.getState().toast('Version saved', 'ok');
            }}
          >
            <Save size={14} /> Save version
          </Btn>
        </div>
        <div className="max-h-[52vh] overflow-y-auto rounded-lg border border-line" data-testid="versions-list">
          {!v.list.length && <div className="p-4 text-center text-[12px] text-muted">{v.loading ? 'Loading…' : 'No versions yet — they appear as you edit.'}</div>}
          {v.list.map((x) => (
            <div key={x.id} className="flex items-center gap-2 border-b border-line px-3 py-2 last:border-b-0" data-testid="version-row" data-kind={x.kind}>
              <History size={14} className="shrink-0 text-muted" />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{x.label}</div>
                <div className="text-[11.5px] text-muted">
                  {when(x.at)} · {x.parts} parts <span className={`ml-1 rounded px-1.5 py-px text-[10.5px] font-semibold ${TAG[x.kind].cls}`}>{TAG[x.kind].text}</span>
                </div>
              </div>
              <Btn data-testid="version-restore" title="Put this version on screen (Ctrl+Z undoes it)" onClick={() => void restoreVersion(x.id).then(close)}>
                <RotateCcw size={13} /> Restore
              </Btn>
              <Btn tone="ghost" title="Open as a new project" data-testid="version-copy" onClick={() => void openVersionAsCopy(x.id, `${x.label} (${when(x.at)})`).then(close)}>
                <Copy size={13} />
              </Btn>
              <Btn tone="ghost" title="Delete this version" onClick={() => void deleteVersionHere(x.id)}>
                <Trash2 size={13} />
              </Btn>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}
