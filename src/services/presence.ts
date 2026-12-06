// Live multiplayer CAD: who else has this cloud file open, where their cursor is, which parts they're holding.
// Each tab writes a small presence document (~3×/s while it changes, a heartbeat every 5 s) and listens to the
// others'. Parts another person has selected are theirs while they hold them: highlighted in their colour, and
// can't be picked up here (a soft lock — it lets go when they deselect, leave, or go quiet for 20 s).
import { create } from 'zustand';
import { cloudBackend, cloudSession, registerPresence, type Presence } from './cloud';
import { useCadStore } from '../store/useCadStore';
import { viewportBus } from '../viewport/Viewport';
import { setLockCheck } from '../lib/locks';

const COLORS = ['#e5484d', '#2f7fe0', '#2fb36b', '#8a4fe0', '#f59e0b', '#ec4899', '#14b8a6', '#a16207'];
const NAME_KEY = 'ignite3d-display-name';
const STALE = 20_000;

export interface Other extends Presence {
  sid: string;
}
interface PresenceState {
  others: Other[];
  name: string;
  color: string;
  /** presence couldn't be written / read (e.g. the Firestore rules for it aren't deployed yet) */
  error: string | null;
  /** instance id -> the person holding it */
  locks: Map<string, Other>;
}
const myColor = COLORS[parseInt(cloudSession.slice(0, 4), 36) % COLORS.length];
const loadName = () => {
  try {
    return localStorage.getItem(NAME_KEY) || '';
  } catch {
    return '';
  }
};
export const usePresence = create<PresenceState>()(() => ({ others: [], name: loadName(), color: myColor, error: null, locks: new Map() }));

export function setDisplayName(n: string) {
  const name = n.trim().slice(0, 24);
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    /* private mode */
  }
  usePresence.setState({ name });
  dirty = true;
}
export const displayName = () => usePresence.getState().name || `Teammate ${cloudSession.slice(0, 3).toUpperCase()}`;

let code: string | null = null;
let stopWatch: (() => void) | null = null;
let tick: ReturnType<typeof setInterval> | undefined;
let dirty = true;
let lastSent = '';
let lastAt = 0;
let unsubSel: (() => void) | null = null;

function snapshot(): Presence {
  const st = useCadStore.getState();
  const h = viewportBus.hover;
  return { name: displayName(), color: myColor, cursor: h ? h.point.map((v) => Math.round(v)) : null, sel: st.selection.slice(0, 60), at: Date.now() };
}

async function send(force = false) {
  if (!code) return;
  const p = snapshot();
  const key = JSON.stringify({ ...p, at: 0 });
  if (!force && key === lastSent && Date.now() - lastAt < 5000) return;
  lastSent = key;
  lastAt = Date.now();
  try {
    await cloudBackend().setPresence(code, cloudSession, p);
    if (usePresence.getState().error) usePresence.setState({ error: null });
  } catch (e) {
    usePresence.setState({ error: e instanceof Error ? e.message : String(e) });
  }
}

function onList(list: Other[]) {
  const now = Date.now();
  const others = list.filter((o) => o.sid !== cloudSession && now - o.at < STALE).sort((a, b) => a.sid.localeCompare(b.sid));
  const locks = new Map<string, Other>();
  for (const o of others) for (const id of o.sel) locks.set(id, o);
  usePresence.setState({ others, locks });
}

function start(c: string) {
  stop();
  code = c;
  dirty = true;
  stopWatch = cloudBackend().watchPresence(c, onList, (e) => usePresence.setState({ error: e instanceof Error ? e.message : String(e) }));
  // the cursor lives on viewportBus (not React state): poll it; selection changes send at once
  tick = setInterval(() => {
    void send(dirty);
    dirty = false;
    // drop people who went quiet
    const o = usePresence.getState().others;
    if (o.some((x) => Date.now() - x.at > STALE)) onList(o);
  }, 330);
  unsubSel = useCadStore.subscribe((s, p) => {
    if (s.selection !== p.selection) dirty = true;
  });
}
function stop() {
  if (code) void cloudBackend().setPresence(code, cloudSession, null).catch(() => {});
  code = null;
  stopWatch?.();
  stopWatch = null;
  clearInterval(tick);
  unsubSel?.();
  unsubSel = null;
  usePresence.setState({ others: [], locks: new Map() });
}

registerPresence({ start, stop });
setLockCheck((id) => usePresence.getState().locks.get(id) ?? null);
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => code && void cloudBackend().setPresence(code, cloudSession, null).catch(() => {}));

/** Is this part held by someone else? (their presence, or null) */
export const lockedBy = (instanceId: string) => usePresence.getState().locks.get(instanceId) ?? null;
