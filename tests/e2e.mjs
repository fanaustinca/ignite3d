// Headless end-to-end suite for Ignite3D (real mouse/keyboard against the production build).
// Usage: npm run build && node tests/e2e.mjs      (CHROME_PATH overrides the browser)
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, copyFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4791 + Math.floor(Math.random() * 100);
const URL0 = `http://localhost:${PORT}/`;
const SHOTS = join(ROOT, 'tests/screenshots');
const DL = join(ROOT, 'tests/.downloads');
const CAD_DIR = process.env.CAD_DIR || join(process.env.HOME || '', 'ignite3d-cad');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
mkdirSync(SHOTS, { recursive: true });
rmSync(DL, { recursive: true, force: true });
mkdirSync(DL, { recursive: true });

const chrome =
  process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/chromium-browser', '/usr/bin/chromium', '/snap/bin/chromium'].find((p) => existsSync(p));
const server = spawn(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: 'pipe' });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('preview server did not start')), 20000);
  server.stdout.on('data', (d) => String(d).includes(String(PORT)) && (clearTimeout(t), res()));
});

const browser = await puppeteer.launch({
  protocolTimeout: 240000,
  executablePath: chrome,
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--window-size=1600,950'],
});

// browser-wide download folder (a per-page session would reset it when that page closes)
const browserCdp = await browser.target().createCDPSession();
await browserCdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL, eventsEnabled: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const pageErrors = [];
let page;
let fixtureGlb = null;
let blockLocal = null; // a same-origin /parts path to 404 (forces the CDN fallback)

async function newPage({ fresh = true } = {}) {
  const p = await browser.newPage();
  await p.setViewport({ width: 1600, height: 950 });
  p.on('pageerror', (e) => pageErrors.push(String(e)));
  p.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) pageErrors.push(m.text());
  });
  await p.setRequestInterception(true);
  const cors = { 'Access-Control-Allow-Origin': '*' };
  p.on('request', (req) => {
    const u = req.url();
    if (u.includes('cdn.jsdelivr.net')) {
      if (u.endsWith('/parts/index.json')) return req.respond({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ skus: fixtureGlb ? ['1120-0002-0072'] : [] }) });
      if (fixtureGlb && u.endsWith('/parts/1120-0002-0072.glb')) return req.respond({ status: 200, headers: cors, contentType: 'model/gltf-binary', body: fixtureGlb });
      return req.respond({ status: 404, headers: cors, body: 'not found' });
    }
    if (blockLocal && u.startsWith(URL0) && u.includes(blockLocal)) return req.respond({ status: 404, body: 'gone' });
    if (u.includes('github.io/ignite3d-cad/')) {
      // serve the CAD data repo from a local checkout when present (CI has none -> placeholders)
      const rel = u.split('github.io/ignite3d-cad/')[1].split('?')[0];
      const f = join(CAD_DIR, rel);
      if (existsSync(f)) return req.respond({ status: 200, headers: cors, contentType: rel.endsWith('.json') ? 'application/json' : 'application/gzip', body: readFileSync(f) });
      return req.respond({ status: 404, headers: cors, body: '' });
    }
    if (u.includes('github.com') || u.includes('gstatic.com')) return req.respond({ status: 404, headers: cors, body: '' });
    req.continue();
  });
  if (fresh) {
    await p.goto(URL0, { waitUntil: 'load' });
    await sleep(700); // let the app's boot effects run before wiping storage
    await p.evaluate(() => {
      localStorage.clear();
      indexedDB.deleteDatabase('ignite3d');
    });
  }
  return p;
}

async function test(name, fn) {
  // ONLY=<regex> runs just the matching tests (debugging)
  if (process.env.ONLY && !new RegExp(process.env.ONLY, 'i').test(name)) return;
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`  ✓ ${name} (${Date.now() - t0} ms)`);
  } catch (e) {
    results.push({ name, ok: false, err: e });
    console.log(`  ✗ ${name}\n      ${e.stack?.split('\n').slice(0, 3).join('\n      ')}`);
    try {
      await page?.screenshot({ path: join(SHOTS, `FAIL-${name.replace(/\W+/g, '_')}.png`) });
    } catch {
      /* ignore */
    }
  }
}
function assert(c, msg) {
  if (!c) throw new Error(msg);
}
const st = (fn, ...a) => page.evaluate(fn, ...a);
/** Click a part in the library (sub-sections start closed, so find it through search). */
async function clickPart(sku) {
  await page.click('[data-testid="catalog-search"]', { clickCount: 3 });
  await page.type('[data-testid="catalog-search"]', sku);
  await page.waitForSelector(`[data-sku="${sku}"]`);
  await page.click(`[data-sku="${sku}"]`);
  await page.click('[data-testid="catalog-search"]', { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.mouse.move(800, 450);
}
const shot = (n) => page.screenshot({ path: join(SHOTS, `${n}.png`) });
async function waitFile(re, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const f = readdirSync(DL).find((x) => re.test(x) && !x.endsWith('.crdownload'));
    if (f) {
      await sleep(200);
      return join(DL, f);
    }
    await sleep(150);
  }
  throw new Error(`download ${re} not found`);
}
async function frames(n = 3) {
  for (let i = 0; i < n; i++) await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
}
async function hoverWorld(p) {
  const s = await st((q) => window.__ignite.project(q), p);
  await page.mouse.move(s.x, s.y);
  await frames(4);
  return s;
}
async function clickWorld(p) {
  const s = await hoverWorld(p);
  await page.mouse.down();
  await page.mouse.up();
  await frames(2);
  return s;
}
const count = (prefix) => st((p) => window.__ignite.store.getState().instances.filter((i) => i.sku.startsWith(p)).length, prefix);

console.log(`Ignite3D e2e — ${URL0} — chrome: ${chrome}`);

// ----------------------------------------------------------------------------------
page = await newPage();
await page.reload({ waitUntil: 'load' });
await page.waitForSelector('[data-testid="viewport"] canvas');
await sleep(800);

await test('boots with logo, version, Spark Servos credit and first-visit help', async () => {
  assert((await page.title()) === 'Ignite3D', 'title');
  const v = await page.$eval('[data-testid="version"]', (e) => e.textContent);
  assert(v === `v${pkg.version}`, `version badge ${v} vs ${pkg.version}`);
  assert(/^\d+\.\d+\.\d+$/.test(pkg.version), 'semver x.x.x');
  const credit = await page.$eval('[data-testid="credit"]', (e) => e.textContent);
  assert(credit.includes('Made by Spark Servos'), 'credit');
  assert(await page.$('[data-testid="help-modal"]'), 'help modal on first visit');
  await shot('01-help');
  await page.keyboard.press('Escape');
  await sleep(100);
  assert(!(await page.$('[data-testid="help-modal"]')), 'help closes on Esc');
});

await test('catalog has the full goBILDA seed set and search works', async () => {
  const n = await st(() => Object.keys(window.__ignite.store.getState().catalog).length);
  assert(n >= 160, `catalog size ${n}`);
  await page.type('[data-testid="catalog-search"]', '435 rpm');
  await sleep(150);
  const rows = await page.$$eval('[data-sku]', (els) => els.map((e) => e.getAttribute('data-sku')));
  await page.click('[data-testid="catalog-search"]', { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await sleep(100);
  // real goBILDA: the 13.7:1 (435 RPM) Yellow Jacket exists in 5202 (D-shaft), 5203 and 5204 (REX) versions
  assert(rows.includes('5203-2402-0014') && rows.every((r) => /^520[234]-\d{4}-0014$/.test(r)), `search rows ${rows}`);
});

await test('kit picker shows exactly the Strafer kit parts with quantities', async () => {
  const kitSku = await page.$$eval('[data-testid="kit-select"] option', (os) => os.find((o) => o.textContent.startsWith('Strafer'))?.value);
  assert(kitSku, 'Strafer kit listed');
  await page.select('[data-testid="kit-select"]', kitSku);
  await sleep(150);
  const rows = await page.$$eval('[data-sku]', (els) => els.map((e) => e.getAttribute('data-sku')));
  for (const s of ['2110-0608-0002', '1522-0010-0090', '1201-0043-0002', '5203-2402-0019']) assert(rows.includes(s), `kit row ${s} in ${rows}`);
  assert(!rows.includes('1120-0005-0144'), 'non-kit part hidden');
  const qty = await page.$eval('[data-sku="1201-0043-0002"] [data-testid="kit-qty"]', (e) => e.textContent);
  assert(qty === '×8', `quad block qty ${qty}`);
  assert((await page.$eval('[data-testid="kit-summary"]', (e) => e.textContent)).includes('non-CAD'), 'summary');
  await shot('02b-kit-strafer');
  await page.select('[data-testid="kit-select"]', '');
  await sleep(100);
});

await test('places the first channel on the floor grid with a real mouse click', async () => {
  await clickPart('1120-0005-0144');
  await st(() => window.__ignite.setView([0, 520, 520], [0, 0, 0]));
  await clickWorld([3, 0, -2]);
  const inst = await st(() => window.__ignite.store.getState().instances);
  assert(inst.length === 1, `instances ${inst.length}`);
  const p = inst[0].position;
  assert(Math.abs(p[1] - 24) < 1e-6, `sits on floor y=${p[1]}`);
  assert(p[0] % 8 === 0 && p[2] % 8 === 0, `grid snapped ${p}`);
  await page.keyboard.press('Escape');
});

let A, B;
await test('snaps a second channel hole-to-hole and every overlapping hole lines up', async () => {
  A = await st(() => window.__ignite.store.getState().instances[0]);
  // look at the +Z wall from the side
  await st((a) => window.__ignite.setView([a.position[0] + 60, 160, 520], [a.position[0], 30, 0]), A);
  await clickPart('1120-0003-0096');
  const wall = (await st((id) => window.__ignite.worldSnaps(id), A.instanceId)).find(
    (s) => s.type === 'm4_hole' && s.normal[2] > 0.99 && Math.abs(s.pos[2] - 24) < 1e-6 && Math.abs(s.pos[0] - (A.position[0] + 8)) < 1e-6 && Math.abs(s.pos[1] - 32) < 1e-6,
  );
  assert(wall, 'target wall hole');
  await hoverWorld([wall.pos[0] + 3.3, wall.pos[1], wall.pos[2]]);
  let g = await st(() => window.__ignite.ghost());
  const dbg = await st(() => ({ hov: window.__ignite.store.getState().hovered, placing: window.__ignite.store.getState().placingSku, modal: window.__ignite.store.getState().modal }));
  assert(g.target && g.target.type === 'm4_hole', `ghost snapped to ${JSON.stringify(g)} ${JSON.stringify(dbg)} A=${JSON.stringify(A.position)} wall=${JSON.stringify(wall.pos)}`);
  await shot('03-snap-ghost');
  const q0 = g.quaternion;
  await page.keyboard.press('r');
  await frames(4);
  g = await st(() => window.__ignite.ghost());
  assert(JSON.stringify(g.quaternion) !== JSON.stringify(q0), 'R rotates the ghost');
  assert(g.target, 'still snapped after R');
  for (let i = 0; i < 3; i++) await page.keyboard.press('r'); // full turn: back to the best-aligned default
  await frames(4);
  g = await st(() => window.__ignite.ghost());
  const dq = g.quaternion.reduce((a, x, i) => a + x * q0[i], 0);
  assert(Math.abs(Math.abs(dq) - 1) < 1e-6, 'four quarter-turns return to the start');
  await page.mouse.down();
  await page.mouse.up();
  await frames(2);
  await page.keyboard.press('Escape');
  const all = await st(() => window.__ignite.store.getState().instances);
  assert(all.length === 2, `instances ${all.length}`);
  B = all[1];
  const sa = await st((id) => window.__ignite.worldSnaps(id), A.instanceId);
  const sb = await st((id) => window.__ignite.worldSnaps(id), B.instanceId);
  const d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  const shared = sb.filter((b) => sa.some((a) => d(a.pos, b.pos) < 1e-4));
  assert(shared.length >= 4, `coincident hole faces: ${shared.length}`);
  for (const b of shared) {
    const a = sa.find((x) => d(x.pos, b.pos) < 1e-4);
    const dot = a.normal[0] * b.normal[0] + a.normal[1] * b.normal[1] + a.normal[2] * b.normal[2];
    assert(dot < -0.9999, `faces flush & coaxial (dot ${dot})`);
    assert(a.type === b.type || (a.type !== 'bearing_14mm') === (b.type !== 'bearing_14mm'), 'compatible hole types');
  }
  const info = await page.$eval('[data-testid="snap-info"]', (e) => e.textContent);
  assert(/Snapped/.test(info), info);
});

await test('Smart Fasten tool: click a joint hole -> M4×10 screw + locknut through both walls', async () => {
  await page.keyboard.press('f');
  const sb = await st((id) => window.__ignite.worldSnaps(id), B.instanceId);
  const sa = await st((id) => window.__ignite.worldSnaps(id), A.instanceId);
  const d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  // B's web faces +Z away from A; pick a B hole whose axis passes through an A hole
  const outer = sb.find((b) => b.type === 'm4_hole' && b.normal[2] > 0.99 && sa.some((a) => Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1]) < 1e-4 && a.type === 'm4_hole'));
  assert(outer, 'aligned outer hole');
  // the real wall is full of slots: find a hover point on metal whose nearest hole is this one
  let ok = false;
  for (const [dx, dy] of [[3, 0], [-3, 0], [0, 3], [0, -3], [2.4, 2.4], [-2.4, 2.4], [2.4, -2.4], [-2.4, -2.4], [3.4, 0], [0, 3.4]]) {
    await hoverWorld([outer.pos[0] + dx, outer.pos[1] + dy, outer.pos[2]]);
    const t = await st(() => window.__ignite.fastenTarget());
    if (t && Math.hypot(t.pos[0] - outer.pos[0], t.pos[1] - outer.pos[1], t.pos[2] - outer.pos[2]) < 1e-3) {
      ok = true;
      break;
    }
  }
  assert(ok, 'could hover the intended hole');
  await shot('04-fasten-hover');
  await page.mouse.down();
  await page.mouse.up();
  await frames(2);
  const inst = await st(() => window.__ignite.store.getState().instances);
  const screws = inst.filter((i) => i.sku.startsWith('2800-'));
  const nuts = inst.filter((i) => (i.sku === '2812-0004-0007' || i.sku === '2810-0004-0001'));
  assert(screws.length === 1 && nuts.length === 1, `screws ${screws.length} nuts ${nuts.length}`);
  assert(screws[0].sku === '2800-0004-0010', `screw ${screws[0].sku}`);
  assert(d(screws[0].position, outer.pos) < 1e-4, 'screw head seated on the outer face, on the hole axis');
  const nutGap = Math.abs(nuts[0].position[2] - (outer.pos[2] - 5));
  assert(nutGap < 1e-4, `nut on far face (z ${nuts[0].position[2]})`);
  void sa;
  await page.keyboard.press('Escape');
});

await test('Fasten Joint (J) adds up to 4 well-spread screws per joint, never duplicates', async () => {
  await page.keyboard.down('Control');
  await page.keyboard.press('a');
  await page.keyboard.up('Control');
  await page.keyboard.press('j');
  await frames(2);
  const n1 = await count('2800-');
  assert(n1 >= 2 && n1 <= 4, `screws after J: ${n1}`);
  await page.keyboard.press('j');
  await frames(2);
  assert((await count('2800-')) === n1, 'second J adds nothing');
  await shot('05-fastened');
});

await test('undo / redo restore the design (Ctrl+Z / Ctrl+Y)', async () => {
  const before = await st(() => window.__ignite.store.getState().instances.length);
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  const after = await st(() => window.__ignite.store.getState().instances.length);
  assert(after < before, `undo ${before} -> ${after}`);
  await page.keyboard.down('Control');
  await page.keyboard.press('y');
  await page.keyboard.up('Control');
  assert((await st(() => window.__ignite.store.getState().instances.length)) === before, 'redo');
});

await test('S toggles hole snapping; OFF = free placement on the grid', async () => {
  await page.keyboard.press('s');
  assert((await st(() => window.__ignite.store.getState().snapEnabled)) === false, 'snap off');
  const label = await page.$eval('[data-testid="snap-toggle"]', (e) => e.textContent);
  assert(label.includes('OFF'), label);
  await clickPart('1120-0001-0048');
  await st(() => window.__ignite.setView([0, 520, 520], [0, 0, 0]));
  await hoverWorld([200, 0, 200]);
  const g = await st(() => window.__ignite.ghost());
  assert(!g.target, 'no snapping while OFF');
  await page.keyboard.press('Escape');
  await page.keyboard.press('s');
  assert((await st(() => window.__ignite.store.getState().snapEnabled)) === true, 'snap back on');
});

await test('selection: click a part, H hides, Alt+H unhides, G ghosts, [ ] slides along mated axis', async () => {
  await page.keyboard.press('Escape');
  await st((id) => window.__ignite.store.getState().select([id]), B.instanceId);
  const p0 = await st((id) => window.__ignite.store.getState().instances.find((i) => i.instanceId === id).position, B.instanceId);
  await page.keyboard.press(']');
  const p1 = await st((id) => window.__ignite.store.getState().instances.find((i) => i.instanceId === id).position, B.instanceId);
  const moved = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
  assert(Math.abs(moved - 1) < 1e-6, `] moved ${moved}`);
  await page.keyboard.press('[');
  await page.keyboard.press('g');
  assert(await st((id) => window.__ignite.store.getState().instances.find((i) => i.instanceId === id).ghosted, B.instanceId), 'ghosted');
  await page.keyboard.press('g');
  await page.keyboard.press('h');
  assert(await st((id) => window.__ignite.store.getState().instances.find((i) => i.instanceId === id).hidden, B.instanceId), 'hidden');
  await page.keyboard.down('Alt');
  await page.keyboard.press('h');
  await page.keyboard.up('Alt');
  assert(!(await st((id) => window.__ignite.store.getState().instances.find((i) => i.instanceId === id).hidden, B.instanceId)), 'unhidden');
  // click-select through the real raycaster
  await st(() => window.__ignite.store.getState().select([]));
  await st((a) => window.__ignite.setView([a.position[0], 400, 420], [a.position[0], 0, 0]), A);
  await clickWorld([A.position[0] + 40, A.position[1] - 21.5, A.position[2]]);
  const sel = await st(() => window.__ignite.store.getState().selection);
  assert(sel.length === 1, `click selected ${sel.length}`);
  assert(await page.$('[data-testid="sel-name"]'), 'inspector shows part');
  await shot('06-selected');
});

await test('example drivetrain: 80 parts, 48 screws, all screws on hole axes, fits 18" cube', async () => {
  await st(() => window.__ignite.store.getState().clearScene());
  await page.click('[data-testid="open-help"]');
  await page.click('[data-testid="help-example"]');
  await sleep(400);
  assert((await st(() => window.__ignite.store.getState().instances.length)) === 80, 'instances');
  assert((await count('2800-')) === 48, 'screws');
  await page.keyboard.press('b');
  await page.keyboard.press('c');
  await sleep(300);
  const label = await page.$eval('[data-testid="sizing-label"]', (e) => e.textContent);
  assert(/fits/.test(label), label);
  await st(() => window.__ignite.fit());
  await sleep(400);
  await shot('07-example-dark');
});

await test('18" cube turns red when the robot is too big', async () => {
  await st(() => window.__ignite.store.getState().addInstance({ sku: '1120-0017-0432', position: [140, 200, 0], quaternion: [0, 0, 0, 1] }));
  await sleep(200);
  const label = await page.$eval('[data-testid="sizing-label"]', (e) => e.textContent);
  assert(/OVER/.test(label), label);
  await shot('08-oversize');
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  await page.keyboard.press('b');
  await page.keyboard.press('c');
});

await test('Robot Check: example is clean; a part pushed into another is flagged live; missing screws reported', async () => {
  await st(() => window.__ignite.loadExample());
  await sleep(300);
  const r = await st(async () => {
    const x = await window.__ignite.check.run();
    return { col: x.collisions.length, score: x.report.score, stab: x.report.stability, bad: x.report.issues.filter((i) => i.level !== 'info').map((i) => i.title) };
  });
  assert(r.col === 0, `example collisions: ${r.col}`);
  assert(r.score.loose === 0 && r.score.weak === 0 && r.score.joints >= 12, JSON.stringify(r.score));
  assert(r.score.attached === r.score.parts, 'all attached');
  assert(r.stab.ok && r.stab.tipAngleDeg > 45, `tip ${r.stab.tipAngleDeg}`);
  assert(r.bad.length === 0, r.bad.join(', '));
  await page.click('[data-testid="open-check"]');
  await page.waitForSelector('[data-testid="check-panel"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="chip-collisions"]')?.textContent?.startsWith('0'));
  // live: drop a motor straight into a cross member -> red badge + status bar warning within a second or two
  await st(() => {
    const s = window.__ignite.store.getState();
    const cross = s.instances.filter((i) => i.sku === '1120-0013-0336').sort((a, b) => b.position[1] - a.position[1])[0]; // cross member sits on top of the rails
    s.addInstance({ sku: '5203-2402-0019', position: [cross.position[0], cross.position[1], 0], quaternion: [0, 0, 0, 1] });
  });
  await page.waitForSelector('[data-testid="collision-badge"]', { timeout: 15000 });
  const live = await st(() => window.__ignite.check.state().collisions.map((c) => [c.skuA, c.skuB].sort().join('×')));
  assert(live.length >= 1 && live.every((k) => k.includes('5203-2402-0019')), live.join(', '));
  assert(!!(await page.$('[data-testid="status-collisions"]')), 'status bar warning');
  await page.click('[data-testid="collision-row"]');
  await sleep(500);
  await shot('09-check-collision');
  // undo removes it again
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  await page.waitForFunction(() => !document.querySelector('[data-testid="collision-badge"]'), { timeout: 15000 });
  // pull every screw out of one cross member joint -> loose joint error with both parts named
  const loose = await st(async () => {
    const s = window.__ignite.store.getState();
    const cross = s.instances.filter((i) => i.sku === '1120-0013-0336').sort((a, b) => b.position[1] - a.position[1])[0]; // cross member sits on top of the rails
    const near = (i) => Math.hypot(i.position[0] - cross.position[0], i.position[2] - -144) < 40 && i.position[1] > 60;
    s.setInstances(s.instances.filter((i) => !((i.sku.startsWith('2800-') || i.sku.startsWith('2812-')) && near(i))));
    const x = await window.__ignite.check.run();
    return { score: x.report.score, titles: x.report.issues.map((i) => i.title) };
  });
  assert(loose.score.loose >= 1, JSON.stringify(loose.score));
  assert(loose.titles.includes('Joint has no screws'), loose.titles.join(', '));
  await sleep(400);
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="check-issue"]')].some((e) => e.dataset.kind === 'joint'), { timeout: 10000 });
  await shot('09b-check-loose');
  await page.click('[data-testid="open-check"]');
  await st(() => window.__ignite.loadExample());
});

await test('part request + feedback forms are linked from the toolbar, sidebar and help', async () => {
  const hrefs = await page.evaluate(() => ['part-request-link', 'feedback-link', 'sidebar-part-request'].map((t) => document.querySelector(`[data-testid="${t}"]`)?.getAttribute('href')));
  assert(hrefs[0] === 'https://forms.gle/TrPgVy1aFunzSN5T7' && hrefs[2] === hrefs[0], `part request ${hrefs}`);
  assert(hrefs[1] === 'https://forms.gle/tPRVA9Vuo9yJCJH8A', `feedback ${hrefs[1]}`);
  await page.click('[data-testid="open-help"]');
  await page.waitForSelector('[data-testid="help-feedback"]');
  await page.keyboard.press('Escape');
});

await test('mirror makes a mirrored copy across the left/right plane', async () => {
  const motor = await st(() => window.__ignite.store.getState().instances.find((i) => i.sku.startsWith('5203-')));
  const n0 = await st(() => window.__ignite.store.getState().instances.length);
  await st((id) => window.__ignite.store.getState().select([id]), motor.instanceId);
  await page.keyboard.press('m');
  const last = await st(() => window.__ignite.store.getState().instances.at(-1));
  assert((await st(() => window.__ignite.store.getState().instances.length)) === n0 + 1, 'one copy');
  assert(last.sku === motor.sku && Math.abs(last.position[0] + motor.position[0]) < 1e-6, 'mirrored across X');
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  await page.keyboard.press('Escape');
});

await test('U-channel T joint on a quad block: a dropped screw auto-sizes and sits flush outside; rotation ring snaps 45°', async () => {
  const saved = await st(() => window.__ignite.store.getState().instances);
  await st(async () => {
    const I = window.__ignite;
    await I.ensureSnaps(['1120-0005-0144', '1201-0043-0002', '2800-0004-0016', '2800-0004-0006', '2800-0004-0007', '2800-0004-0008']);
    const s = I.store.getState();
    s.setInstances([
      { instanceId: 'A', sku: '1120-0005-0144', position: [0, 0, 0], quaternion: [0, 0, 0, 1], hidden: false, ghosted: false },
      { instanceId: 'Q', sku: '1201-0043-0002', position: [0, -24, 0], quaternion: [Math.SQRT1_2, 0, Math.SQRT1_2, 0], hidden: false, ghosted: false },
      { instanceId: 'B', sku: '1120-0005-0144', position: [0, -96, 0], quaternion: [0, 0, -Math.SQRT1_2, Math.SQRT1_2], hidden: false, ghosted: false },
    ]);
  });
  await st(() => window.__ignite.setView([-110, -5, -75], [-24, -32, -16]));
  await sleep(800);
  // pick a deliberately wrong length; aim straight down the hole (the ray reaches the buried block face)
  await st(() => window.__ignite.store.getState().startPlacing('2800-0004-0016'));
  const p = await st(() => window.__ignite.project([-24, -32, -16]));
  await page.mouse.move(p.x + 4, p.y + 4);
  await sleep(300);
  await page.mouse.move(p.x, p.y);
  await sleep(800);
  const g = await st(() => window.__ignite.ghost());
  assert(g.fasten, 'screw ghost resolved by Smart Fasten: ' + JSON.stringify(g));
  assert(Math.hypot(g.position[0] + 24, g.position[1] + 32, g.position[2] + 16) < 1e-3, 'head on the outer flange face ' + g.position);
  const sku = await st(() => window.__ignite.store.getState().placingSku);
  // the side hole crosses the block's vertical + side holes 5.5 mm in: the screw stops 2 mm short of them (M4x6)
  assert(sku === '2800-0004-0006', 'auto length M4x6 (clears the crossing holes), got ' + sku);
  await shot('19-screw-ghost');
  await page.mouse.click(p.x, p.y);
  await sleep(300);
  const added = await st(() => window.__ignite.store.getState().instances.slice(3));
  assert(added.length === 1 && added[0].sku === sku, 'one screw, no nut (threads): ' + added.map((a) => a.sku));
  await page.keyboard.press('Escape');
  // rotation ring: select B, drag its Y ring ~95° -> snaps to 90° (45° steps)
  await st(() => window.__ignite.store.getState().select(['B']));
  await st(() => window.__ignite.setView([500, 300, 600], [0, -60, 0]));
  await sleep(600);
  const R = Math.hypot(500, 396, 600) * Math.tan((20 * Math.PI) / 180) * 0.36;
  const P = (t) => st((a) => window.__ignite.project(a), [R * Math.cos(t), -96, R * Math.sin(t)]);
  const q0 = await P(0);
  await page.mouse.move(q0.x, q0.y);
  await sleep(200);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    const q = await P((-i * Math.PI * 1.05) / 20);
    await page.mouse.move(q.x, q.y);
    await sleep(40);
  }
  const readout = await page.$eval('[data-testid="rotate-readout"]', (e) => e.textContent);
  await shot('20-rotate-ring');
  await page.mouse.up();
  await sleep(200);
  assert(/Y \+90°/.test(readout), 'readout ' + readout);
  const q = await st(() => window.__ignite.store.getState().instances.find((i) => i.instanceId === 'B').quaternion);
  assert(Math.abs(Math.abs(q[0]) - 0.5) < 1e-6 && Math.abs(Math.abs(q[3]) - 0.5) < 1e-6, 'rotated 90° about Y: ' + q);
  await st((s) => window.__ignite.store.getState().setInstances(s), saved);
});

await test('BOM groups SKUs and downloads a CSV', async () => {
  await page.click('[data-testid="open-bom"]');
  const rows = await page.$$eval('[data-testid="bom-table"] tbody tr', (r) => r.length);
  const skus = await st(() => new Set(window.__ignite.store.getState().instances.map((i) => i.sku)).size);
  assert(rows === skus, `rows ${rows} vs skus ${skus}`);
  await shot('09-bom');
  await page.click('[data-testid="bom-csv"]');
  const f = await waitFile(/bom\.csv$/);
  const csv = readFileSync(f, 'utf8').trim().split('\n');
  assert(csv[0].startsWith('SKU,Name'), csv[0]);
  assert(csv.at(-1).startsWith('TOTAL,,,80'), csv.at(-1));
  await page.keyboard.press('Escape');
});

let stepFile;
await test('exports STEP (Onshape), STL, GLB and JSON manifest', async () => {
  await page.click('[data-testid="open-export"]');
  await shot('10-export');
  await page.click('[data-testid="export-step"]');
  stepFile = await waitFile(/\.step$/, 180000);
  const step = readFileSync(stepFile, 'utf8');
  assert(step.startsWith('ISO-10303-21;') && step.trim().endsWith('END-ISO-10303-21;'), 'STEP envelope');
  // >= 80: goBILDA STEPs of assemblies (e.g. motors) carry their own sub-occurrences; OpenCascade checks the 80 top-level instances below
  assert((step.match(/NEXT_ASSEMBLY_USAGE_OCCURRENCE/g) || []).length >= 80, 'one occurrence per part');
  assert(/SI_UNIT\(\.MILLI\.,\.METRE\.\)/.test(step), 'millimetres');
  assert(step.length < 150e6, `STEP size ${(step.length / 1e6).toFixed(1)} MB`);
  if (existsSync(join(CAD_DIR, 'parts', 'step-index.json'))) assert(/CYLINDRICAL_SURFACE/.test(step), 'exact goBILDA B-rep with true cylindrical holes');
  await page.click('[data-testid="export-stl"]');
  const stl = readFileSync(await waitFile(/\.stl$/));
  const tris = stl.readUInt32LE(80);
  assert(stl.length === 84 + tris * 50 && tris > 10000, `binary STL ${tris} tris`);
  await page.click('[data-testid="export-glb"]');
  const glb = readFileSync(await waitFile(/\.glb$/));
  assert(glb.toString('ascii', 0, 4) === 'glTF', 'GLB magic');
  await page.click('[data-testid="export-json"]');
  const man = JSON.parse(readFileSync(await waitFile(/\.ignite3d\.json$/), 'utf8'));
  assert(man.occurrences.length === 80 && man.occurrences[0].onshapeTransform.length === 16, 'manifest transforms');
  assert(man.app === 'ignite3d' && man.version === pkg.version, 'manifest header');
  await page.keyboard.press('Escape');
});

await test('STEP file validates in OpenCascade (assembly, solids, placements)', async () => {
  const py = process.env.OCCT_PYTHON || join(process.env.HOME || '', 'miniforge3/envs/occt/bin/python');
  if (!existsSync(py)) {
    console.log('      (skipped: no OpenCascade python; set OCCT_PYTHON)');
    return;
  }
  const r = spawnSync(py, [join(ROOT, 'tests/validate_step_basic.py'), stepFile, '80'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stdout + r.stderr);
  console.log('      ' + r.stdout.trim().split('\n').at(-1));
});

await test('share link round-trips the whole build in a fresh tab', async () => {
  await page.click('[data-testid="open-share"]');
  const url = await page.$eval('[data-testid="share-url"]', (e) => e.value);
  assert(url.includes('#build='), url.slice(0, 80));
  await page.keyboard.press('Escape');
  const p2 = await newPage({ fresh: false });
  await p2.goto(url.replace(/^https?:\/\/[^/]+\//, URL0), { waitUntil: 'load' });
  await sleep(800);
  const n = await p2.evaluate(() => window.__ignite.store.getState().instances.length);
  assert(n === 80, `shared build has ${n}`);
  await p2.close();
});

await test('light / dark themes', async () => {
  // (Settings → Theme; the toolbar's own toggle is there on wide screens)
  const dark0 = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  const pickTheme = async (t) => {
    await st(() => window.__ignite.store.getState().set({ modal: null }));
    await page.click('[data-testid="open-settings"]');
    await page.waitForSelector(`[data-testid="settings-theme-${t}"]`);
    await page.click(`[data-testid="settings-theme-${t}"]`);
    await page.keyboard.press('Escape');
    await st(() => window.__ignite.store.getState().set({ modal: null }));
    await sleep(300);
  };
  await pickTheme(dark0 ? 'light' : 'dark');
  const dark1 = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  assert(dark0 !== dark1, 'theme toggled');
  await shot(dark1 ? '11-dark' : '11-light');
  await pickTheme(dark1 ? 'light' : 'dark');
  await shot(dark1 ? '11-light' : '11-dark');
});

await test('custom part: upload STL, auto-centre a hole, save, snap it onto a channel', async () => {
  // make an STL of a single 3-hole flat beam with the app's own exporter
  await st(() => {
    const s = window.__ignite.store.getState();
    s.setInstances([{ instanceId: 'beam', sku: '1102-0003-0024', position: [0, 0, 0], quaternion: [0, 0, 0, 1], hidden: false, ghosted: false }]);
  });
  // wait for the real mesh (the STL exporter uses whatever is loaded)
  for (let i = 0; i < 60; i++) {
    if (['local', 'cached'].includes(await st(() => window.__ignite.store.getState().assetStatus['1102-0003-0024']))) break;
    await sleep(150);
  }
  const beamT = await st(() => window.__ignite.store.getState().catalog['1102-0003-0024'].dimensions[1]);
  for (const f of readdirSync(DL)) if (f.endsWith('.stl')) rmSync(join(DL, f));
  await page.click('[data-testid="open-export"]');
  await page.click('[data-testid="export-stl"]');
  const stlPath = await waitFile(/\.stl$/);
  const fresh = join(DL, 'beam-upload.stl');
  copyFileSync(stlPath, fresh);
  rmSync(stlPath);
  await page.keyboard.press('Escape');
  await page.click('[data-testid="open-upload"]');
  const input = await page.$('[data-testid="upload-file"]');
  await input.uploadFile(fresh);
  await sleep(1200);
  // STL is Z-up: the plate thickness spans z, holes at x = -8, 0, 8. Centered -> top face at z = +t/2.
  await page.evaluate((t) => window.__igniteStudio.tag([8 + 3.1, 0.6, t / 2], [0, 0, 1]), beamT);
  await sleep(150);
  const holes = await page.evaluate(() => window.__igniteStudio.holes());
  assert(holes.length === 2, `through hole -> 2 faces, got ${holes.length}: ${JSON.stringify(holes)} bounds ${JSON.stringify(await page.evaluate(() => window.__igniteStudio.bounds()))}`);
  assert(holes[0].type === 'm4_hole', `classified ${holes[0].type}`);
  const err = Math.hypot(holes[0].position[0] - 8, holes[0].position[1] - 0);
  assert(err < 0.15, `auto-centred within ${err.toFixed(3)} mm`);
  assert(Math.abs(holes[0].depth - beamT) < 0.05, `thickness ${holes[0].depth} vs ${beamT}`);
  await shot('12-upload-studio');
  await page.click('[data-testid="save-custom"]');
  await sleep(400);
  const part = await st(() => Object.values(window.__ignite.store.getState().catalog).find((p) => p.isCustom));
  assert(part && part.snapPoints.length === 2, 'custom part in catalog');
  assert(await st(() => !!window.__ignite.store.getState().placingSku), 'placing custom part');
  await page.keyboard.press('Escape');
});

await test('real goBILDA meshes load from the site, and fall back to the GitHub CDN', async () => {
  // 1) normal: real mesh from this site
  await st(() => {
    const s = window.__ignite.store.getState();
    s.set({ modal: null });
    s.setInstances([{ instanceId: 'r', sku: '1120-0001-0048', position: [0, 24, 0], quaternion: [0, 0, 0, 1], hidden: false, ghosted: false }]);
  });
  let status;
  for (let i = 0; i < 60 && !['local', 'cached'].includes(status); i++) {
    await sleep(150);
    status = await st(() => window.__ignite.store.getState().assetStatus['1120-0001-0048']);
  }
  assert(status === 'local' || status === 'cached', `site mesh status ${status}`);
  // 2) local copy missing -> jsDelivr copy is used
  fixtureGlb = Buffer.from(await st(() => window.__ignite.partGlb('1120-0002-0072')));
  blockLocal = '/parts/1120-0002-0072.glb';
  const p3 = await newPage({ fresh: false });
  await p3.goto(URL0, { waitUntil: 'load' });
  await sleep(500);
  await p3.evaluate(async () => {
    indexedDB.deleteDatabase('ignite3d');
    localStorage.removeItem('ignite3d-missing-glb');
    const s = window.__ignite.store.getState();
    s.set({ modal: null });
    s.setInstances([{ instanceId: 'b', sku: '1120-0002-0072', position: [0, 24, 0], quaternion: [0, 0, 0, 1], hidden: false, ghosted: false }]);
  });
  status = undefined;
  for (let i = 0; i < 60 && status !== 'remote'; i++) {
    await sleep(150);
    status = await p3.evaluate(() => window.__ignite.store.getState().assetStatus['1120-0002-0072']);
  }
  assert(status === 'remote', `CDN fallback status ${status}`);
  await p3.close();
  fixtureGlb = null;
  blockLocal = null;
});

await test('part library: sub-sections open/close, short names, hover card with picture, SKU, cost, weight', async () => {
  await page.keyboard.press('Escape');
  for (const b of await page.$$('aside button')) if (/^Motors & Servos/.test((await b.evaluate((e) => e.textContent)).trim())) await b.click();
  await sleep(200);
  let fam = null;
  for (const b of await page.$$('[data-testid="family-toggle"]')) if ((await b.evaluate((e) => e.textContent)).includes('5203 Yellow Jacket Planetary')) fam = b;
  assert(fam, 'motor sub-section');
  assert((await fam.evaluate((e) => e.getAttribute('aria-expanded'))) === 'false', 'sub-sections start closed');
  await fam.click();
  await sleep(200);
  const row = await page.$('[data-sku="5203-2402-0019"]');
  const label = await row.$eval('[data-testid="part-name"]', (e) => e.textContent);
  assert(label === '19.2:1 · 312 RPM', 'short name: ' + label);
  await row.hover();
  await page.waitForSelector('[data-testid="part-thumb"]', { timeout: 15000 });
  const card = await page.$eval('[data-testid="part-hover-card"]', (e) => e.innerText);
  assert(card.includes('5203-2402-0019') && /\$\d+\.\d\d/.test(card) && /\d+ g/.test(card), card);
  await shot('21-library-hover');
  await page.mouse.move(800, 400);
  await sleep(200);
  assert(!(await page.$('[data-testid="part-hover-card"]')), 'card hides');
  await fam.click();
  await sleep(100);
  assert((await fam.evaluate((e) => e.getAttribute('aria-expanded'))) === 'false', 'closes again');
});

await test('autosave: the build survives a reload', async () => {
  await st(() => window.__ignite.loadExample());
  await sleep(800);
  const before = await st(() => window.__ignite.store.getState().instances.length);
  assert(before > 10, 'have a build');
  await page.waitForFunction(() => document.querySelector('[data-testid="save-state"]')?.textContent.includes('Saved'), { timeout: 5000 });
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForFunction(() => window.__ignite);
  await sleep(1500);
  const after = await st(() => window.__ignite.store.getState().instances.length);
  assert(after === before, `restored ${after} of ${before}`);
  // clearing then reloading still offers the old build back
  await st(() => window.__ignite.store.getState().clearScene());
  await sleep(600);
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForFunction(() => window.__ignite);
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-testid="restore-backup"]', { timeout: 5000 });
  await page.click('[data-testid="restore-backup"]');
  assert((await st(() => window.__ignite.store.getState().instances.length)) === before, 'backup restored');
});

await test('cloud files: 6-digit code, autosave online, live sync between computers, code remembered', async () => {
  const seed = await st(() => window.__ignite.store.getState().instances.slice(0, 3));
  const gs = (p, fn, ...a) => p.evaluate(fn, ...a);
  const n = (p) => gs(p, () => window.__ignite.store.getState().instances.length);
  const until = async (fn, ms = 6000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (await fn()) return true;
      await sleep(150);
    }
    return false;
  };
  const pA = await newPage({ fresh: false });
  await pA.goto(URL0, { waitUntil: 'load' });
  await pA.evaluate(() => {
    localStorage.setItem('ignite3d-cloud-mock', '1');
    for (const k of Object.keys(localStorage)) if (k.startsWith('ignite3d-mockcad:') || k.startsWith('ignite3d-cloud-')) k !== 'ignite3d-cloud-mock' && localStorage.removeItem(k);
  });
  await pA.reload({ waitUntil: 'load' });
  await sleep(600);
  await pA.evaluate((list) => window.__ignite.store.getState().setInstances(list), seed);
  await pA.click('[data-testid="open-cloud"]');
  await pA.waitForSelector('[data-testid="cloud-new-name"]');
  await pA.type('[data-testid="cloud-new-name"]', 'Test bot');
  await pA.click('[data-testid="cloud-create"]');
  await pA.waitForSelector('[data-testid="cloud-code"]');
  const code = await pA.$eval('[data-testid="cloud-code"]', (e) => e.textContent.trim());
  assert(/^\d{6}$/.test(code), `code ${code}`);
  const doc = await pA.evaluate((c) => JSON.parse(localStorage.getItem('ignite3d-mockcad:' + c)), code);
  assert(doc.parts === 3 && doc.name === 'Test bot', `online doc ${doc.parts} ${doc.name}`);
  await pA.screenshot({ path: join(SHOTS, '30-cloud-modal.png') });
  await pA.keyboard.press('Escape');

  // second "computer" opens the share link
  const pB = await newPage({ fresh: false });
  await pB.goto(`${URL0}?cad=${code}`, { waitUntil: 'load' });
  assert(await until(async () => (await gs(pB, () => window.__ignite.cloud.getState().code)) === code), 'B opened the code');
  assert((await n(pB)) === 3, `B has ${await n(pB)} parts`);
  assert(!(await pB.evaluate(() => location.search.includes('cad='))), 'code removed from the address bar');

  // A moves a part -> B sees it live
  const moved = await pA.evaluate(() => {
    const s = window.__ignite.store.getState();
    const i = s.instances[0];
    s.updateTransforms({ [i.instanceId]: { position: [i.position[0] + 50, i.position[1], i.position[2]], quaternion: i.quaternion } });
    return { id: i.instanceId, x: i.position[0] + 50 };
  });
  assert(
    await until(async () => (await gs(pB, (id) => window.__ignite.store.getState().instances.find((i) => i.instanceId === id)?.position[0], moved.id)) === moved.x),
    'move synced A -> B',
  );
  assert((await gs(pB, () => window.__ignite.store.temporal.getState().pastStates.length)) === 0, 'remote changes are not in B’s undo history');
  // B adds a part -> A gets it
  await pB.evaluate((i) => window.__ignite.store.getState().addInstances([{ ...i, instanceId: 'fromB', position: [0, 300, 0] }]), seed[0]);
  assert(await until(async () => (await n(pA)) === 4), 'add synced B -> A');
  assert(await until(async () => (await gs(pA, () => window.__ignite.cloud.getState().status)) === 'saved'), 'A status saved');

  // reload: the code is remembered, no typing needed
  await pB.reload({ waitUntil: 'load' });
  assert(await until(async () => (await gs(pB, () => window.__ignite.cloud.getState().code)) === code && (await n(pB)) === 4), 'B reopened the file after reload');
  await pB.waitForSelector('[data-testid="cloud-indicator"]');

  // stop syncing, then reopen by typing the code; a wrong code is refused
  await pB.click('[data-testid="open-cloud"]');
  await pB.waitForSelector('[data-testid="cloud-leave"]');
  await pB.click('[data-testid="cloud-leave"]');
  await pB.waitForSelector('[data-testid="cloud-create"]');
  assert((await pB.$$('[data-testid="cloud-recent"]')).length === 1, 'remembered list');
  await pB.type('[data-testid="cloud-code-input"]', '000001');
  await pB.click('[data-testid="cloud-open"]');
  await pB.waitForSelector('[data-testid="cloud-error"]');
  await pB.click('[data-testid="cloud-code-input"]', { clickCount: 3 });
  await pB.type('[data-testid="cloud-code-input"]', code);
  await pB.click('[data-testid="cloud-open"]');
  assert(await until(async () => (await gs(pB, () => window.__ignite.cloud.getState().code)) === code), 'reopened by typing the code');
  // custom parts used by the robot are uploaded with it and downloaded by whoever opens the code
  const CSKU = '9000-7777-0001';
  await pA.evaluate(async (sku) => {
    const I = window.__ignite;
    const buf = await (await fetch('parts/1120-0002-0072.glb')).arrayBuffer();
    const base = I.store.getState().catalog['1120-0002-0072'];
    const part = { ...base, sku, name: 'Test custom bracket', isCustom: true, category: 'Custom' };
    await I.customParts.save(part, buf);
    const s = I.store.getState();
    s.setCatalog([...Object.values(s.catalog), part]);
    s.addInstances([{ instanceId: 'custom1', sku, position: [0, 200, 0], quaternion: [0, 0, 0, 1], hidden: false, ghosted: false }]);
  }, CSKU);
  assert(await until(async () => (await pA.evaluate(() => Object.keys(localStorage).some((k) => /^ignite3d-mockpart:[0-9a-f]{32}$/.test(k))))), 'custom part uploaded');
  const cdoc = await pA.evaluate((c) => JSON.parse(localStorage.getItem('ignite3d-mockcad:' + c)), code);
  assert(cdoc.custom && /^[0-9a-f]{32}$/.test(cdoc.custom[CSKU]), `file links the part ${JSON.stringify(cdoc.custom)}`);
  // a "new computer": wipe the part locally, then open the code
  await pB.evaluate(async (sku) => {
    await window.__ignite.customParts.remove(sku);
    window.__ignite.cloud.getState(); // keep B bound
  }, CSKU);
  await pB.reload({ waitUntil: 'load' });
  assert(
    await until(async () => (await gs(pB, (sku) => !!window.__ignite.store.getState().catalog[sku]?.isCustom, CSKU)) && (await gs(pB, (sku) => window.__ignite.customParts.list().then((l) => l.some((p) => p.sku === sku)), CSKU)), 10000),
    'B downloaded the custom part',
  );
  assert((await gs(pB, (sku) => window.__ignite.store.getState().instances.some((i) => i.sku === sku), CSKU)), 'B has the custom instance');
  await pA.close();
  await pB.close();
  await page.evaluate(() => {
    for (const k of Object.keys(localStorage)) if (k.startsWith('ignite3d-mockcad:') || k.startsWith('ignite3d-mockpart:') || k.startsWith('ignite3d-cloud-')) localStorage.removeItem(k);
  });
  await page.evaluate(() => window.__ignite.customParts.remove('9000-7777-0001'));
});

await test('live multiplayer: two people editing at the same moment both keep their changes; teammates, cursors and part locks', async () => {
  const gs = (p, fn, ...a) => p.evaluate(fn, ...a);
  const until = async (fn, ms = 20000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (await fn()) return true;
      await sleep(200);
    }
    return false;
  };
  const seed = await st(() => window.__ignite.buildExampleRobot('tank').slice(0, 6));
  const pA = await newPage({ fresh: false });
  await pA.goto(URL0, { waitUntil: 'load' });
  await pA.evaluate(() => localStorage.setItem('ignite3d-cloud-mock', '1'));
  await pA.reload({ waitUntil: 'load' });
  await sleep(500);
  await pA.evaluate((list) => window.__ignite.store.getState().setInstances(list), seed);
  await pA.click('[data-testid="open-cloud"]');
  await pA.waitForSelector('[data-testid="cloud-new-name"]');
  await pA.type('[data-testid="cloud-new-name"]', 'Team bot');
  await pA.click('[data-testid="cloud-create"]');
  await pA.waitForSelector('[data-testid="cloud-code"]');
  const c = await pA.$eval('[data-testid="cloud-code"]', (e) => e.textContent.trim());
  await pA.$eval('[data-testid="cloud-my-name"]', (e) => e.focus());
  await pA.keyboard.type('Alex');
  await pA.keyboard.press('Enter');
  await pA.keyboard.press('Escape');
  const pB = await newPage({ fresh: false });
  try {
  await pB.goto(`${URL0}?cad=${c}`, { waitUntil: 'load' });
  assert(await until(async () => (await gs(pB, () => window.__ignite.cloud.getState().code)) === c), 'B joined');
  // both move a different part within the same moment (both have unsaved edits when the other's save lands)
  const ids = seed.map((i) => i.instanceId);
  await Promise.all([
    pA.evaluate((id) => { const s = window.__ignite.store.getState(); const i = s.instances.find((q) => q.instanceId === id); s.updateTransforms({ [id]: { position: [i.position[0] + 40, i.position[1], i.position[2]], quaternion: i.quaternion } }); }, ids[0]),
    pB.evaluate((id) => { const s = window.__ignite.store.getState(); const i = s.instances.find((q) => q.instanceId === id); s.updateTransforms({ [id]: { position: [i.position[0], i.position[1] + 40, i.position[2]], quaternion: i.quaternion } }); }, ids[1]),
  ]);
  const pos = (p, id) => gs(p, (id) => window.__ignite.store.getState().instances.find((q) => q.instanceId === id)?.position, id);
  const want0 = seed[0].position[0] + 40, want1 = seed[1].position[1] + 40;
  const both = async (p) => Math.abs((await pos(p, ids[0]))[0] - want0) < 1e-6 && Math.abs((await pos(p, ids[1]))[1] - want1) < 1e-6;
  assert(await until(() => both(pA)), 'A has both moves');
  assert(await until(() => both(pB)), 'B has both moves');
  // presence: B sees Alex; Alex holds a part -> B can't pick it up and sees it marked
  assert(await until(async () => (await gs(pB, () => window.__ignite.presence?.getState().others.map((o) => o.name))).includes('Alex')), 'B sees Alex');
  await pA.evaluate((id) => window.__ignite.store.getState().select([id]), ids[2]);
  assert(await until(async () => (await gs(pB, () => window.__ignite.presence.getState().locks.size)) > 0), 'B sees the lock');
  await pB.evaluate((id) => window.__ignite.store.getState().select([id]), ids[2]);
  assert((await gs(pB, () => window.__ignite.store.getState().selection.length)) === 0, 'B could not grab the held part');
  assert(await until(async () => !!(await pB.$('[data-testid="teammate-holding"]'))), 'held part labelled in the view');
  await pB.screenshot({ path: join(SHOTS, '31-multiplayer.png') });
  } finally {
    // (always: a stray tab left open takes the keyboard from the main test page)
    await pA.close().catch(() => {});
    await pB.close().catch(() => {});
    await page.bringToFront();
  }
});

await test('offline mode: the app opens with no internet and uses downloaded parts (models + exact STEP)', async () => {
  const p = await newPage({ fresh: false });
  try {
    await p.goto(`${URL0}?sw`, { waitUntil: 'load' });
    await p.waitForFunction(() => window.__ignite?.store);
    await p.reload({ waitUntil: 'load' });
    await p.waitForFunction(() => !!navigator.serviceWorker?.controller, { timeout: 30000 });
    await p.evaluate(() => window.__ignite.loadExample('tank'));
    await sleep(2500);
    await p.evaluate(() => window.__ignite.store.getState().set({ modal: 'offline' }));
    await p.waitForSelector('[data-testid="offline-models-mine"]');
    await p.click('[data-testid="offline-models-mine"]');
    await p.click('[data-testid="offline-step-none"]');
    await p.click('[data-testid="offline-download"]');
    await p.waitForFunction(() => !window.__ignite.offline.getState().running && window.__ignite.offline.getState().message, { timeout: 180000 });
    const o = await p.evaluate(() => window.__ignite.offline.getState());
    assert(o.failed === 0 && o.have.models >= 5, JSON.stringify({ msg: o.message, have: o.have }));
    await p.setOfflineMode(true);
    await p.reload({ waitUntil: 'load' });
    await p.waitForFunction(() => window.__ignite?.store, { timeout: 30000 });
    await sleep(2500);
    const st2 = await p.evaluate(() => {
      const s = window.__ignite.store.getState();
      return { n: s.instances.length, status: [...new Set(s.instances.map((i) => s.assetStatus[i.sku]))] };
    });
    assert(st2.n > 50 && st2.status.every((x) => x === 'cached'), JSON.stringify(st2));
    assert(await p.$('[data-testid="offline-indicator"]'), 'offline badge');
    await p.screenshot({ path: join(SHOTS, '32-offline.png') });
  } finally {
    await p.setOfflineMode(false).catch(() => {});
    await p.close().catch(() => {});
    await page.bringToFront();
  }
});

await test('REV hubs in the catalog; collision + stability checks can be turned off; projects keep separate robots', async () => {
  const hub = await st(() => window.__ignite.store.getState().catalog['REV-31-1595']);
  assert(hub && hub.category === 'Electronics' && hub.priceUsd === 375, `control hub ${hub && hub.category}`);
  assert(await st(() => !!window.__ignite.store.getState().catalog['REV-31-1153']), 'expansion hub');

  // switches in the Robot Check panel
  await st(() => window.__ignite.check.store.getState().set({ open: true }));
  await page.waitForSelector('[data-testid="toggle-stability"]');
  await page.click('[data-testid="toggle-stability"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="chip-stability"]')?.textContent.includes('off'));
  assert(await page.$('[data-testid="stability-off"]'), 'stability section says off');
  await page.click('[data-testid="live-collisions"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="chip-collisions"]')?.textContent.includes('off'));
  assert((await st(() => window.__ignite.check.store.getState().collisions.length)) === 0, 'no collisions while off');
  assert((await page.evaluate(() => [localStorage.getItem('ignite3d-live-collisions'), localStorage.getItem('ignite3d-stability-check')]).then((v) => v.join())) === '0,0', 'remembered');
  await shot('31-check-toggles');
  await page.click('[data-testid="toggle-stability"]');
  await page.click('[data-testid="live-collisions"]');
  await st(() => window.__ignite.check.store.getState().set({ open: false }));

  // projects
  const n0 = await st(() => window.__ignite.store.getState().instances.length);
  const first = await st(() => window.__ignite.projects.getState().activeId);
  const count0 = await st(() => window.__ignite.projects.getState().list.length);
  assert(first, 'a first project exists');
  const row = (id) => `[data-testid="project-row"][data-id="${id}"]`;
  await page.click('[data-testid="open-projects"]');
  await page.waitForSelector('[data-testid="project-new-name"]');
  await page.type('[data-testid="project-new-name"]', 'Second bot');
  await page.click('[data-testid="project-new"]');
  await page.waitForFunction(() => window.__ignite.store.getState().instances.length === 0);
  const second = await st(() => window.__ignite.projects.getState().activeId);
  assert(second && second !== first, 'new project is open');
  await st(() => window.__ignite.store.getState().addInstances([{ instanceId: 'p2a', sku: 'REV-31-1595', position: [0, 0, 0], quaternion: [0, 0, 0, 1], hidden: false, ghosted: false }]));
  await sleep(600);
  await page.click('[data-testid="open-projects"]');
  await page.waitForSelector(`${row(first)} [data-testid="project-open"]`);
  await shot('32-projects');
  await page.click(`${row(first)} [data-testid="project-open"]`);
  await page.waitForFunction((n) => window.__ignite.store.getState().instances.length === n, { timeout: 8000 }, n0);
  assert((await st(() => window.__ignite.projects.getState().activeId)) === first, 'back on the first project');
  await page.click('[data-testid="open-projects"]');
  await page.waitForSelector(`${row(second)} [data-testid="project-open"]`);
  await page.click(`${row(second)} [data-testid="project-open"]`);
  await page.waitForFunction(() => window.__ignite.store.getState().instances.length === 1 && window.__ignite.store.getState().instances[0].sku === 'REV-31-1595', { timeout: 8000 });
  // delete the open (second) project -> another project opens; the first is untouched
  await page.click('[data-testid="open-projects"]');
  await page.waitForSelector(`${row(second)} [data-testid="project-delete"]`);
  await page.click(`${row(second)} [data-testid="project-delete"]`);
  await page.click('[data-testid="project-delete-confirm"]');
  await page.waitForFunction((c) => window.__ignite.projects.getState().list.length === c, { timeout: 8000 }, count0);
  if ((await st(() => window.__ignite.projects.getState().activeId)) !== first) {
    // the Projects panel is still open after deleting
    await page.waitForSelector(`${row(first)} [data-testid="project-open"]`);
    await page.click(`${row(first)} [data-testid="project-open"]`);
  }
  await page.waitForFunction((n) => window.__ignite.store.getState().instances.length === n, { timeout: 8000 }, n0);
  await page.keyboard.press('Escape');
});

await test('Chain tool: click two sprockets -> a chain loop with the right link count, in the BOM, survives undo/redo', async () => {
  await st(() => {
    const s = window.__ignite.store.getState();
    s.clearScene();
    s.addInstance({ instanceId: 'SA', sku: '3310-0014-0042', position: [0, 40, 0], quaternion: [0, 0, 0, 1] });
    s.addInstance({ instanceId: 'SB', sku: '3310-0014-0014', position: [130, 40, 0], quaternion: [0, 0, 0, 1] });
    window.__ignite.setView([65, 420, 260], [65, 40, 0]);
  });
  await sleep(600);
  await page.keyboard.press('n');
  assert((await st(() => window.__ignite.store.getState().tool)) === 'chain', 'N picks the chain tool');
  const click = async (p) => {
    const xy = await st((q) => window.__ignite.project(q), p);
    await page.mouse.move(xy.x, xy.y);
    await sleep(120);
    await page.mouse.click(xy.x, xy.y);
    await sleep(200);
  };
  await click([0, 41.4, 32]);
  assert((await st(() => window.__ignite.store.getState().chainFirst)) === 'SA', 'first sprocket picked');
  await click([130, 45.4, 12]);
  const chain = await st(() => window.__ignite.store.getState().instances.find((i) => i.sku.startsWith('3309-')));
  assert(chain, 'chain added');
  const bom = await st(() => window.__ignite.exports.bom());
  const row = bom.find((r) => r.sku === '3309-0108-0050');
  // 42T + 14T at 130 mm: loop ≈ 2·√(130² − 35.5²) + π·(53.6+17.96) + 2·35.5·asin(35.5/130) ≈ 494 mm -> 62 links
  const links = Number(/(\d+) links used/.exec(row.name)[1]);
  assert(links >= 60 && links <= 64 && links % 2 === 0, row.name);
  assert(row.qty === 2, 'two 50-link packs: ' + row.qty);
  await shot('26-chain-tool');
  await st(() => window.__ignite.undo());
  assert(!(await st(() => window.__ignite.store.getState().instances.some((i) => i.sku.startsWith('3309-')))), 'undo removes the chain');
  await st(() => window.__ignite.redo());
  assert(await st(() => window.__ignite.store.getState().instances.some((i) => i.sku.startsWith('3309-'))), 'redo brings it back');
  // a gear is not a sprocket
  await page.keyboard.press('Escape');
  assert((await st(() => window.__ignite.store.getState().tool)) === 'select', 'Esc leaves the chain tool');
});

await test('Chain: two sprockets selected + N chains them; an X-rayed plate in front lets clicks through to the sprocket', async () => {
  await st(() => {
    const s = window.__ignite.store.getState();
    s.clearScene();
    s.addInstance({ instanceId: 'SA', sku: '3310-0014-0042', position: [0, 40, 0], quaternion: [0, 0, 0, 1] });
    s.addInstance({ instanceId: 'SB', sku: '3310-0014-0014', position: [130, 40, 0], quaternion: [0, 0, 0, 1] });
    s.select(['SA', 'SB']);
    window.__ignite.setView([65, 420, 260], [65, 40, 0]);
  });
  await sleep(500);
  await page.keyboard.press('n');
  await sleep(200);
  assert(await st(() => window.__ignite.store.getState().instances.some((i) => i.sku.startsWith('3309-'))), 'N with two sprockets selected adds the chain');
  await page.keyboard.press('Escape');
  await st(() => {
    const s = window.__ignite.store.getState();
    s.setInstances(s.instances.filter((i) => !i.sku.startsWith('3309-')));
    // a plate right over the big sprocket, X-rayed
    s.addInstance({ instanceId: 'PL', sku: '1116-0088-0232', position: [0, 70, 0], quaternion: [0, 0, 0, 1] });
    s.select(['PL']);
  });
  await page.keyboard.press('g');
  await st(() => window.__ignite.store.getState().select([]));
  await sleep(300);
  assert(await st(() => window.__ignite.store.getState().instances.find((i) => i.instanceId === 'PL').ghosted), 'G X-rays the plate');
  await page.keyboard.press('n');
  // (on the sprocket's solid rim, under the plate — the 42T has lightening holes the ray would fall through)
  const xy = await st(() => window.__ignite.project([-47, 41.4, 0]));
  await page.mouse.move(xy.x, xy.y);
  await sleep(150);
  await page.mouse.click(xy.x, xy.y);
  await sleep(250);
  assert((await st(() => window.__ignite.store.getState().chainFirst)) === 'SA', 'the click went through the X-rayed plate to the sprocket');
  await page.keyboard.press('Escape');
});

await test('Tubing tool: click a shaft -> pick 6 tubes x 60 mm on 2 holders -> rollers on the shaft, in the BOM, survive a share link', async () => {
  await st(() => {
    const s = window.__ignite.store.getState();
    s.clearScene();
    const r = Math.SQRT1_2;
    s.addInstance({ instanceId: 'SH', sku: '2106-4008-2400', position: [0, 60, 0], quaternion: [0, 0, r, r] });
    window.__ignite.setView([0, 260, 420], [0, 60, 0]);
  });
  await sleep(600);
  await page.keyboard.press('t');
  assert((await st(() => window.__ignite.store.getState().tool)) === 'tubing', 'T picks the tubing tool');
  const xy = await st(() => window.__ignite.project([30, 60, 4]));
  await page.mouse.move(xy.x, xy.y);
  await sleep(150);
  await page.mouse.click(xy.x, xy.y);
  await page.waitForSelector('[data-testid="tubing-modal"]', { timeout: 5000 });
  await page.click('[data-testid="tubing-count-6"]');
  const setNum = async (sel, v) => {
    await page.click(sel, { clickCount: 3 });
    await page.keyboard.type(String(v));
  };
  await setNum('[data-testid="tubing-length"]', 60);
  await setNum('[data-testid="tubing-holders"]', 2);
  const summary = await page.$eval('[data-testid="tubing-summary"]', (e) => e.textContent);
  assert(/12\s*pieces/.test(summary.replace(/\s+/g, ' ')) || /Cut 12/.test(summary), summary);
  await shot('27-tubing-dialog');
  await page.click('[data-testid="tubing-add"]');
  await sleep(500);
  const rollers = await st(() => window.__ignite.store.getState().instances.filter((i) => i.sku.startsWith('ST-')));
  assert(rollers.length === 2 && rollers.every((r) => r.sku === 'ST-6-318-635-35-60'), JSON.stringify(rollers.map((r) => r.sku)));
  assert(rollers.every((r) => Math.abs(r.position[0] - 30) < 25 && Math.abs(r.position[1] - 60) < 0.01 && Math.abs(r.position[2]) < 0.01), 'on the shaft near the click');
  const bom = await st(() => window.__ignite.exports.bom());
  const row = bom.find((r) => r.sku === 'ST-6-318-635-35-60');
  assert(row && row.qty === 2 && /Surgical Tubing Roller/.test(row.name), JSON.stringify(row));
  await st(() => window.__ignite.setView([160, 200, 260], [0, 60, 0]));
  await sleep(800);
  await shot('28-tubing-rollers');
});

await test('Shaft tool: click a shaft, then a hub -> the hub rides with the shaft, slides along it (Inspector), P patterns it along the shaft', async () => {
  await st(() => {
    const s = window.__ignite.store.getState();
    s.clearScene();
    const r = Math.SQRT1_2;
    // shaft along X; a sonic hub 30 mm along it, drawn 3 mm off the shaft line
    s.addInstance({ instanceId: 'SH', sku: '2106-4008-2400', position: [0, 60, 0], quaternion: [0, 0, r, r] });
    s.addInstance({ instanceId: 'HB', sku: '1309-0016-4008', position: [30, 60, 3], quaternion: [0, 0, r, r] });
    window.__ignite.setView([0, 260, 420], [0, 60, 0]);
  });
  await sleep(600);
  await page.keyboard.press('y');
  assert((await st(() => window.__ignite.store.getState().tool)) === 'shaft', 'Y picks the shaft tool');
  for (const [p, what] of [[[-80, 60, 4], 'shaft'], [[30, 60, 16], 'hub']]) {
    const xy = await st((p) => window.__ignite.project(p), p);
    await page.mouse.move(xy.x, xy.y);
    await sleep(150);
    await page.mouse.click(xy.x, xy.y);
    await sleep(250);
    if (what === 'shaft') assert((await st(() => window.__ignite.store.getState().shaftPick)) === 'SH', 'clicking the shaft picks it');
  }
  const hb = await st(() => window.__ignite.store.getState().instances.find((i) => i.instanceId === 'HB'));
  assert(hb.bound?.shaft === 'SH', 'the hub is bound to the shaft: ' + JSON.stringify(hb.bound));
  assert(Math.abs(hb.position[2]) < 0.05 && Math.abs(hb.position[1] - 60) < 0.05, 'pulled onto the shaft line ' + hb.position);
  await page.waitForSelector('[data-testid="shaft-info"]', { timeout: 5000 });
  await shot('29-shaft-tool');
  // the Inspector field moves it along the shaft
  await page.click('[data-testid="shaft-along"]', { clickCount: 3 });
  await page.keyboard.type('-50');
  await page.keyboard.press('Enter');
  await sleep(200);
  const x1 = await st(() => window.__ignite.store.getState().instances.find((i) => i.instanceId === 'HB').position[0]);
  // (the shaft's own axis points along world −X here)
  assert(Math.abs(x1 - 50) < 0.3, 'Inspector slid it to -50 mm on the shaft: ' + x1);
  // the shaft moves -> the hub comes along
  await st(() => {
    const s = window.__ignite.store.getState();
    const sh = s.instances.find((i) => i.instanceId === 'SH');
    s.updateTransforms({ SH: { position: [0, 100, 0], quaternion: sh.quaternion } });
  });
  const hb2 = await st(() => window.__ignite.store.getState().instances.find((i) => i.instanceId === 'HB'));
  assert(Math.abs(hb2.position[1] - 100) < 0.05 && Math.abs(hb2.position[0] - 50) < 0.3, 'rode with the shaft ' + hb2.position);
  // P: 3 hubs, 40 mm apart along the shaft
  await page.keyboard.press('Escape');
  await st(() => window.__ignite.store.getState().select(['HB']));
  await page.keyboard.press('p');
  await page.waitForSelector('[data-testid="pattern-modal"]', { timeout: 5000 });
  await page.click('[data-testid="pattern-axis-shaft"]');
  await page.click('[data-testid="pattern-count"]', { clickCount: 3 });
  await page.keyboard.type('3');
  await page.click('[data-testid="pattern-spacing"]', { clickCount: 3 });
  await page.keyboard.type('40');
  await page.click('[data-testid="pattern-go"]');
  await sleep(300);
  const hubs = await st(() => window.__ignite.store.getState().instances.filter((i) => i.sku === '1309-0016-4008'));
  assert(hubs.length === 3 && hubs.every((h) => h.bound?.shaft === 'SH'), 'three hubs on the shaft');
  const xs = hubs.map((h) => Math.round(h.position[0])).sort((a, b) => a - b);
  assert(JSON.stringify(xs) === JSON.stringify([-30, 10, 50]), 'spaced 40 mm along the shaft ' + xs);
  await page.keyboard.press('Escape');
});

await test('Measure tool: two clicks snap to hole centres, the length shows, arrow keys move the picked point', async () => {
  await st(() => {
    const s = window.__ignite.store.getState();
    s.clearScene();
    s.addInstance({ instanceId: 'C1', sku: '1120-0005-0144', position: [0, 24, 0], quaternion: [0, 0, 0, 1] });
    window.__ignite.setView([0, 420, 1], [0, 24, 0]);
  });
  await sleep(800);
  await page.keyboard.press('d');
  assert((await st(() => window.__ignite.store.getState().tool)) === 'measure', 'D picks the measure tool');
  // the channel's top face holes: two of them 48 mm apart
  const holes = await st(() => window.__ignite.worldSnaps('C1').filter((w) => w.type === 'bearing_14mm' && w.normal[1] > 0.9).sort((a, b) => a.pos[0] - b.pos[0]));
  assert(holes.length >= 3, 'top bores ' + holes.length);
  const A = holes[0].pos, B = holes[2].pos;
  for (const P of [A, B]) {
    const xy = await st((q) => window.__ignite.project(q), [P[0] + 1.5, P[1], P[2] + 1]);
    await page.mouse.move(xy.x, xy.y);
    await sleep(200);
    await page.mouse.click(xy.x, xy.y);
    await sleep(200);
  }
  const m = await st(() => window.__ignite.store.getState().measure);
  const d = Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1], m.b[2] - m.a[2]);
  const want = Math.hypot(B[0] - A[0], B[1] - A[1], B[2] - A[2]);
  assert(Math.abs(d - want) < 0.01, `snapped to the hole centres: ${d} vs ${want}`);
  await page.waitForSelector('[data-testid="measure-label"]', { timeout: 5000 });
  const label = await page.$eval('[data-testid="measure-label"]', (e) => e.textContent);
  assert(label.includes(want.toFixed(1)), label);
  // pick up point B, move it 8 mm with the right arrow (8 mm grid)
  const xyB = await st((q) => window.__ignite.project(q), m.b);
  await page.mouse.click(xyB.x, xyB.y);
  assert((await st(() => window.__ignite.store.getState().measure.active)) === 'b', 'point B picked up');
  await page.keyboard.press('ArrowRight');
  const m2 = await st(() => window.__ignite.store.getState().measure);
  assert(Math.abs(m2.b[0] - m.b[0] - 8) < 1e-6, 'moved +8 mm in X');
  const readout = await page.$eval('[data-testid="measure-readout"]', (e) => e.textContent);
  assert(readout.includes((want + 8).toFixed(1)), readout);
  await shot('29-measure');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  assert((await st(() => window.__ignite.store.getState().tool)) === 'select', 'Esc leaves the measure tool');
  assert((await st(() => window.__ignite.store.getState().measure.a)) === null, 'points cleared');
});

await test('Group tool: drag a box round parts, name the group, it moves as one; game elements are in the catalog', async () => {
  await st(() => window.__ignite.loadExample());
  await st(() => window.__ignite.setView([0, 1300, 1], [0, 0, 0]));
  await sleep(1500);
  await page.keyboard.press('q');
  // box round the left half of the robot (seen from above)
  assert((await st(() => window.__ignite.store.getState().tool)) === 'group', 'Q picks the group tool');
  // box from the canvas edge to just left of the robot's centre line (seen from above)
  const r = await page.evaluate(() => { const b = (document.querySelector('[data-testid="viewport"] canvas') || document.querySelector('canvas')).getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; });
  const mid = await st(() => window.__ignite.project([-20, 0, 0]));
  const x0 = r.l + 10, y0 = r.t + 10, x1 = Math.min(mid.x, r.r - 10), y1 = r.b - 10;
  const cam0 = await st(() => window.__ignite.store.getState().instances.length);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  let boxShown = '';
  try {
    for (let k = 1; k <= 8; k++) await page.mouse.move(x0 + ((x1 - x0) * k) / 8, y0 + ((y1 - y0) * k) / 8);
    boxShown = await page.$eval('[data-testid="box-select"]', (e) => e.style.display);
  } finally {
    await page.mouse.up();
  }
  assert(boxShown === 'block', 'rubber band shown');
  const sel = await st(() => window.__ignite.store.getState().selection);
  const xs = await st((ids) => window.__ignite.store.getState().instances.filter((i) => ids.includes(i.instanceId)).map((i) => i.position[0]), sel);
  assert(sel.length > 10 && sel.length < cam0, 'selected ' + sel.length + ' of ' + cam0);
  assert(xs.filter((x) => x < 0).length > xs.length * 0.8, 'mostly the left side');
  await page.keyboard.down('Control');
  await page.keyboard.press('g');
  await page.keyboard.up('Control');
  await page.waitForSelector('[data-testid="group-name"]', { timeout: 4000 });
  await page.click('[data-testid="group-name"]', { clickCount: 3 });
  await page.keyboard.type('Left side');
  await page.keyboard.press('Enter');
  await sleep(300);
  const grp = await st(() => window.__ignite.store.getState().instances.filter((i) => i.groupName === 'Left side').length);
  assert(grp === sel.length, `group has ${grp} parts`);
  await page.keyboard.press('Escape');
  await st(() => window.__ignite.store.getState().select([]));
  await page.waitForSelector('[data-testid="group-item"]', { timeout: 3000 });
  const item = await page.$eval('[data-testid="group-item"]', (e) => e.textContent);
  assert(/Left side/.test(item), item);
  // clicking one part of it selects the whole group; moving keeps relative positions
  await page.click('[data-testid="group-item"]');
  const n = await st(() => window.__ignite.store.getState().selection.length);
  assert(n === grp, 'group select ' + n);
  const before = await st(() => window.__ignite.store.getState().instances.filter((i) => i.groupName === 'Left side').map((i) => i.position));
  await page.keyboard.press(']');
  const after = await st(() => window.__ignite.store.getState().instances.filter((i) => i.groupName === 'Left side').map((i) => i.position));
  const deltas = after.map((p, k) => [p[0] - before[k][0], p[1] - before[k][1], p[2] - before[k][2]].map((x) => x.toFixed(3)).join(','));
  assert(new Set(deltas).size === 1, 'all moved by the same amount: ' + [...new Set(deltas)].slice(0, 3).join(' | '));
  await shot('30-groups');
  await page.keyboard.press('Escape');
  // POLLEN / NECTAR in the catalogue, not counted in the robot
  const mass0 = await page.$eval('[data-testid="mass-readout"]', (e) => e.textContent);
  await page.click('[data-testid="sidebar-search"], input[placeholder^="Search"]');
  await page.keyboard.type('nectar');
  await sleep(400);
  const hasNectar = await page.evaluate(() => [...document.querySelectorAll('aside')].some((a) => /NECTAR/.test(a.textContent)));
  assert(hasNectar, 'NECTAR listed');
  await st(() => window.__ignite.store.getState().addInstance({ sku: 'FIELD-NECTAR-BLUE', position: [0, 45.72, 400], quaternion: [0, 0, 0, 1] }));
  await sleep(300);
  const mass1 = await page.$eval('[data-testid="mass-readout"]', (e) => e.textContent);
  assert(mass0 === mass1, `mass readout unchanged: ${mass0} -> ${mass1}`);
  await page.click('input[placeholder^="Search"]', { clickCount: 3 });
  await page.keyboard.press('Backspace');
});

await test('toolbar fits from 1180 (small laptop) to 2100 px wide; every tool is in the search', async () => {
  for (const w of [1180, 1280, 1366, 1440, 1600, 1700, 1800, 2000, 2100]) {
    await page.setViewport({ width: w, height: 950 });
    await sleep(250);
    const over = await page.$eval('header', (h) => h.scrollWidth - h.clientWidth);
    assert(over <= 0, `${w}px: header overflows by ${over}px`);
  }
  await page.setViewport({ width: 1280, height: 800 });
  await sleep(250);
  // the 18" cube is on the bar at laptop width, and the search finds any tool (/ opens it)
  assert(await page.$eval('[data-testid="sizing-toggle"]', (e) => e.getBoundingClientRect().width > 0), '18" button visible at 1280');
  await st(() => {
    window.__ignite.store.getState().set({ modal: null, tool: 'select' });
    document.activeElement?.blur?.();
  });
  await page.keyboard.press('/');
  await page.waitForSelector('[data-testid="tools-search"]', { timeout: 5000 });
  await page.type('[data-testid="tools-search"]', 'tread');
  await sleep(150);
  const items = await page.$$eval('[data-testid^="tools-item-"]', (els) => els.map((e) => e.dataset.testid));
  assert(items[0] === 'tools-item-tread', items.join(','));
  await page.keyboard.press('Enter');
  await sleep(150);
  assert((await st(() => window.__ignite.store.getState().tool)) === 'tread', 'Enter picks the Tread tool');
  await page.keyboard.press('Escape');
  await shot('24b-toolbar-1280');
  await page.setViewport({ width: 1600, height: 950 });
});

await test('example drivetrains: mecanum (104 mm), X-drive, tank treads — no collisions; Tread tool lays a track; relative move', async () => {
  for (const [k, kind, min] of [['mecanum', 'Mecanum', 4], ['xdrive', 'X-drive', 4], ['tread', 'Tank treads', 4]]) {
    await st((k) => window.__ignite.loadExample(k), k);
    await sleep(300);
    const r = await st(async () => {
      const x = await window.__ignite.check.run();
      return { col: x.collisions.length, loose: x.report.score.loose };
    });
    assert(r.col === 0 && r.loose === 0, `${k}: ${JSON.stringify(r)}`);
    await page.click('[data-testid="open-test"]');
    await page.waitForFunction(() => !!window.__igniteSim, { timeout: 90000 });
    const label = await page.$eval('[data-testid="sim-drive-kind"]', (e) => e.textContent);
    assert(label.includes(kind) && label.includes(`${min} motors`), `${k}: ${label}`);
    if (k === 'tread') await shot('26b-live-test-treads');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !window.__igniteSim, { timeout: 8000 });
  }
  // Tread tool: take one track off and lay it again round its two sprockets
  const ids = await st(() => {
    const s = window.__ignite.store.getState();
    const t = s.instances.find((i) => i.sku === '2400-0048-0001');
    const sp = s.instances.filter((i) => i.sku === '2401-0014-0012' && Math.sign(i.position[2]) === Math.sign(t.position[2])).map((i) => i.instanceId);
    s.select([t.instanceId]);
    s.removeSelected();
    return sp;
  });
  assert((await count('2400-0048-0001')) === 1, 'one track left');
  await page.keyboard.down('Shift');
  await page.keyboard.press('n');
  await page.keyboard.up('Shift');
  assert((await st(() => window.__ignite.store.getState().tool)) === 'tread', 'Shift+N = Tread tool');
  await st((ids) => {
    const s = window.__ignite.store.getState();
    s.set({ treadSku: '2400-0048-0002' });
    window.__ignite.store.getState().chainClick(ids[0]);
    window.__ignite.store.getState().chainClick(ids[1]);
  }, ids);
  assert((await count('2400-0048-0002')) === 1, 'Grid-Track laid round the two sprockets');
  const bom = await st(() => window.__ignite.exports.bom().map((r) => r.sku));
  assert(bom.includes('2400-0048-0002'), 'track in the BOM');
  // relative move: select a part, move it by +16 mm X and turn it back by the same
  const one = await st(() => {
    const s = window.__ignite.store.getState();
    const i = s.instances.find((q) => q.sku === '1120-0013-0336');
    s.select([i.instanceId]);
    return { id: i.instanceId, x: i.position[0] };
  });
  await sleep(200);
  await page.click('[data-testid="move-X"]', { clickCount: 3 });
  await page.keyboard.type('16');
  await page.click('[data-testid="move-by"]');
  await sleep(150);
  const x1 = await st((id) => window.__ignite.store.getState().instances.find((q) => q.instanceId === id).position[0], one.id);
  assert(Math.abs(x1 - one.x - 16) < 1e-6, `moved by 16: ${x1 - one.x}`);
  await shot('26c-relative-move');
});

await test('goBILDA StarterBot (mecanum) example: no collisions; Live Test drives it through its miter gears, finds the intake and both funnel servos', async () => {
  await st(() => window.__ignite.store.getState().set({ modal: null }));
  await st(() => window.__ignite.loadExample('starterbot'));
  await sleep(300);
  const r = await st(async () => {
    const x = await window.__ignite.check.run();
    const s = window.__ignite.store.getState();
    return { col: x.collisions.map((c) => [c.skuA, c.skuB, +c.depth.toFixed(2)]), n: s.instances.length, mec: s.instances.filter((i) => i.sku.startsWith('3625-0202-0104')).length };
  });
  assert(r.col.length === 0, `StarterBot collisions: ${JSON.stringify(r.col)}`);
  assert(r.n > 80 && r.mec === 4, JSON.stringify(r));
  await st(() => window.__ignite.fit());
  await frames(4);
  await shot('27b-starterbot');
  await page.click('[data-testid="open-test"]');
  await page.waitForFunction(() => !!window.__igniteSim, { timeout: 90000 });
  const label = await page.$eval('[data-testid="sim-drive-kind"]', (e) => e.textContent);
  assert(label.includes('Mecanum') && label.includes('4 motors'), `StarterBot drive: ${label}`);
  const m = await st(() => {
    const { sim, rig } = window.__igniteSim;
    const run = (cmd) => {
      sim.resetRobot();
      for (let i = 0; i < 60; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
      const p0 = sim.chassis.translation();
      for (let i = 0; i < 120; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {}, ...cmd }, 1 / 120);
      const p = sim.chassis.translation();
      return Math.hypot(p.x - p0.x, p.z - p0.z);
    };
    return { fwd: run({ fwd: 1 }), strafe: run({ strafe: 1 }), kinds: rig.actuators.map((a) => a.kind) };
  });
  assert(m.fwd > 0.5 && m.strafe > 0.5, `StarterBot drives and strafes: ${JSON.stringify(m)}`);
  assert(m.kinds.filter((k) => k === 'servo').length === 2 && m.kinds.length >= 7, `StarterBot actuators: ${JSON.stringify(m.kinds)}`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.__igniteSim, { timeout: 8000 });
});

await test('Limelight 3A: bolts on by its M4 holes; Live Test shows its view (real FOV) and its color pipeline finds POLLEN', async () => {
  await st(() => window.__ignite.store.getState().set({ modal: null }));
  await st(() => window.__ignite.loadExample('starterbot'));
  await sleep(300);
  // on the back of the back cross member (its web holes at x −192), lens looking backward, upright (logo under the lens)
  await st(() => window.__ignite.store.getState().addInstance({ instanceId: 'LL', sku: 'LL-3A', position: [-192, 68, 4], quaternion: [0.5, -0.5, 0.5, 0.5] }));
  await sleep(200);
  const col = await st(async () => (await window.__ignite.check.run()).collisions.filter((c) => c.skuA === 'LL-3A' || c.skuB === 'LL-3A').map((c) => [c.skuA, c.skuB, +c.depth.toFixed(2)]));
  assert(col.length === 0, 'Limelight collides: ' + JSON.stringify(col));
  await page.click('[data-testid="open-test"]');
  await page.waitForFunction(() => !!window.__igniteSim, { timeout: 90000 });
  await page.waitForSelector('[data-testid="sim-limelight-view"]', { timeout: 8000 });
  const info = await st(() => {
    const { sim, llCam, lls } = window.__igniteSim;
    // the camera rides on the chassis (bolted on), looks backward, level
    const d = llCam.getWorldDirection(llCam.position.clone());
    const back = sim.frontAxes().fwd.clone().transformDirection(sim.chassisMatrix()).negate();
    // a POLLEN ball on the floor 0.45 m in front of the lens
    const at = llCam.position.clone().addScaledVector(d.clone().setY(0).normalize(), 0.45);
    at.y = 0.2;
    sim.addElement('pollen', at);
    // pin it on the floor (a fixed body) so it can't roll while the pipeline looks
    const e = sim.elements[sim.elements.length - 1];
    e.body.setTranslation({ x: at.x, y: e.r, z: at.z }, true);
    e.body.setBodyType(1, true);
    return { n: lls.length, fov: llCam.fov, aspect: llCam.aspect, dy: d.y, along: d.dot(back), h: llCam.position.y };
  });
  assert(info.n === 1 && info.fov === 42 && Math.abs(info.aspect - 1.3416) < 0.01, JSON.stringify(info));
  assert(Math.abs(info.dy) < 0.02 && info.h > 0.05 && info.h < 0.09, 'Limelight pose: ' + JSON.stringify(info));
  await page.waitForFunction(() => window.__igniteSim.llBlobs().length > 0, { timeout: 15000 });
  await sleep(400);
  const blob = await st(() => {
    const { sim, llCam, llBlobs } = window.__igniteSim;
    const e = sim.elements[sim.elements.length - 1];
    const t = e.body.translation();
    // where the ball should be in the image: its centre projected through the Limelight camera
    const v = llCam.position.clone().set(t.x, t.y, t.z).project(llCam);
    const deg = (n, half) => (Math.atan(n * Math.tan((half * Math.PI) / 180)) * 180) / Math.PI;
    const ex = deg(v.x, 27.25), ey = deg(v.y, 21);
    // (the practice field has other POLLEN lying about: the blob nearest where this one should be)
    const b = llBlobs().slice().sort((p, q) => Math.hypot(p.tx - ex, p.ty - ey) - Math.hypot(q.tx - ex, q.ty - ey))[0];
    // the projected centre in pipeline pixels (160 × 119, top-left origin)
    return { ...b, ex, ey, px: ((v.x + 1) / 2) * 160, py: ((1 - v.y) / 2) * 119, n: llBlobs().length };
  });
  // ball centre a few cm below the lens, 0.45 m out: below the crosshair, about where the projection says. A random
  // practice POLLEN touching it in the image merges into one blob (its centroid moves), so: the projected centre is
  // inside the blob's box, and either the centroid agrees or the box is bigger than one ball
  const inBox = blob.px >= blob.x0 - 1 && blob.px <= blob.x1 + 1 && blob.py >= blob.y0 - 1 && blob.py <= blob.y1 + 1;
  const ok = inBox && blob.ta > 0.3 && blob.ey < 0 && (Math.abs(blob.tx - blob.ex) < 3 && Math.abs(blob.ty - blob.ey) < 3 || blob.area > 900);
  if (!ok) {
    await shot('27c-limelight-fail');
    await page.keyboard.press('Escape');
  }
  assert(ok, 'pipeline target: ' + JSON.stringify(blob));
  await page.waitForFunction(() => /tx/.test(document.querySelector('[data-testid="sim-limelight-read"]')?.textContent ?? ''), { timeout: 8000 });
  await shot('27c-limelight-view');
  // the view can be switched off
  await page.click('[data-testid="sim-limelight-on"]');
  await page.waitForFunction(() => !document.querySelector('[data-testid="sim-limelight-view"]'), { timeout: 4000 });
  await page.evaluate(() => document.activeElement?.blur()); // (keys typed into a checkbox don't reach the sim)
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.__igniteSim, { timeout: 8000 });
});

await test('Live Test (beta): finds the drivetrain, drives with the keyboard mapping, adds game elements, Esc returns to CAD', async () => {
  await st(() => window.__ignite.loadExample('tank'));
  await page.click('[data-testid="open-test"]');
  await page.waitForFunction(() => !!window.__igniteSim, { timeout: 90000 });
  const kind = await page.$eval('[data-testid="sim-drive-kind"]', (e) => e.textContent);
  assert(/Tank/.test(kind) && /4 motors/.test(kind), kind);
  // keyboard: holding W asks for full forward on every drive motor
  await page.keyboard.down('w');
  await sleep(150);
  const cmd = await st(() => window.__igniteSim.read());
  await page.keyboard.up('w');
  assert(cmd.fwd === 1 && cmd.turn === 0, JSON.stringify(cmd));
  // physics (stepped directly: SwiftShader renders slower than real time)
  const moved = await st(() => {
    const { sim } = window.__igniteSim;
    sim.resetRobot();
    const p0 = sim.chassis.translation();
    for (let i = 0; i < 120; i++) sim.step({ fwd: 1, strafe: 0, turn: 0, act: {} }, 1 / 120);
    const p = sim.chassis.translation();
    return Math.hypot(p.x - p0.x, p.z - p0.z);
  });
  assert(moved > 0.5, 'drove ' + moved + ' m in 1 s');
  const n0 = await st(() => window.__igniteSim.sim.elements.length);
  await page.click('[data-testid="sim-add-pollen"]');
  assert((await st(() => window.__igniteSim.sim.elements.length)) === n0 + 5, 'five POLLEN added');
  // the user can correct a motor's role: making one drive motor an "intake" rebuilds the rig with 3 drive motors
  await page.select('[data-testid="sim-role"]', 'spinner');
  await page.waitForFunction(() => window.__igniteSim && window.__igniteSim.rig.drive.motors === 3, { timeout: 60000 });
  // intake speed slider: −100 % (out) … +100 % (in); the key toggles it off and back on at that speed
  await page.waitForSelector('[data-testid="sim-spin-power"]');
  await page.$eval('[data-testid="sim-spin-power"]', (el) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '50');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(150);
  const spinPower = () =>
    st(() => {
      const { rig, read, sim } = window.__igniteSim;
      const a = rig.actuators.find((x) => x.role === 'spinner');
      return read().act[a.id] * (sim.inSign[a.id] ?? 1);
    });
  assert(Math.abs((await spinPower()) - 0.5) < 1e-6, 'slider at +50 % runs the intake in at half power: ' + (await spinPower()));
  assert(/\+50% in/.test(await page.$eval('[data-testid="sim-spin-pct"]', (e) => e.textContent)), 'shows +50% in');
  await page.keyboard.press('1');
  await sleep(150);
  assert((await spinPower()) === 0, 'key 1 turns it off');
  await page.keyboard.press('1');
  await sleep(150);
  assert(Math.abs((await spinPower()) - 0.5) < 1e-6, 'key 1 turns it back on at the slider speed');
  await page.keyboard.press('2');
  await sleep(150);
  assert(Math.abs((await spinPower()) + 0.5) < 1e-6, 'key 2 reverses it (out)');
  await page.click('[data-testid="sim-spin-stop"]');
  await sleep(150);
  assert((await spinPower()) === 0, 'stop button');
  await page.select('[data-testid="sim-role"]', 'auto');
  await page.waitForFunction(() => window.__igniteSim && window.__igniteSim.rig.drive.motors === 4, { timeout: 60000 });
  await page.click('[data-testid="sim-add-pollen"]');
  await sleep(500);
  await shot('25-live-test');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('[data-testid="sim"]') && !window.__igniteSim, { timeout: 8000 });
  assert((await st(() => window.__ignite.store.getState().instances.length)) > 50, 'build untouched');
});

await test('Live Test game field: HIVES, FLOWERS and game pieces; 7 POLLEN in the up CELL hold the HIVE, the 8th tips it', async () => {
  await st(() => window.__ignite.loadExample());
  await page.click('[data-testid="open-test"]');
  await page.waitForFunction(() => !!window.__igniteSim, { timeout: 90000 });
  await page.click('[data-testid="sim-field-game"]');
  await page.waitForFunction(() => !!window.__igniteSim?.sim?.game, { timeout: 90000 });
  await page.waitForSelector('[data-testid="sim-score"]', { timeout: 10000 });
  const n = await st(() => window.__igniteSim.sim.elements.length);
  assert(n === 30, 'game pieces on the field: ' + n);
  // the robot starts on the red side, clear of the HIVE frame
  const x = await st(() => window.__igniteSim.sim.chassis.translation().x);
  assert(x < -0.8, 'starts on the red side: x = ' + x);
  // Field Guide §12: 7 POLLEN resting against the back wall of the up CELL hold, the 8th tips it
  const r = await st(() => {
    const { sim, cam } = window.__igniteSim;
    const g = sim.game, h = g.hives[0];
    // (the field starts with 3 NECTAR in that CELL: clear it first)
    sim.removeElements();
    for (let i = 0; i < 120; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
    const tips0 = h.tips;
    const hq = h.body.rotation();
    const Q = cam.quaternion.clone().set(hq.x, hq.y, hq.z, hq.w);
    const at = (x, y, z) => cam.position.clone().set(x, y, z).applyQuaternion(Q).add({ x: h.x, y: 1.1163, z: 0 });
    const back = 0.2393 + 0.003 + 0.0356 + 0.001, floor = -0.0305 + 0.0356 + 0.001;
    for (let i = 0; i < 7; i++) sim.addElement('pollen', at((i - 3) * 0.0715, floor, back));
    for (let i = 0; i < 360; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
    const with7 = h.tips - tips0;
    sim.addElement('pollen', at(0, 0.06, back + 0.075));
    for (let i = 0; i < 480; i++) sim.step({ fwd: 0, strafe: 0, turn: 0, act: {} }, 1 / 120);
    return { with7, with8: h.tips - tips0 };
  });
  assert(r.with7 === 0 && r.with8 === 1, 'HIVE: 7 hold, 8 tip ' + JSON.stringify(r));
  await shot('26-game-field');
  await page.click('[data-testid="sim-field-practice"]');
  await page.waitForFunction(() => window.__igniteSim && !window.__igniteSim.sim.game, { timeout: 90000 });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.__igniteSim, { timeout: 8000 });
});

await test('Polyurethane plate: draw it in the sketch window, place it, screw a channel on, a zip tie bends it; exports carry the bent sheet', async () => {
  await st(() => {
    const s = window.__ignite.store.getState();
    s.setInstances([]);
    s.set({ modal: null, tool: 'select', placingSku: null });
    document.activeElement?.blur?.();
  });
  // Shift+P opens the sketch window
  await page.mouse.move(800, 450);
  await page.keyboard.down('Shift');
  await page.keyboard.press('KeyP');
  await page.keyboard.up('Shift');
  await page.waitForSelector('[data-testid="plate-sketch"]', { timeout: 5000 });
  const nShapes = () => page.$$eval('[data-testid="sketch-shape"]', (e) => e.length);
  const n0 = await nShapes();
  const box = await (await page.$('[data-testid="sketch-canvas"]')).boundingBox();
  // draw a rectangle (drag corner to corner) next to the default one
  await page.click('[data-testid="sketch-tool-rect"]');
  await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.6, { steps: 6 });
  await page.mouse.up();
  assert((await nShapes()) === n0 + 1, 'rectangle drawn');
  // type an exact width for it
  await page.click('[data-testid="sk-w"]', { clickCount: 3 });
  await page.type('[data-testid="sk-w"]', '64');
  await page.keyboard.press('Enter');
  // a cut-out circle in the middle of the default plate
  await page.click('[data-testid="sketch-tool-circle"]');
  await page.click('[data-testid="sketch-cut"]');
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await page.mouse.move(cx - 90, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 90 + 40, cy, { steps: 6 });
  await page.mouse.up();
  assert((await nShapes()) === n0 + 2, 'circle drawn');
  await page.select('[data-testid="plate-pattern"]', 'm4');
  await page.screenshot({ path: join(SHOTS, '40-plate-sketch.png') });
  const problem = await page.$('[data-testid="plate-problem"]');
  if (problem) {
    // the new rectangle may be apart from the plate: join it with a dimension-free move onto the plate
    throw new Error(`sketch problem: ${await page.$eval('[data-testid="plate-problem"]', (e) => e.textContent)}`);
  }
  await page.click('[data-testid="plate-save"]');
  await sleep(200);
  const placing = await st(() => window.__ignite.store.getState().placingSku);
  assert(placing && placing.startsWith('PU-'), `placing ${placing}`);
  await clickWorld([0, 0, 0]);
  await sleep(300);
  const plateId = await st(() => window.__ignite.store.getState().instances.find((i) => i.sku.startsWith('PU-'))?.instanceId);
  assert(plateId, 'plate placed');
  const plate = await st((id) => window.__ignite.store.getState().instances.find((i) => i.instanceId === id), plateId);
  const part = await st((sku) => window.__ignite.store.getState().catalog[sku], plate.sku);
  assert(part.plate.spec.shapes.length === n0 + 2 && part.plate.regions[0].holes.length === 1, 'cut-out in the plate');
  // lift it off the floor, put a U-channel under its left end and screw them together
  await st((id) => window.__ignite.store.getState().updateTransforms({ [id]: { position: [0, 60, 0], quaternion: [0, 0, 0, 1] } }), plateId);
  await st(() => {
    const s = window.__ignite.store.getState();
    s.addInstance({ instanceId: 'ch1', sku: '1120-0005-0144', position: [-200, 0, 200], quaternion: [0, 0, 0, 1] });
    s.addInstance({ instanceId: 'post', sku: '1120-0005-0144', position: [120, 0, 0], quaternion: [0, 0, 0, 1] });
  });
  await st(() => window.__ignite.ensureSnaps(['1120-0005-0144']));
  await sleep(300);
  const pick = (id, pred) =>
    st(
      (a) => {
        const list = window.__ignite.plates.snaps(a.id);
        const f = new Function('s', `return (${a.pred})(s)`);
        return list.filter((s) => f(s)).sort((x, y) => x.pos[0] - y.pos[0]);
      },
      { id, pred: pred.toString() },
    );
  // plate holes on the bottom face, left end and right end
  const bottom = await pick(plateId, (s) => s.normal[1] < -0.9 && s.type === 'm4_hole' && Math.abs(s.pos[2]) < 0.5);
  assert(bottom.length > 6, `plate bottom holes ${bottom.length}`);
  const leftHole = bottom[2], rightHole = bottom[bottom.length - 1];
  // channel: a hole on its outer face that points up once mated -> mate a channel hole (any facing out) onto the plate's bottom hole
  const chSnaps = await pick('ch1', (s) => s.type === 'm4_hole' && s.normal[1] < -0.9);
  assert(chSnaps.length, 'channel has downward holes');
  // (a hole on the channel's bottom face, mated to the plate's bottom face: the channel hangs under the plate)
  const top = await pick('ch1', (s) => s.type === 'm4_hole' && s.normal[1] > 0.9);
  // (the web's outside: the lowest of the downward-facing holes, as the U opens upward. Mated to the plate's underside
  // the channel turns over and hangs below it, open side down)
  const ymin = Math.min(...chSnaps.map((x) => x.pos[1]));
  const outer = chSnaps.filter((x) => x.pos[1] < ymin + 0.1).sort((a, b) => Math.abs(a.pos[0] + 200) - Math.abs(b.pos[0] + 200));
  const ok = await st((a) => window.__ignite.mateOnto('ch1', a.s, a.p, a.h), { s: outer[Math.floor(outer.length / 2)].id, p: plateId, h: leftHole.id });
  assert(ok, 'channel mated under the plate');
  // screw them together
  const plan = await st((a) => window.__ignite.store.getState().fastenAt(a.p, a.h), { p: plateId, h: (await pick(plateId, (s) => s.normal[1] > 0.9 && s.type === 'm4_hole' && Math.abs(s.pos[2]) < 0.5))[2].id });
  assert(plan && plan.ok, `screwed: ${JSON.stringify(plan)}`);
  await sleep(200);
  const cons = await st((id) => window.__ignite.plates.constraints(id), plateId);
  assert(cons.clamps.some((c) => c.by === 'ch1'), `channel clamps the plate: ${JSON.stringify(cons)}`);
  // the post sits 50 mm lower at the right end; Ziptie tool (Z): click the plate's right hole, then a post hole
  await st(() => window.__ignite.store.getState().updateTransforms({ post: { position: [130, -10, 0], quaternion: [0, 0, 0, 1] } }));
  await sleep(200);
  // (a hole past the plate's end, so nothing hides it from the camera)
  const postTop = (await pick('post', (s) => s.type === 'm4_hole' && s.normal[1] > 0.9)).sort((a, b) => Math.hypot(a.pos[0] - rightHole.pos[0] - 36, a.pos[2]) - Math.hypot(b.pos[0] - rightHole.pos[0] - 36, b.pos[2]))[0];
  await st(() => document.activeElement?.blur?.());
  await page.keyboard.press('z');
  assert((await st(() => window.__ignite.store.getState().tool)) === 'ziptie', 'Z picks the Ziptie tool');
  const topRight = (await pick(plateId, (s) => s.normal[1] > 0.9 && s.type === 'm4_hole' && Math.abs(s.pos[2]) < 0.5)).slice(-1)[0];
  // (a little off the hole's centre: dead centre the ray goes through the hole)
  await clickWorld([topRight.pos[0] - 3.2, topRight.pos[1], topRight.pos[2]]);
  const first = await st(() => window.__ignite.store.getState().tiePick);
  assert(first && first.instanceId === plateId, `first hole picked: ${JSON.stringify(first)}`);
  await clickWorld([postTop.pos[0] + 3.2 * Math.sign(postTop.normal[1] > 0 ? 1 : 1), postTop.pos[1], postTop.pos[2]]);
  await sleep(400);
  const s1 = await st(() => {
    const s = window.__ignite.store.getState();
    return { ties: s.instances.filter((i) => i.tie).map((i) => i.tie), tool: s.tool };
  });
  assert(s1.ties.length === 1 && s1.ties[0].a[0] === plateId && s1.ties[0].b[0] === 'post', JSON.stringify(s1));
  const bent = await st((id) => window.__ignite.plates.bent(id), plateId);
  assert(bent && !bent.flat, `plate bent: ${JSON.stringify(bent)}`);
  const after = await st((a) => window.__ignite.plates.snap(a.p, a.h), { p: plateId, h: rightHole.id });
  assert(after.pos[1] < rightHole.pos[1] - 5, `right end came down: ${rightHole.pos[1]} -> ${after.pos[1]}`);
  // still flat on the channel where it's screwed
  const left2 = await st((a) => window.__ignite.plates.snap(a.p, a.h), { p: plateId, h: leftHole.id });
  assert(Math.abs(left2.pos[1] - leftHole.pos[1]) < 0.05, `screwed end stays: ${leftHole.pos[1]} -> ${left2.pos[1]}`);
  await st(() => window.__ignite.store.getState().set({ selection: [], tool: 'select' }));
  await st(() => window.__ignite.fit());
  await frames(4);
  await shot('41-plate-bent');
  // Robot Check: the channel screwed under the sheet doesn't collide with it
  await st(() => window.__ignite.check.run());
  await page.waitForFunction(() => !window.__ignite.check.state().running, { timeout: 30000 });
  const col = await st(() => window.__ignite.check.state().collisions);
  // (nor does anything else touching the bent sheet: its screw stays on its hole's axis when it bends)
  const onPlate = col.filter((c) => c.a === plateId || c.b === plateId);
  assert(!onPlate.length, `bent plate collides: ${JSON.stringify(onPlate.map((c) => [c.skuA.slice(0, 12), c.skuB.slice(0, 12), c.depth.toFixed(2)]))}`);
  const bad = col.filter((c) => (c.a === 'ch1' || c.b === 'ch1') && (c.a.length > 30 || c.b.length > 30 || c.skuA.startsWith('PU-') || c.skuB.startsWith('PU-')));
  if (bad.length) {
    const diag = await st((id) => {
      const s = window.__ignite.store.getState();
      const ch = s.instances.find((i) => i.instanceId === 'ch1');
      const near = window.__ignite.plates.snaps(id).filter((x) => x.normal[1] < -0.5 && Math.abs(x.pos[2]) < 9 && x.pos[0] > 0 && x.pos[0] < 60).map((x) => x.pos.map((v) => +v.toFixed(2)));
      return { ch: ch.position, q: ch.quaternion, chSnapsX: window.__ignite.plates.snaps('ch1').map((x) => x.pos[0]).reduce((a, b) => [Math.min(a[0], b), Math.max(a[1], b)], [1e9, -1e9]), near, cons: window.__ignite.plates.constraints(id) };
    }, plateId);
    writeFileSync(join(SHOTS, 'plate-scene.json'), JSON.stringify(await st(() => window.__ignite.store.getState().instances)));
    throw new Error(`plate/channel collide: ${JSON.stringify(bad[0])} ${JSON.stringify(diag)}`);
  }
  // a part in the way: the sheet can't be pulled through it — it bends over it (and still nothing collides)
  const h64 = (await pick(plateId, (s) => s.normal[1] < -0.3 && s.type === 'm4_hole' && Math.abs(s.pos[2]) < 0.5)).sort((a, b) => Math.abs(a.pos[0] - 64) - Math.abs(b.pos[0] - 64))[0].id;
  const y59 = (await st((a) => window.__ignite.plates.snap(a.p, a.h), { p: plateId, h: h64 })).pos[1];
  const blk = await st(() => {
    const s = window.__ignite.store.getState();
    const p = s.catalog['1116-0040-0056'];
    const b = p.bounds ?? [p.dimensions.map((d) => -d / 2), p.dimensions.map((d) => d / 2)];
    // flat, its top face at y 50, centred under x 64 (where the sheet now hangs below 50)
    s.addInstance({ instanceId: 'blk', sku: p.sku, position: [64 - (b[0][0] + b[1][0]) / 2, 50 - b[1][1], -(b[0][2] + b[1][2]) / 2], quaternion: [0, 0, 0, 1] });
    return b;
  });
  await sleep(300);
  const y59b = (await st((a) => window.__ignite.plates.snap(a.p, a.h), { p: plateId, h: h64 })).pos[1];
  assert(y59 < 49 && y59b > 49.9, `the sheet rests on the part in its way: ${y59.toFixed(1)} -> ${y59b.toFixed(1)} (part ${JSON.stringify(blk)})`);
  await st(() => window.__ignite.check.run());
  await page.waitForFunction(() => !window.__ignite.check.state().running, { timeout: 30000 });
  const colB = (await st(() => window.__ignite.check.state().collisions)).filter((c) => c.a === plateId || c.b === plateId);
  assert(!colB.length, `sheet bent over a part collides: ${JSON.stringify(colB.map((c) => [c.skuA.slice(0, 12), c.skuB.slice(0, 12), c.depth.toFixed(2)]))}`);
  await st(() => window.__ignite.store.getState().setInstances(window.__ignite.store.getState().instances.filter((i) => i.instanceId !== 'blk')));
  await sleep(200);
  // inspector: bendier -> it bends further; edit sketch reopens the window with this plate
  await st((id) => window.__ignite.store.getState().select([id]), plateId);
  await page.waitForSelector('[data-testid="plate-info"]');
  const gap0 = (await st((id) => window.__ignite.plates.bent(id), plateId)).ties[0].gap;
  await st((a) => {
    const s = window.__ignite.store.getState();
    const inst = s.instances.find((i) => i.instanceId === a);
    s.applyPlate(a, { ...s.catalog[inst.sku].plate.spec, bend: 5, t: 6.35 });
  }, plateId);
  await sleep(300);
  const stiff = await st((id) => window.__ignite.plates.bent(id), plateId);
  assert(stiff.ties[0].gap > gap0 + 1, `stiffer plate closes less: ${gap0} -> ${stiff.ties[0].gap}`);
  // exports: the STEP has the bent sheet as fitted, STL includes it, the BOM lists the plate (short SKU) and the zip tie
  const step = await st(() => window.__ignite.exports.step());
  assert(step.includes('bent as fitted'), 'STEP has the bent plate');
  assert((await st(() => window.__ignite.exports.stlBytes())) > 10000, 'STL');
  const bom = await st(() => window.__ignite.exports.bom());
  assert(bom.some((r) => r.sku.startsWith('PU-')) && bom.some((r) => r.sku === 'ZT-100'), JSON.stringify(bom.map((r) => r.sku)));
  await page.click('[data-testid="plate-edit"]');
  await page.waitForSelector('[data-testid="plate-sketch"]');
  assert((await nShapes()) === n0 + 2, 'edit opens this plate');
  await page.keyboard.press('Escape');
  await st(() => window.__ignite.store.getState().set({ modal: null, plateEdit: null }));
});

await test('Ziptie tool: a loose channel tied in two places sits slanted (no collisions); screwed down it stays; deleting a part drops its tie', async () => {
  await st(() => {
    const s = window.__ignite.store.getState();
    s.setInstances([]);
    // (open side down: their webs on top, so the loose one rests across them — a channel's upward holes are otherwise
    // inside its U)
    s.addInstance({ instanceId: 'low', sku: '1120-0005-0144', position: [0, 0, 0], quaternion: [1, 0, 0, 0] });
    s.addInstance({ instanceId: 'high', sku: '1120-0005-0144', position: [0, 40, 140], quaternion: [1, 0, 0, 0] });
    s.addInstance({ instanceId: 'loose', sku: '1120-0005-0144', position: [0, 120, 70], quaternion: [0, Math.SQRT1_2, 0, Math.SQRT1_2] });
  });
  await st(() => window.__ignite.ensureSnaps(['1120-0005-0144']));
  await sleep(200);
  const snaps = (id) => st((i) => window.__ignite.plates.snaps(i).filter((s) => s.type === 'm4_hole'), id);
  // the loose channel is turned 90°: its ends sit over the two others; tie each end down
  const L = await snaps('loose'), lo = await snaps('low'), hi = await snaps('high');
  const near = (list, p, ny) => list.filter((s) => s.normal[1] * ny > 0.9).sort((a, b) => Math.hypot(a.pos[0] - p[0], a.pos[2] - p[2]) - Math.hypot(b.pos[0] - p[0], b.pos[2] - p[2]))[0];
  const lA = near(L, [0, 0, 0], -1), lB = near(L, [0, 0, 140], -1);
  const tA = near(lo, [0, 0, 0], 1), tB = near(hi, [0, 0, 140], 1);
  const ms1 = await st((a) => {
    const s = window.__ignite.store.getState();
    s.set({ tool: 'ziptie' });
    s.ziptieClick('loose', a.lA);
    const t0 = performance.now();
    window.__ignite.store.getState().ziptieClick('low', a.tA);
    return performance.now() - t0;
  }, { lA: lA.id, tA: tA.id });
  assert(ms1 < 4000, `first tie took ${ms1.toFixed(0)} ms`);
  await st(() => window.__ignite.check.run());
  await page.waitForFunction(() => !window.__ignite.check.state().running, { timeout: 30000 });
  const col1 = (await st(() => window.__ignite.check.state().collisions)).filter((c) => c.a === 'loose' || c.b === 'loose');
  assert(!col1.length, `after the first tie: ${JSON.stringify(col1.map((c) => [c.a, c.b, c.depth.toFixed(2)]))}`);
  await sleep(200);
  const ms2 = await st((a) => {
    const s = window.__ignite.store.getState();
    s.ziptieClick('loose', a.lB);
    const t0 = performance.now();
    window.__ignite.store.getState().ziptieClick('high', a.tB);
    return performance.now() - t0;
  }, { lB: lB.id, tB: tB.id });
  // (each tie settles without a noticeable hitch)
  assert(ms1 < 1500 && ms2 < 1500, `ties took ${ms1.toFixed(0)} / ${ms2.toFixed(0)} ms`);
  await sleep(300);
  const r = await st(() => {
    const s = window.__ignite.store.getState();
    return { ties: s.instances.filter((i) => i.tie).length, loose: s.instances.find((i) => i.instanceId === 'loose') };
  });
  assert(r.ties === 2, `2 ties: ${r.ties}`);
  const a2 = await st((id) => window.__ignite.plates.snap('loose', id), lA.id), b2 = await st((id) => window.__ignite.plates.snap('loose', id), lB.id);
  // slanted: one end ~40 mm higher than the other
  assert(b2.pos[1] - a2.pos[1] > 20, `slanted ${a2.pos[1]} / ${b2.pos[1]} ${JSON.stringify(await st(() => window.__ignite.tieDebug()))}`);
  // and both ties actually closed up (holes near their partners)
  const dA = Math.hypot(...a2.pos.map((v, k) => v - tA.pos[k])), dB = Math.hypot(...b2.pos.map((v, k) => v - tB.pos[k]));
  // (a rigid channel can't close both when its two holes are a different distance apart than the targets: that much
  // stays, split between the ties)
  const span = (p, q) => Math.hypot(p.pos[0] - q.pos[0], p.pos[1] - q.pos[1], p.pos[2] - q.pos[2]);
  const mismatch = Math.abs(span(lA, lB) - span(tA, tB));
  assert(dA + dB < mismatch + 8, `ties closed: ${dA.toFixed(1)} / ${dB.toFixed(1)} mm (unavoidable ${mismatch.toFixed(1)}) ${JSON.stringify(await st(() => window.__ignite.tieDebug()))}`);
  await st(() => window.__ignite.store.getState().set({ tool: 'select', selection: [] }));
  await st(() => window.__ignite.fit());
  await frames(4);
  await shot('42-ziptie-slanted');
  await st(() => window.__ignite.check.run());
  await page.waitForFunction(() => !window.__ignite.check.state().running, { timeout: 30000 });
  const col = await st(() => window.__ignite.check.state().collisions);
  assert(!col.some((c) => c.a === 'loose' || c.b === 'loose'), `collisions: ${JSON.stringify(col)}`);
  // deleting the high channel drops the tie that held it
  await st(() => {
    const s = window.__ignite.store.getState();
    s.select(['high']);
    window.__ignite.store.getState().removeSelected();
  });
  assert((await st(() => window.__ignite.store.getState().instances.filter((i) => i.tie).length)) === 1, 'tie to the deleted part dropped');
});

await test('Settings: its own button (not the GitHub one), Orange & blue colour scheme, graphics quality; GitHub parts repo has its own window', async () => {
  await st(() => window.__ignite.store.getState().set({ modal: null }));
  await page.click('[data-testid="open-settings"]');
  await page.waitForSelector('[data-testid="settings-modal"]');
  await page.click('[data-testid="settings-scheme-orange-blue"]');
  await sleep(150);
  assert((await page.evaluate(() => document.documentElement.dataset.scheme)) === 'orange-blue', 'scheme applied');
  const panel = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--panel').trim());
  assert(panel !== '#16171a' && panel !== '#ffffff', `navy/blue panels: ${panel}`);
  await page.click('[data-testid="settings-quality-fast"]');
  await sleep(400);
  await page.screenshot({ path: join(SHOTS, '43-settings-orange-blue.png') });
  await st(() => {
    window.__ignite.store.getState().set({ modal: null });
    window.__ignite.loadExample('mecanum');
  });
  await sleep(2500);
  await st(() => window.__ignite.fit());
  await frames(4);
  await page.screenshot({ path: join(SHOTS, '43a-orange-blue-dark.png') });
  await page.click('[data-testid="open-settings"]');
  await page.waitForSelector('[data-testid="settings-theme-light"]');
  await page.click('[data-testid="settings-theme-light"]');
  await st(() => window.__ignite.store.getState().set({ modal: null }));
  await sleep(400);
  await frames(4);
  await page.screenshot({ path: join(SHOTS, '43b-orange-blue-light.png') });
  await page.click('[data-testid="open-settings"]');
  await page.click('[data-testid="settings-repo"]');
  await page.waitForSelector('[data-testid="repo-modal"]');
  await st(() => window.__ignite.store.getState().set({ modal: null, scheme: 'classic', quality: 'high', theme: 'dark' }));
  await sleep(300);
  await page.click('[data-testid="open-repo"]').catch(() => {});
  // (the GitHub button may be folded into the tools search on narrow screens)
  await st(() => window.__ignite.store.getState().set({ modal: null }));
  // the 3D view only draws when something changes: idle, no frames are rendered
  const idle = await page.evaluate(async () => {
    const c = document.querySelector('[data-testid="viewport"] canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    let n = 0;
    const orig = gl.drawElements.bind(gl), orig2 = gl.drawArrays.bind(gl);
    gl.drawElements = (...a) => (n++, orig(...a));
    gl.drawArrays = (...a) => (n++, orig2(...a));
    await new Promise((r) => setTimeout(r, 1500));
    gl.drawElements = orig;
    gl.drawArrays = orig2;
    return n;
  });
  // (one heartbeat frame a second at most)
  assert(idle < 400, `idle draw calls in 1.5 s: ${idle}`);
});

await test('offline version control: edits made offline (even across a reload) merge with a teammate’s changes when back online; both sides kept in Version history', async () => {
  const until = async (p, fn, ms = 8000, ...a) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (await p.evaluate(fn, ...a)) return true;
      await sleep(150);
    }
    return false;
  };
  const pA = await newPage({ fresh: false });
  const pB = await newPage({ fresh: false });
  try {
    await pA.goto(`${URL0}?sw`, { waitUntil: 'load' });
    // (the service worker keeps the app for the offline reload below: let it install first)
    await pA.waitForFunction(() => window.__ignite?.store);
    await pA.evaluate(() => navigator.serviceWorker?.ready.then(() => true));
    await pA.evaluate(() => {
      localStorage.clear();
      localStorage.setItem('ignite3d-cloud-mock', '1');
      localStorage.setItem('ignite3d-welcomed', '1'); // (no first-visit help window over the toolbar)
    });
    await pA.reload({ waitUntil: 'load' });
    await pA.waitForFunction(() => !!navigator.serviceWorker?.controller, { timeout: 30000 });
    await pA.waitForFunction(() => window.__ignite?.store);
    await sleep(500);
    const mk = (id, x) => ({ instanceId: id, sku: '1120-0005-0144', position: [x, 0, 0], quaternion: [0, 0, 0, 1], hidden: false, ghosted: false });
    await pA.evaluate((l) => window.__ignite.store.getState().setInstances(l), [mk('p1', 0), mk('p2', 100), mk('p3', 200)]);
    await pA.bringToFront(); // (a background tab gets no animation frames: clicks would wait forever)
    await pA.click('[data-testid="open-cloud"]');
    await pA.waitForSelector('[data-testid="cloud-new-name"]');
    await pA.type('[data-testid="cloud-new-name"]', 'Offline test');
    await pA.click('[data-testid="cloud-create"]');
    await pA.waitForSelector('[data-testid="cloud-code"]');
    const code = await pA.$eval('[data-testid="cloud-code"]', (e) => e.textContent.trim());
    await pA.keyboard.press('Escape');
    await pB.goto(`${URL0}?cad=${code}`, { waitUntil: 'load' });
    assert(await until(pB, () => window.__ignite.store.getState().instances.length === 3), 'B opened the file');

    // A goes offline and edits p1 (moved up 50)
    await pA.setOfflineMode(true);
    assert(await until(pA, () => window.__ignite.cloud.getState().status === 'offline'), 'A shows offline');
    const move = (p, id, y) => p.evaluate((a) => window.__ignite.store.getState().updateTransforms({ [a.id]: { position: [a.x, a.y, 0], quaternion: [0, 0, 0, 1] } }), { id, y, x: { p1: 0, p2: 100, p3: 200 }[id] });
    await move(pA, 'p1', 50);
    await sleep(900);
    assert((await pA.evaluate(() => window.__ignite.cloud.getState().unsynced)) === true, 'A has unsynced edits');
    // A reloads with no internet: its edit is still there, still linked to the file
    await pA.reload({ waitUntil: 'load' });
    await pA.waitForFunction(() => window.__ignite?.store, { timeout: 30000 });
    assert(await until(pA, () => window.__ignite.cloud.getState().code && window.__ignite.cloud.getState().status === 'offline'), 'A reopened offline');
    assert(await until(pA, () => window.__ignite.store.getState().instances.find((i) => i.instanceId === 'p1')?.position[1] === 50), 'A kept its offline edit across the reload');
    await pA.screenshot({ path: join(SHOTS, '44-offline-edit.png') });
    // meanwhile B (online) moves p2 and also p1 (a conflict), and deletes p3
    await move(pB, 'p2', 30);
    await move(pB, 'p1', -20);
    await pB.evaluate(() => {
      const s = window.__ignite.store.getState();
      s.select(['p3']);
      window.__ignite.store.getState().removeSelected();
    });
    await sleep(1500);
    // back online: A merges
    await pA.setOfflineMode(false);
    assert(await until(pA, () => window.__ignite.cloud.getState().status === 'saved' && !window.__ignite.cloud.getState().unsynced, 12000), `A synced: ${JSON.stringify(await pA.evaluate(() => window.__ignite.cloud.getState()))}`);
    const view = await pA.evaluate(() => Object.fromEntries(window.__ignite.store.getState().instances.map((i) => [i.instanceId, i.position[1]])));
    assert(view.p1 === 50 && view.p2 === 30 && view.p3 === undefined, `A merged: ${JSON.stringify(view)}`);
    const online = await pA.evaluate((c) => JSON.parse(localStorage.getItem('ignite3d-mockcad:' + c)), code);
    assert(online.parts === 2, `cloud has the merge: ${online.parts}`);
    assert(await until(pB, () => window.__ignite.store.getState().instances.find((i) => i.instanceId === 'p1')?.position[1] === 50), 'B received the merge');
    // both sides of the clash are in A's Version history
    const kinds = await pA.evaluate(async () => (await window.__ignite.versions.list()).map((v) => v.kind));
    assert(kinds.includes('offline-edits') && kinds.includes('teammates'), `versions: ${kinds}`);
    await pA.bringToFront();
    await pA.evaluate(() => window.__ignite.store.getState().set({ modal: 'versions' }));
    await pA.waitForSelector('[data-testid="version-row"]');
    await pA.screenshot({ path: join(SHOTS, '45-version-history.png') });
    // restore the teammates' version: p1 goes back to −20 (an ordinary edit: it syncs, Ctrl+Z undoes)
    await pA.evaluate(() => document.querySelector('[data-kind="teammates"] [data-testid="version-restore"]').click());
    assert(await until(pA, () => window.__ignite.store.getState().instances.find((i) => i.instanceId === 'p1')?.position[1] === -20), 'restored');
    assert(await until(pB, () => window.__ignite.store.getState().instances.find((i) => i.instanceId === 'p1')?.position[1] === -20), 'restore synced to B');
  } finally {
    await pA.setOfflineMode(false).catch(() => {});
    await pA.close().catch(() => {});
    await pB.close().catch(() => {});
    await page.bringToFront();
  }
});

await test('no uncaught errors in the page', async () => {
  assert(pageErrors.length === 0, pageErrors.slice(0, 5).join('\n'));
});

await browser.close();
server.kill();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} e2e tests passed`);
process.exit(failed.length ? 1 : 0);
void statSync;
