// Shared season math — loaded by the browser (window.NHLCore) and by Node (require).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NHLCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CUP_WINS = 16;
  const ROUND_NAMES = ['Qualifier', 'Round 1', 'Round 2', 'Conf. Final', 'Cup Final'];

  /** Result code from a team's perspective. */
  function resultOf(g, abbr) {
    const home = g.home === abbr;
    const gf = home ? g.hs : g.as;
    const ga = home ? g.as : g.hs;
    let res;
    if (gf === ga) res = 'T';
    else if (gf > ga) res = g.end === 'SO' ? 'SOW' : g.end === 'OT' ? 'OTW' : 'W';
    else res = g.end === 'SO' ? 'SOL' : g.end === 'OT' ? 'OTL' : 'L';
    return { gf, ga, res, home, opp: home ? g.away : g.home };
  }

  function pointsFor(res, rules) {
    if (res === 'W' || res === 'OTW' || res === 'SOW') return 2;
    if (res === 'T') return 1;
    if (res === 'OTL' || res === 'SOL') return rules && rules.otlPoint === false ? 0 : 1;
    return 0;
  }

  const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : String(a.id || '').localeCompare(String(b.id || '')));

  /** One team's season: regular-season walk + playoff walk + summary. */
  function teamSeason(season, abbr) {
    const rules = season.rules || {};
    const mine = season.games.filter((g) => g.home === abbr || g.away === abbr).sort(byDate);

    let pts = 0, w = 0, l = 0, otl = 0, t = 0, row = 0;
    const reg = [];
    for (const g of mine) {
      if (g.type !== 'R') continue;
      const r = resultOf(g, abbr);
      const p = pointsFor(r.res, rules);
      pts += p;
      if (r.res === 'T') t++;
      else if (r.res.endsWith('W')) { w++; if (r.res !== 'SOW') row++; }
      else if (r.res === 'L') l++;
      else if (rules.otlPoint === false) l++;
      else otl++;
      reg.push({ n: reg.length + 1, date: g.date, ...r, end: g.end, p, pts, w, l, otl, t });
    }

    // Playoffs: rounds from the NHL id when present, else derived from opponent order.
    const po = [];
    let pw = 0, pl = 0, lastOpp = null, derivedRound = 0;
    for (const g of mine) {
      if (g.type !== 'P') continue;
      const r = resultOf(g, abbr);
      if (r.opp !== lastOpp) { derivedRound++; lastOpp = r.opp; }
      const round = g.round != null ? g.round : derivedRound;
      const won = r.gf > r.ga;
      if (round >= 1) { if (won) pw++; else pl++; }
      po.push({ n: po.length + 1, date: g.date, ...r, end: g.end, round, won, wins: pw, losses: pl });
    }
    const real = po.filter((x) => x.round >= 1);
    const maxRound = real.reduce((m, x) => Math.max(m, x.round), 0);
    const cup = pw >= CUP_WINS;
    const lossesInLast = real.filter((x) => x.round === maxRound && !x.won).length;
    const eliminated = !cup && maxRound > 0 && (lossesInLast >= 4 || season.complete);
    let outcome = null;
    if (cup) outcome = 'Won the Stanley Cup';
    else if (eliminated) outcome = `Lost in ${ROUND_NAMES[maxRound]}`;
    else if (maxRound) outcome = `Playing ${ROUND_NAMES[maxRound]}`;
    else if (po.length) outcome = 'Lost qualifying round';

    return {
      abbr, reg, po: po.filter((x) => x.round >= 1), poAll: po,
      record: { gp: reg.length, w, l, otl, t, pts, row },
      playoffs: { wins: pw, losses: pl, round: maxRound, cup, outcome, eliminated, made: real.length > 0 },
    };
  }

  /** Summaries for every team in a season, plus the playoff points cut and Cup winner. */
  function seasonSummary(season) {
    const teams = {};
    let cupWinner = null, cut = null, maxGames = 0;
    for (const abbr of Object.keys(season.teams)) {
      const ts = teamSeason(season, abbr);
      teams[abbr] = { ...ts.record, playoffs: ts.playoffs };
      maxGames = Math.max(maxGames, ts.record.gp);
      if (ts.playoffs.cup) cupWinner = abbr;
      if (ts.playoffs.made) cut = cut == null ? ts.record.pts : Math.min(cut, ts.record.pts);
    }
    return { teams, cupWinner, playoffCut: cut, maxGames };
  }

  return { CUP_WINS, ROUND_NAMES, resultOf, pointsFor, teamSeason, seasonSummary };
});
