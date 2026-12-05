'use strict';
// Settings: defaults < config.json (optional, in project root) < environment variables.

const fs = require('fs');
const path = require('path');

let file = {};
try { file = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8')); } catch { /* optional */ }

const list = (v) => String(v).split(',').map((s) => s.trim()).filter(Boolean);

module.exports = {
  port: Number(process.env.PORT || file.port || 3000),
  // Minutes between automatic refreshes while the server runs (0 disables).
  refreshMinutes: Number(process.env.REFRESH_MINUTES ?? file.refreshMinutes ?? 60),
  // Fallback order for scraping new results.
  sourceOrder: list(process.env.SOURCE_ORDER || file.sourceOrder || 'nhl,espn,hockeyref'),
  // Oldest season cached by `npm run init` (1995-96 = first 82-game season of the modern era).
  firstSeason: String(process.env.FIRST_SEASON || file.firstSeason || '19951996'),
};
