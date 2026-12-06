'use strict';
// The JSON the UI reads. Shared by the live server (server.js) and the static GitHub Pages build
// (scripts/build-static.js) so both serve exactly the same data.

const config = require('./config');
const store = require('./store');
const { SOURCES } = require('./update');
const { TEAMS, FRANCHISE } = require('./teams');

function meta() {
  return {
    teams: Object.fromEntries(Object.entries(TEAMS).map(([a, t]) => [a, { name: t.name, colors: t.colors, franchise: FRANCHISE[a] || a }])),
    // A new season is set up a few weeks before opening night; list it once it has games.
    seasons: store.listSeasonIds().map((id) => store.seasonSummary(id)).filter((s) => s && s.maxGames > 0),
  };
}

function status(extra = {}) {
  return {
    ...store.readStatus(),
    sourceOrder: config.sourceOrder,
    refreshMinutes: config.refreshMinutes,
    sources: Object.fromEntries(Object.entries(SOURCES).map(([k, s]) => [k, s.label])),
    ...extra,
  };
}

module.exports = { meta, status };
