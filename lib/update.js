'use strict';
// Incremental updater: pulls results since the last cached game, trying each scrape method in
// order until one succeeds. Also a cross-source verifier.

const config = require('./config');
const store = require('./store');
const nhl = require('./sources/nhl');
const espn = require('./sources/espn');
const hockeyref = require('./sources/hockeyref');
const { todayEastern, addDays, dateRange, seasonIdForDate } = require('./util');

const SOURCES = { nhl, espn, hockeyref };

function logTo(status, level, msg) {
  const line = { t: new Date().toISOString(), level, msg };
  status.log.push(line);
  console[level === 'error' ? 'error' : 'log'](`[update] ${msg}`);
}

/** Load a season from cache, or set up a brand-new one (new season started since init). */
async function ensureSeason(sid, status) {
  const cached = store.readSeason(sid);
  if (cached) return cached;
  let rules = { ties: false, otlPoint: true };
  let teams = null;
  let start = `${sid.slice(0, 4)}-09-15`;
  try {
    const entry = (await nhl.listSeasons()).find((s) => s.id === sid);
    if (entry) { rules = { ties: entry.ties, otlPoint: entry.otlPoint }; start = entry.start; }
    teams = await nhl.teamsAsOf(entry ? entry.end : 'now');
  } catch (e) {
    logTo(status, 'warn', `NHL API unavailable for new-season setup (${e.message}); reusing last season's teams`);
  }
  if (!teams || !Object.keys(teams).length) {
    const prev = store.listSeasonIds().filter((id) => id < sid).pop();
    if (!prev) throw new Error(`Cannot set up season ${sid}: no team list available`);
    teams = store.readSeason(prev).teams;
  }
  return { id: sid, rules, start, teams, games: [] };
}

/**
 * How many regular-season games each team plays this season (82, 84, ...), from the NHL schedule.
 * Until the schedule is out, assume the same length as last season. Returns true if it changed.
 */
async function checkSchedule(season, status) {
  const before = season.scheduled;
  try {
    const counts = await Promise.all(Object.keys(season.teams).slice(0, 2).map((a) => nhl.scheduledGames(season.id, a)));
    const n = Math.max(...counts);
    if (n >= 40) season.scheduled = n; // a real schedule, not a stub
  } catch (e) {
    logTo(status, 'warn', `${season.id}: schedule length unavailable (${e.message})`);
  }
  if (!season.scheduled) {
    const prev = store.listSeasonIds().filter((id) => id < season.id).pop();
    const p = prev && store.readSeason(prev);
    if (p) season.scheduled = p.scheduled || p.games.filter((g) => g.type === 'R').length * 2 / Object.keys(p.teams).length || undefined;
  }
  return season.scheduled !== before;
}

/**
 * The current season's schedule around today (yesterday to two days ahead, with scores once
 * final, plus each team's next games), for the game ticker and the "next game" line.
 * Only the season in progress keeps one. Returns true if it changed.
 */
async function checkUpcoming(season, today, current, status) {
  const before = JSON.stringify(season.schedule || null);
  delete season.upcoming; // older name for this list
  if (season.id !== current || store.isComplete(season.id)) delete season.schedule;
  else {
    try {
      season.schedule = await nhl.scheduleWindow(addDays(today, -1), addDays(today, 2), Object.keys(season.teams));
    } catch (e) {
      logTo(status, 'warn', `${season.id}: schedule unavailable (${e.message})`);
    }
  }
  return JSON.stringify(season.schedule || null) !== before;
}

async function fetchRange(method, season, dates) {
  const src = SOURCES[method];
  if (!src) throw new Error(`Unknown method "${method}"`);
  if (method === 'nhl' && dates.length > 21) {
    const want = new Set(dates); // big gap: one request per team beats one per date
    return (await nhl.fetchSeason(season.id, Object.keys(season.teams))).filter((g) => want.has(g.date));
  }
  return src.fetchDates(dates, season.id);
}

/** Reject data that does not look like this league/season (guards against site format changes). */
function sanityCheck(games, season, dates) {
  const known = new Set(Object.keys(season.teams));
  const ok = games.filter((g) => known.has(g.home) && known.has(g.away) && g.home !== g.away
    && Number.isInteger(g.hs) && Number.isInteger(g.as) && g.hs >= 0 && g.as >= 0 && g.hs < 30 && g.as < 30);
  const bad = games.length - ok.length;
  if (games.length && bad / games.length > 0.2) {
    const codes = [...new Set(games.filter((g) => !ok.includes(g)).flatMap((g) => [g.home, g.away]).filter((c) => !known.has(c)))];
    throw new Error(`${bad}/${games.length} games failed validation (unknown teams: ${codes.join(', ') || 'n/a'})`);
  }
  // Zero games across 4+ in-season days is suspicious — let the next source have a go.
  const inSeason = dates.filter((d) => { const m = Number(d.slice(5, 7)); return m >= 10 || m <= 4; });
  if (!ok.length && inSeason.length >= 4) {
    const err = new Error(`returned no games for ${inSeason.length} in-season days`);
    err.soft = true;
    throw err;
  }
  return ok;
}

let running = null;

/** Update every not-yet-final season. options.method = 'auto' | 'nhl' | 'espn' | 'hockeyref'. */
function runUpdate(options = {}) {
  if (!running) running = doUpdate(options).finally(() => { running = null; });
  return running;
}

async function doUpdate({ method = 'auto', full = false } = {}) {
  const status = store.readStatus();
  status.log = status.log || [];
  status.methods = status.methods || {};
  status.lastRun = new Date().toISOString();
  const today = todayEastern();
  const current = seasonIdForDate(today);
  const seasonIds = [...new Set([...store.listSeasonIds().filter((id) => !store.isComplete(id)), current])].sort();
  const order = method === 'auto' ? config.sourceOrder : [method];
  const results = [];

  for (const sid of seasonIds) {
    const season = await ensureSeason(sid, status);
    const lengthChanged = await checkSchedule(season, status);
    const upcomingChanged = await checkUpcoming(season, today, current, status);
    const schedChanged = lengthChanged || upcomingChanged;
    const lastDate = season.games.reduce((m, g) => (g.date > m ? g.date : m), '');
    const from = full || !lastDate ? (season.start || `${sid.slice(0, 4)}-09-15`) : addDays(lastDate, -2);
    const to = [today, `${sid.slice(4)}-07-15`].sort()[0];
    if (from > to) continue;
    const dates = dateRange(from, to);

    let done = false;
    const softFails = [];
    for (const m of order) {
      try {
        const raw = await fetchRange(m, season, dates);
        const games = sanityCheck(raw, season, dates);
        const { added, changed } = store.mergeGames(season, games);
        // Only rewrite the file when something changed, so the hourly job doesn't commit no-op updates.
        if (added || changed || schedChanged || season.complete !== store.isComplete(season.id)) store.writeSeason(season);
        status.methods[m] = { ...status.methods[m], lastOk: new Date().toISOString(), lastCount: games.length };
        status.lastSuccess = new Date().toISOString();
        status.lastMethod = m;
        logTo(status, 'info', `${season.id} ${from}..${to} via ${m}: ${games.length} games seen, ${added} new, ${changed} changed`);
        results.push({ season: sid, method: m, seen: games.length, added, changed });
        done = true;
        break;
      } catch (e) {
        status.methods[m] = { ...status.methods[m], lastError: e.message, lastErrorAt: new Date().toISOString() };
        logTo(status, e.soft ? 'warn' : 'error', `${sid} via ${m} failed: ${e.message}${order.length > 1 ? ' — trying next method' : ''}`);
        if (e.soft) softFails.push(m);
      }
    }
    if (!done && softFails.length === order.length) {
      // Every source agrees there were no games (e.g. a long break) — that's a valid answer.
      if (schedChanged || season.complete !== store.isComplete(season.id)) store.writeSeason(season);
      logTo(status, 'info', `${sid}: all sources report no completed games ${from}..${to}`);
      results.push({ season: sid, method: 'all', seen: 0, added: 0, changed: 0 });
      done = true;
    }
    if (!done) results.push({ season: sid, error: 'all methods failed' });
  }
  store.writeStatus(status);
  return { ok: results.every((r) => !r.error), results };
}

/** Fetch the last `days` days from every source and report where they disagree. */
async function verify(days = 7) {
  const today = todayEastern();
  const sid = seasonIdForDate(today);
  const season = await ensureSeason(sid, { log: [] });
  const dates = dateRange(addDays(today, -days), addDays(today, -1));
  const sig = (g) => `${g.hs}-${g.as} ${g.end} ${g.type}`;
  const per = {};
  for (const m of Object.keys(SOURCES)) {
    try {
      const games = await fetchRange(m, season, dates);
      per[m] = { ok: true, count: games.length, map: new Map(games.map((g) => [`${g.date}|${g.home}|${g.away}`, sig(g)])) };
    } catch (e) {
      per[m] = { ok: false, error: e.message };
    }
  }
  const keys = new Set(Object.values(per).filter((p) => p.ok).flatMap((p) => [...p.map.keys()]));
  const disagreements = [];
  for (const k of [...keys].sort()) {
    const vals = Object.fromEntries(Object.entries(per).filter(([, p]) => p.ok).map(([m, p]) => [m, p.map.get(k) || 'missing']));
    if (new Set(Object.values(vals)).size > 1) disagreements.push({ game: k, ...vals });
  }
  return {
    range: [dates[0], dates[dates.length - 1]],
    methods: Object.fromEntries(Object.entries(per).map(([m, p]) => [m, p.ok ? { ok: true, games: p.count } : { ok: false, error: p.error }])),
    gamesCompared: keys.size,
    disagreements,
  };
}

module.exports = { runUpdate, verify, SOURCES };
