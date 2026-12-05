#!/usr/bin/env node
'use strict';
// CLI updater.
//   npm run update                      auto: NHL API -> ESPN -> Hockey-Reference
//   npm run update -- --method=espn     force one method (nhl | espn | hockeyref)
//   npm run update -- --full            re-scan the whole current season, not just recent days
//   npm run verify  [-- --days=14]      compare all three methods over recent days

const { runUpdate, verify } = require('../lib/update');

const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').split('=')[1];

(async () => {
  if (process.argv.includes('--verify')) {
    const r = await verify(Number(arg('days') || 7));
    console.log(JSON.stringify(r, null, 2));
    return;
  }
  const r = await runUpdate({ method: arg('method') || 'auto', full: process.argv.includes('--full') });
  console.log(JSON.stringify(r, null, 2));
  if (!r.ok) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exit(1); });
