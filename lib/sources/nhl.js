'use strict';
// METHOD 1 — Official NHL web API (api-web.nhle.com). Primary source: authoritative, JSON,
// has game ids, REG/OT/SO, playoff round encoded in the game id, and conference/division data.

const { httpGet, pool, todayEastern } = require('../util');

const BASE = 'https://api-web.nhle.com/v1';
const DONE = new Set(['OFF', 'FINAL']);

function normalize(g) {
  if (!DONE.has(g.gameState) || (g.gameType !== 2 && g.gameType !== 3)) return null;
  const hs = g.homeTeam?.score, as = g.awayTeam?.score;
  if (typeof hs !== 'number' || typeof as !== 'number') return null;
  const id = String(g.id);
  const out = {
    id,
    date: g.gameDate,
    type: g.gameType === 3 ? 'P' : 'R',
    home: g.homeTeam.abbrev,
    away: g.awayTeam.abbrev,
    hs, as,
    end: g.gameOutcome?.lastPeriodType || (g.periodDescriptor?.periodType) || 'REG',
    src: 'nhl',
  };
  // Playoff game id: SSSS 03 RR S G  ->  RR = round (00 = 2020 qualifying round)
  if (out.type === 'P' && id.length === 10) out.round = parseInt(id.slice(6, 8), 10);
  return out;
}

/** All seasons the NHL knows about, with rule flags (ties, OTL point) and standings dates. */
async function listSeasons() {
  const d = await httpGet(`${BASE}/standings-season`);
  return d.seasons.map((s) => ({
    id: String(s.id),
    start: s.standingsStart,
    end: s.standingsEnd,
    ties: !!s.tiesInUse,
    otlPoint: !!s.pointForOTlossInUse,
    conferences: !!s.conferencesInUse,
    wildcard: !!s.wildcardInUse,
  }));
}

/** Teams (with conference/division/logo) as of a date — used to set up each season. */
async function teamsAsOf(isoDate) {
  const date = isoDate > todayEastern() ? 'now' : isoDate;
  const d = await httpGet(`${BASE}/standings/${date}`);
  const teams = {};
  for (const s of d.standings) {
    const a = s.teamAbbrev.default;
    teams[a] = {
      name: s.teamName?.default || a,
      conference: s.conferenceName || 'League',
      division: s.divisionName || 'League',
      logo: s.teamLogo || null,
    };
  }
  return teams;
}

async function teamSeasonGames(abbr, seasonId) {
  const d = await httpGet(`${BASE}/club-schedule-season/${abbr}/${seasonId}`);
  return d.games.map(normalize).filter(Boolean);
}

/** Regular-season games each team is scheduled to play (82, 84, ...), from one team's schedule. */
async function scheduledGames(seasonId, abbr) {
  const d = await httpGet(`${BASE}/club-schedule-season/${abbr}/${seasonId}`);
  return (d.games || []).filter((g) => g.gameType === 2).length;
}

/** Every completed regular-season + playoff game of a season (one request per team). */
async function fetchSeason(seasonId, teamAbbrs) {
  const lists = await pool(teamAbbrs, 4, (a) => teamSeasonGames(a, seasonId));
  const byId = new Map();
  for (const g of lists.flat()) byId.set(g.id, g);
  return [...byId.values()];
}

/** Completed games on specific dates (one request per date). */
async function fetchDates(dates) {
  const lists = await pool(dates, 4, async (date) => {
    const d = await httpGet(`${BASE}/score/${date}`);
    return (d.games || []).map((g) => normalize({ ...g, gameDate: g.gameDate || date })).filter(Boolean);
  });
  return lists.flat();
}

/**
 * The league schedule around now, for the page's game ticker and each team's "next game".
 * Every game (played or not) dated `fromDate`..`toDate` (Eastern game days), plus each team's next
 * two unplayed games, read week by week until every team in `teamAbbrs` has them or `maxWeeks`
 * runs out (season over, long break). Rows: { id, start (UTC ISO), type, home, away } and, once a
 * game is final, hs / as / end.
 */
async function scheduleWindow(fromDate, toDate, teamAbbrs, maxWeeks = 6) {
  const want = new Set(teamAbbrs);
  const count = new Map();
  const byId = new Map();
  let date = fromDate;
  for (let w = 0; w < maxWeeks && date; w++) {
    const d = await httpGet(`${BASE}/schedule/${date}`);
    for (const day of d.gameWeek || []) {
      for (const g of day.games || []) {
        if (g.gameType !== 2 && g.gameType !== 3) continue;                // preseason, all-star
        if (g.gameScheduleState && g.gameScheduleState !== 'OK') continue; // postponed / cancelled
        const home = g.homeTeam?.abbrev, away = g.awayTeam?.abbrev;
        if (!home || !away || !g.startTimeUTC) continue;
        const done = DONE.has(g.gameState);
        const inWindow = day.date >= fromDate && day.date <= toDate;
        const needed = !done && ((count.get(home) || 0) < 2 || (count.get(away) || 0) < 2);
        if (!done) { count.set(home, (count.get(home) || 0) + 1); count.set(away, (count.get(away) || 0) + 1); }
        if (!inWindow && !needed) continue;
        const row = { id: String(g.id), start: g.startTimeUTC, type: g.gameType === 3 ? 'P' : 'R', home, away };
        if (done && typeof g.homeTeam.score === 'number' && typeof g.awayTeam.score === 'number') {
          Object.assign(row, { hs: g.homeTeam.score, as: g.awayTeam.score, end: g.gameOutcome?.lastPeriodType || 'REG' });
        }
        byId.set(row.id, row);
      }
    }
    if (d.gameWeek?.some((x) => x.date >= toDate) && [...want].every((a) => (count.get(a) || 0) >= 2)) break;
    date = d.nextStartDate;
  }
  return [...byId.values()].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
}

module.exports = { name: 'nhl', label: 'NHL official API (api-web.nhle.com)', listSeasons, teamsAsOf, fetchSeason, fetchDates, scheduledGames, scheduleWindow };
