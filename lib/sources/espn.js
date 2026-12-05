'use strict';
// METHOD 2 — ESPN public scoreboard JSON (site.api.espn.com). Independent infrastructure from the
// NHL, structured JSON, per-date. OT/SO is read from the status detail ("Final/OT", "Final/SO")
// with the period number as a backup signal.

const { httpGet, pool, easternDate } = require('../util');
const { normEspn } = require('../teams');

const BASE = 'https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard';

function normalize(ev) {
  const c = ev.competitions?.[0];
  if (!c || !c.status?.type?.completed) return null;
  const seasonType = ev.season?.type ?? c.season?.type;
  if (seasonType !== 2 && seasonType !== 3) return null; // skip preseason / all-star
  const home = c.competitors.find((t) => t.homeAway === 'home');
  const away = c.competitors.find((t) => t.homeAway === 'away');
  if (!home || !away) return null;
  const hs = Number(home.score), as = Number(away.score);
  if (!Number.isFinite(hs) || !Number.isFinite(as)) return null;

  const detail = `${c.status.type.detail || ''} ${c.status.type.shortDetail || ''}`.toUpperCase();
  const period = c.status.period || 3;
  let end = 'REG';
  if (/\bSO\b/.test(detail)) end = 'SO';
  else if (/OT\b/.test(detail)) end = 'OT';
  else if (period >= 5 && seasonType === 2) end = 'SO';
  else if (period >= 4) end = 'OT';

  return {
    date: easternDate(ev.date || c.date),
    type: seasonType === 3 ? 'P' : 'R',
    home: normEspn(home.team.abbreviation),
    away: normEspn(away.team.abbreviation),
    hs, as, end,
    src: 'espn',
  };
}

async function fetchDates(dates) {
  const lists = await pool(dates, 4, async (date) => {
    const d = await httpGet(`${BASE}?dates=${date.replace(/-/g, '')}&limit=100`);
    return (d.events || []).map(normalize).filter(Boolean);
  });
  return lists.flat();
}

module.exports = { name: 'espn', label: 'ESPN scoreboard API (site.api.espn.com)', fetchDates };
