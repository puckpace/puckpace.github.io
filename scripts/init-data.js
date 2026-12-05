#!/usr/bin/env node
'use strict';
// One-time historical cache: every season from config.firstSeason (default 1995-96) to now.
//   npm run init               fetch any season not yet cached (re-fetches the current one)
//   npm run init -- --force    re-fetch everything
//   npm run init -- 20232024   only specific season(s)
// Primary source is the NHL API (team-by-team). If it fails for a season, Hockey-Reference's
// season page is used instead.

const config = require('../lib/config');
const store = require('../lib/store');
const nhl = require('../lib/sources/nhl');
const hockeyref = require('../lib/sources/hockeyref');
const { seasonLabel, todayEastern } = require('../lib/util');
const { TEAMS } = require('../lib/teams');

const args = process.argv.slice(2);
const force = args.includes('--force');
const only = args.filter((a) => /^\d{8}$/.test(a));

function fallbackSeasonList() {
  const today = todayEastern();
  const out = [];
  for (let y = Number(config.firstSeason.slice(0, 4)); `${y}-09-15` <= today; y++) {
    if (y === 2004) continue; // 2004-05 lockout — no season
    out.push({ id: `${y}${y + 1}`, start: `${y}-09-15`, end: `${y + 1}-04-20`, ties: y < 2005, otlPoint: y >= 1999 });
  }
  return out;
}

async function main() {
  let seasons;
  try {
    seasons = await nhl.listSeasons();
  } catch (e) {
    console.warn(`NHL season list unavailable (${e.message}); using built-in list`);
    seasons = fallbackSeasonList();
  }
  seasons = seasons.filter((s) => s.id >= config.firstSeason && (!only.length || only.includes(s.id)));

  let ok = 0, skipped = 0, failed = 0;
  for (const s of seasons) {
    const cached = store.readSeason(s.id);
    if (cached && cached.complete && !force) { skipped++; continue; }
    process.stdout.write(`${seasonLabel(s.id)} … `);
    const season = { id: s.id, start: s.start, rules: { ties: s.ties, otlPoint: s.otlPoint }, teams: {}, games: [] };
    try {
      try {
        season.teams = await nhl.teamsAsOf(s.end);
        season.games = await nhl.fetchSeason(s.id, Object.keys(season.teams));
        season.source = 'nhl';
      } catch (e) {
        process.stdout.write(`NHL API failed (${e.message}), trying Hockey-Reference … `);
        season.games = await hockeyref.fetchSeason(s.id);
        const abbrs = [...new Set(season.games.flatMap((g) => [g.home, g.away]))];
        season.teams = cached?.teams || Object.fromEntries(abbrs.map((a) => [a, { name: TEAMS[a]?.name || a, conference: 'League', division: 'League', logo: null }]));
        season.source = 'hockeyref';
      }
      if (!season.games.length && s.end < todayEastern()) throw new Error('no games returned');
      store.writeSeason(season);
      const reg = season.games.filter((g) => g.type === 'R').length;
      const po = season.games.filter((g) => g.type === 'P').length;
      console.log(`${Object.keys(season.teams).length} teams, ${reg} regular-season + ${po} playoff games (${season.source})`);
      ok++;
    } catch (e) {
      console.log(`FAILED: ${e.message}`);
      failed++;
    }
  }
  console.log(`\nDone. ${ok} fetched, ${skipped} already cached, ${failed} failed. Data in ${store.SEASON_DIR}`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
