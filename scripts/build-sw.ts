// After `vite build`: write dist/sw.js with the app's own files (not the 1,185 part files) to keep for offline use.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const DIST = 'dist';
const files: string[] = [];
const walk = (d: string) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else files.push(relative(DIST, p).split('\\').join('/'));
  }
};
walk(DIST);
const keep = files.filter((f) => !f.startsWith('parts/') && !f.startsWith('thumbnails/') && f !== 'sw.js' && !f.endsWith('.map') && f !== 'CNAME' && f !== '404.html');
const pre = ['./', ...keep, 'parts/index.json'];
const version = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version + '-' + Date.now().toString(36);
const sw = readFileSync('scripts/sw-template.js', 'utf8').replace('__VERSION__', version).replace('__PRECACHE__', JSON.stringify(pre));
writeFileSync(join(DIST, 'sw.js'), sw);
const kb = keep.reduce((a, f) => a + statSync(join(DIST, f)).size, 0) / 1024;
console.log(`sw.js: ${pre.length} app files kept for offline (${(kb / 1024).toFixed(1)} MB), version ${version}`);
