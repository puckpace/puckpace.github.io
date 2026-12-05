'use strict';
// METHOD 3 — Hockey-Reference season schedule page (HTML scrape). Completely separate from the
// two JSON APIs. One request returns a full season (regular season + playoff tables), so it is
// gentle on their rate limit (they allow ~20 requests/minute; we make one per update).

const { httpGet, sleep } = require('../util');
const { normHR } = require('../teams');

let lastRequest = 0;

async function getSeasonHtml(seasonId) {
  const endYear = Number(seasonId.slice(4));
  const wait = lastRequest + 4000 - Date.now(); // stay far below their limit
  if (wait > 0) await sleep(wait);
  lastRequest = Date.now();
  return httpGet(`https://www.hockey-reference.com/leagues/NHL_${endYear}_games.html`, { as: 'text', retries: 2 });
}

const decode = (s) => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).trim();

function parseTable(html, type, endYear) {
  const games = [];
  const rows = html.match(/<tr[^>]*>[\s\S]*?<\/tr>/g) || [];
  for (const row of rows) {
    if (!row.includes('data-stat="date_game"')) continue;
    const cell = (stat) => {
      const m = row.match(new RegExp(`<t[hd][^>]*data-stat="${stat}"([^>]*)>([\\s\\S]*?)</t[hd]>`));
      return m ? { attrs: m[1], text: decode(m[2]) } : null;
    };
    const date = cell('date_game')?.text;
    const vis = cell('visitor_team_name'), home = cell('home_team_name');
    const vg = cell('visitor_goals')?.text, hg = cell('home_goals')?.text;
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || vg === '' || hg === '' || vg == null || hg == null) continue;
    const code = (c) => (c?.attrs.match(/csk="([A-Z]{2,4})\./) || [])[1];
    const ot = (cell('overtimes')?.text || '').toUpperCase();
    games.push({
      date,
      type,
      home: normHR(code(home), home?.text, endYear),
      away: normHR(code(vis), vis?.text, endYear),
      hs: Number(hg),
      as: Number(vg),
      end: ot.includes('SO') ? 'SO' : ot.includes('OT') ? 'OT' : 'REG',
      src: 'hockeyref',
    });
  }
  return games;
}

async function fetchSeason(seasonId) {
  const endYear = Number(seasonId.slice(4));
  // Some tables are shipped inside HTML comments; unwrap them so they parse like the rest.
  const html = (await getSeasonHtml(seasonId)).replace(/<!--|-->/g, '');
  const split = html.indexOf('id="games_playoffs"');
  const regular = parseTable(split > 0 ? html.slice(0, split) : html, 'R', endYear);
  const playoffs = split > 0 ? parseTable(html.slice(split), 'P', endYear) : [];
  if (!regular.length && !playoffs.length && !html.includes('data-stat="date_game"')) {
    throw new Error('Hockey-Reference page layout not recognized (no games table)');
  }
  return [...regular, ...playoffs];
}

async function fetchDates(dates, seasonId) {
  const want = new Set(dates);
  return (await fetchSeason(seasonId)).filter((g) => want.has(g.date));
}

module.exports = { name: 'hockeyref', label: 'Hockey-Reference schedule page (hockey-reference.com)', fetchSeason, fetchDates };
