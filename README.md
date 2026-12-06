# NHL Points Race

A local web app that charts each NHL team's season game by game: points on the Y axis, games 1–82
on the X axis. A "Road to the Cup" panel shows each team's playoff run toward the 16 wins
needed to win the Stanley Cup. Seasons are cached from 1995-96 to the present.

No dependencies. Needs Node.js 18 or newer.

```
npm run init      # one-time: cache every season (~1,000 requests to the NHL API, a few minutes)
npm start         # http://localhost:3000
```

## Reading the chart

| Y-axis mode | Win (incl. OT/SO win) | OT/SO loss | Regulation loss |
|---|---|---|---|
| **Points** (cumulative) | +2 → 45° up | +1 → half slope (≈26.6°) | flat |
| **vs .500** (points − games) | +1 → 45° up | flat | −1 → 45° down |
| **vs playoff pace** | above/below the pace of the last team that made the playoffs | | |

* **True 45°** locks the axis scale so those angles are exact on screen. The chart still fills the width and adds empty space above and below the lines.
* **Resize** the chart by dragging the bar under the x-axis. Your height is remembered, and double-clicking the bar restores the automatic size. **⤢ Wide chart** moves the Road to the Cup panel below the main chart so the main chart gets the full width.
* Filled dots are OT/SO wins. Hollow dots are OT/SO losses (the "loser point"). Before 2005, ties count as 1 point; before 1999-00, OT losses earned 0 points.
* The dashed gray **playoff line** is the pace of the last team to make the playoffs that season. For the season in progress, it is the average of the last 3 full seasons.
* **Road to the Cup**: a win moves the line up 45°, a loss moves it flat. The shaded bands are the four rounds, 4 wins each. A gold ring means the team won the Cup, and × means it was eliminated.

## Game ticker

The bar across the top lists today's games: start times for games still to come, **LIVE** once a game has started, and the final score afterwards. **Tomorrow** switches to the next day. The time-zone buttons (PST / MST / CST / EST, which become PDT / MDT / CDT / EDT in summer) set both the displayed times and where midnight falls, so they decide which day a game belongs to. The default is Pacific. The pinned team's game is highlighted, and hovering a line in the chart shows that team's next game in the same time zone.

## Comparing teams

* **League / East / West / division** buttons set the teams shown. **Top 5**, **Bottom 5**, **Playoff teams** (or **In playoff spot** for the current season), and **Invert** work within that scope. Top 5 and Bottom 5 rank by points pace (points per game played), so games in hand don't count against a team.
* **★ Set favorites** saves the selected teams. **★ Get favorites** adds them to the current selection without clearing it.
* Drag the thin bar between the team panel and the chart to make the panel wider or narrower. The width is remembered, and double-clicking the bar resets it.
* Click a team to toggle it. **Only** (or Alt+click) shows that team alone. Hover a team, legend chip, or line to highlight it. Click a line or legend chip to pin the highlight, and press Esc to clear it.
* **Compare to past seasons** overlays any team-season as a dashed line. Overlays follow relocations, for example WPG back to ATL and CAR back to HFD. Presets: same teams last season, a team's last 5 seasons, every Cup champion, and the 5 best records.
* **Jersey ribbons**: each team's line is a 3-stripe ribbon, with the primary color down the middle and the stripe color on both sides (Flyers: orange between black, Ducks: orange between white). A stripe that would disappear into the page, such as black in dark mode or white in light mode, gets a thin neutral edge. If two teams would wear the same ribbon, the team lower in the standings switches to its inverted "away" ribbon (stripe color in the middle).
* **Distinct colors** switches up to 8 lines to plain lines in a high-contrast palette.
* **Pan and zoom**: drag the chart with the left mouse button to pan. Zoom with the mouse wheel or the **+** / **−** buttons, or Shift+drag to draw a box to zoom into. Double-click or **Reset zoom** returns to the full season. With True 45° on, zooming keeps the 45° scale, so the view may come out wider than the box you drew. Turn it off to zoom to exactly the box.
* Your view, including the zoom, is saved in the URL. Bookmark it or share the link.

## Data and the 3 scraping methods

All data lives in `data/seasons/<season>.json`, one file per season containing every completed
regular-season and playoff game. `data/status.json` records refresh history.

New results are pulled automatically when the server starts (if the last update is more than 30 minutes old) and then every 60 minutes. You can also refresh from the status menu in the top bar or run `npm run update`. Each source is tried in order until one succeeds:

1. **NHL official API**: `api-web.nhle.com`. Authoritative, includes game ids and playoff rounds.
2. **ESPN scoreboard API**: `site.api.espn.com`. Independent of the NHL's servers.
3. **Hockey-Reference**: the HTML schedule page, one request per season and well under their rate limit.

Every batch is checked before it is saved: it must use known team codes and plausible scores, and a source that returns zero games over 4+ in-season days is treated as suspect and the next source is tried. Records from the official NHL API are never overwritten by a secondary source.

```
npm run update -- --method=espn   # force one source (nhl | espn | hockeyref)
npm run update -- --full          # rescan the whole current season
npm run verify -- --days=14       # cross-check all 3 sources and list disagreements
npm run init -- --force           # rebuild the whole cache
npm run init -- 20232024          # rebuild one season
```

Settings, either as environment variables or in an optional `config.json`: `PORT` (3000),
`REFRESH_MINUTES` (60, use 0 to disable), `SOURCE_ORDER` (`nhl,espn,hockeyref`), and
`FIRST_SEASON` (`19951996`).

## Publishing on GitHub Pages (free, always on)

The site can also run without a server. `npm run build` writes a static copy to `_site/`, where
the `/api/*` responses become plain JSON files and the manual refresh buttons are hidden.

`.github/workflows/update-and-deploy.yml` does this on GitHub every hour (at :17):

1. Runs `scripts/update.js`, trying the NHL API, then ESPN, then Hockey-Reference.
2. If there are new games, commits the changed `data/` files back to the repo.
3. Builds `_site/` and publishes it to GitHub Pages.

It also runs on every push to `main` (deploy only) and from the **Run workflow** button in the
Actions tab. Setup: create a public repo, push this folder, then go to **Settings → Pages →
Build and deployment → Source** and choose **GitHub Actions**.

Notes:
* GitHub may start scheduled jobs a few minutes late.
* GitHub turns off scheduled workflows in a repo with no activity for 60 days. In the off-season,
  turn the workflow back on from the Actions tab if it was paused.
* Visitors' favorites and layout are stored in their own browser (localStorage), as with the local app.
