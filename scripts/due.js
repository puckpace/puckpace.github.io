#!/usr/bin/env node
'use strict';
// Quick check for the every-5-minutes schedule: is a game result due that we haven't recorded?
// A game is due once it started at least 2h15m ago (the earliest a game is usually over) and its
// result isn't in our data yet. Afternoon and late games are covered alike, from each game's actual
// start time. Once everything is recorded, nothing is due and the full update is skipped.
//
//   node scripts/due.js          prints the decision; in GitHub Actions also writes run=true/false
//
// Games still unrecorded 6 hours after their start (suspended, delayed) are left to the hourly run.

const fs = require('fs');
const store = require('../lib/store');
const { httpGet, todayEastern, addDays } = require('../lib/util');

const EARLIEST_FINISH_MIN = 135; // 2h15m after puck drop
const GIVE_UP_MIN = 360;          // after 6h, stop fast-polling; the hourly run still checks

function decide(run, why) {
  console.log(`${run ? 'RUN' : 'skip'}: ${why}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`);
}

(async () => {
  const today = todayEastern();
  const now = Date.now();
  const recorded = new Map(); // season id -> Set of game ids
  const has = (g) => {
    const sid = String(g.season);
    if (!recorded.has(sid)) recorded.set(sid, new Set((store.readSeason(sid)?.games || []).map((x) => String(x.id))));
    return recorded.get(sid).has(String(g.id));
  };

  const due = [];
  for (const date of [addDays(today, -1), today]) {
    const d = await httpGet(`https://api-web.nhle.com/v1/score/${date}`, { retries: 1, timeoutMs: 15000 });
    for (const g of d.games || []) {
      if (g.gameType !== 2 && g.gameType !== 3) continue;           // preseason, all-star
      if (g.gameScheduleState && g.gameScheduleState !== 'OK') continue; // postponed / cancelled
      const mins = (now - Date.parse(g.startTimeUTC)) / 60000;
      if (mins < EARLIEST_FINISH_MIN || mins > GIVE_UP_MIN) continue;
      if (has(g)) continue;
      due.push(`${g.awayTeam.abbrev}@${g.homeTeam.abbrev} (${g.gameState}, started ${Math.round(mins)} min ago)`);
    }
  }
  if (due.length) decide(true, `${due.length} result(s) due: ${due.join(', ')}`);
  else decide(false, 'no unrecorded games due');
})().catch((e) => {
  // Can't tell: leave it to the hourly run rather than scraping every 5 minutes.
  decide(false, `schedule check failed (${e.message}); the hourly run will cover it`);
});
