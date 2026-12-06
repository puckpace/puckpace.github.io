'use strict';
// Build a static copy of the site for GitHub Pages (or any static host) into _site/.
// The live server's /api/* responses become plain JSON files, and js/config.js switches the
// page into static mode (reads those files, hides the manual refresh controls).
//
//   node scripts/build-static.js [outDir]

const fs = require('fs');
const path = require('path');
const store = require('../lib/store');
const payloads = require('../lib/payloads');

const ROOT = path.join(__dirname, '..');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, '_site'));

fs.rmSync(OUT, { recursive: true, force: true });
fs.cpSync(path.join(ROOT, 'public'), OUT, { recursive: true });

const write = (rel, obj) => {
  const file = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof obj === 'string' ? obj : JSON.stringify(obj));
};

const ids = store.listSeasonIds();
if (!ids.length) { console.error('No cached seasons. Run `npm run init` first.'); process.exit(1); }
write('api/meta.json', payloads.meta());
// Public status: only when data was last refreshed (no source names, errors or logs).
// The refresh log isn't kept in the repo, so fall back to the newest season file's update time.
const st = payloads.status();
const newest = ids.map((id) => store.readSeason(id)?.updated).filter(Boolean).sort().pop() || null;
write('api/status.json', { static: true, lastSuccess: st.lastSuccess || newest, lastRun: st.lastRun || null });
fs.mkdirSync(path.join(OUT, 'api', 'season'), { recursive: true });
for (const id of ids) fs.copyFileSync(path.join(store.SEASON_DIR, `${id}.json`), path.join(OUT, 'api', 'season', `${id}.json`));
write('js/config.js', 'window.NHL_CONFIG = { static: true };\n');
write('.nojekyll', '');

const bytes = (dir) => fs.readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? bytes(path.join(dir, e.name)) : fs.statSync(path.join(dir, e.name)).size), 0);
console.log(`Static site built in ${path.relative(ROOT, OUT) || OUT}: ${ids.length} seasons, ${(bytes(OUT) / 1e6).toFixed(1)} MB`);
