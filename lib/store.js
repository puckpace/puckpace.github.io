'use strict';
// Local JSON cache: data/seasons/<seasonId>.json (one file per season) + data/status.json.

const fs = require('fs');
const path = require('path');
const core = require('../public/js/core');
const { seasonLabel, todayEastern, addDays } = require('./util');

const DATA_DIR = path.join(__dirname, '..', 'data');
const SEASON_DIR = path.join(DATA_DIR, 'seasons');
const STATUS_FILE = path.join(DATA_DIR, 'status.json');
fs.mkdirSync(SEASON_DIR, { recursive: true });

const seasonFile = (id) => path.join(SEASON_DIR, `${id}.json`);

function writeJsonAtomic(file, obj) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, file);
}

function listSeasonIds() {
  return fs.readdirSync(SEASON_DIR).filter((f) => /^\d{8}\.json$/.test(f)).map((f) => f.slice(0, 8)).sort();
}

function readSeason(id) {
  const f = seasonFile(id);
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
}

/** A season is final once its playoffs are certainly over (mid-July after it ends). */
function isComplete(id) {
  return todayEastern() > `${id.slice(4)}-07-15`;
}

function writeSeason(season) {
  season.label = seasonLabel(season.id);
  season.complete = isComplete(season.id);
  season.games.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  season.updated = new Date().toISOString();
  writeJsonAtomic(seasonFile(season.id), season);
  summaryCache.delete(season.id);
}

const keyOf = (g) => `${g.date}|${g.home}|${g.away}`;

/**
 * Merge freshly scraped games into a season. Matches by NHL game id when there is one, else by
 * date+home+away (±1 day, to absorb time-zone differences between sources). Two games that both
 * carry NHL ids are only the same game if the ids agree, so the same matchup on back-to-back days
 * (playoffs, rescheduled games) stays two games. An official NHL record is never overwritten by a
 * secondary source. Returns counts of added / changed games.
 */
function mergeGames(season, incoming) {
  const idx = new Map(season.games.map((g, i) => [keyOf(g), i]));
  const byId = new Map();
  season.games.forEach((g, i) => { if (g.id) byId.set(g.id, i); });
  const differentGame = (j, g) => j !== undefined && g.id && season.games[j].id && season.games[j].id !== g.id;
  let added = 0, changed = 0;
  for (const g of incoming) {
    let i = g.id ? byId.get(g.id) : undefined;
    if (i === undefined) {
      for (const d of [g.date, addDays(g.date, -1), addDays(g.date, 1)]) {
        const j = idx.get(`${d}|${g.home}|${g.away}`);
        if (j !== undefined && !differentGame(j, g)) { i = j; break; }
      }
    }
    if (i === undefined) {
      season.games.push(g);
      idx.set(keyOf(g), season.games.length - 1);
      if (g.id) byId.set(g.id, season.games.length - 1);
      added++;
      continue;
    }
    const old = season.games[i];
    if (old.src === 'nhl' && g.src !== 'nhl') continue;
    if (old.hs !== g.hs || old.as !== g.as || old.end !== g.end || old.type !== g.type) changed++;
    season.games[i] = { ...old, ...g, id: g.id || old.id, round: g.round ?? old.round, date: old.src === 'nhl' ? old.date : g.date };
  }
  return { added, changed };
}

// ---- summaries (memoised per season file) ----
const summaryCache = new Map();
function seasonSummary(id) {
  if (!summaryCache.has(id)) {
    const s = readSeason(id);
    if (!s) return null;
    summaryCache.set(id, {
      id, label: s.label, complete: s.complete, updated: s.updated, rules: s.rules, scheduled: s.scheduled || null,
      teamInfo: s.teams, ...core.seasonSummary(s),
    });
  }
  return summaryCache.get(id);
}

function readStatus() {
  try { return JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8')); } catch { return { methods: {}, log: [] }; }
}
function writeStatus(st) {
  st.log = (st.log || []).slice(-200);
  writeJsonAtomic(STATUS_FILE, st);
}

module.exports = {
  DATA_DIR, SEASON_DIR, listSeasonIds, readSeason, writeSeason, mergeGames, seasonSummary, readStatus, writeStatus, isComplete,
};
