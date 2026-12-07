(() => {
  'use strict';
  const C = window.NHLCore;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const NS = 'http://www.w3.org/2000/svg';

  function S(tag, attrs = {}, parent) {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
    if (parent) parent.appendChild(e);
    return e;
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const fmtDate = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // Validated categorical palette (fixed order, light & dark steps) for "Distinct colors".
  const DISTINCT = {
    light: ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'],
    dark: ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9', '#e66767'],
  };

  const state = {
    season: null, scope: 'd:Pacific', selected: new Set(), overlays: [], mode: 'pace',
    lock: true, markers: true, labels: true, cut: true, distinct: false, pinned: null,
  };
  let META = null;
  const seasonCache = new Map();
  const tsCache = new Map();
  const slotMap = new Map();
  let lastSeries = [];
  let pendingZoom = null;
  let hoverKey = null;

  // ---------------------------------------------------------------- data
  // Static mode (GitHub Pages): the API is a folder of pre-built JSON files next to the page.
  const STATIC = !!(window.NHL_CONFIG && window.NHL_CONFIG.static);
  const api = (p) => (STATIC ? `api/${p}.json` : `/api/${p}`);
  async function fetchJson(url, opts) {
    const r = await fetch(url, opts);
    if (!r.ok) throw new Error(`${r.status} ${url}`);
    return r.json();
  }
  function getSeason(id) {
    if (!seasonCache.has(id)) seasonCache.set(id, fetchJson(api(`season/${id}`)).catch((e) => { seasonCache.delete(id); throw e; }));
    return seasonCache.get(id);
  }
  async function loadMeta() {
    META = await fetchJson(api('meta'));
    META.byId = Object.fromEntries(META.seasons.map((s) => [s.id, s]));
    META.ids = META.seasons.map((s) => s.id).sort();
  }
  const sum = (id) => META.byId[id];
  const yy = (id) => id.slice(6);
  const franchise = (a) => META.teams[a]?.franchise || a;
  const teamName = (a, id) => sum(id)?.teamInfo[a]?.name || META.teams[a]?.name || a;

  /** Regular-season games per team: what was played once a season is over, else the NHL schedule (82, 84, ...). */
  function gamesIn(id) {
    const s = sum(id);
    return s && s.complete && s.maxGames ? s.maxGames : (s && s.scheduled) || 82;
  }
  /** Points-per-game needed to make the playoffs: the season's own last qualifier, else recent average. */
  function paceFor(id) {
    const s = sum(id);
    if (s && s.complete && s.playoffCut && s.maxGames) return s.playoffCut / s.maxGames;
    const prior = META.ids.filter((x) => x < id && sum(x).complete && sum(x).maxGames >= 82 && sum(x).playoffCut).slice(-3);
    if (!prior.length) return 96 / 82;
    return prior.reduce((a, x) => a + sum(x).playoffCut / sum(x).maxGames, 0) / prior.length;
  }

  function teamSeason(season, abbr) {
    const key = `${season.id}:${abbr}:${season.updated}`;
    if (!tsCache.has(key)) tsCache.set(key, C.teamSeason(season, abbr));
    return tsCache.get(key);
  }

  /** Teams currently holding a playoff spot (or that made it, for finished seasons). */
  function playoffSet(id) {
    const s = sum(id);
    const rows = Object.entries(s.teams).map(([a, r]) => ({ a, ...r, conf: s.teamInfo[a]?.conference, div: s.teamInfo[a]?.division }));
    if (s.complete) return new Set(rows.filter((r) => r.playoffs.made).map((r) => r.a));
    const rank = (x, y) => y.pts - x.pts || x.gp - y.gp || y.row - x.row;
    const out = new Set();
    const confs = [...new Set(rows.map((r) => r.conf))];
    const wildcard = id >= '20132014' && id !== '20192020' && id !== '20202021';
    for (const c of confs) {
      const inConf = rows.filter((r) => r.conf === c).sort(rank);
      if (wildcard) {
        const divs = [...new Set(inConf.map((r) => r.div))];
        for (const d of divs) inConf.filter((r) => r.div === d).slice(0, 3).forEach((r) => out.add(r.a));
        inConf.filter((r) => !out.has(r.a)).slice(0, 2).forEach((r) => out.add(r.a));
      } else {
        inConf.slice(0, c === 'League' ? 16 : 8).forEach((r) => out.add(r.a));
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- colors
  const isDark = () => {
    const t = document.documentElement.dataset.theme;
    return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  };
  const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const rgb2hex = (c) => `#${c.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('')}`;
  const mix = (a, b, t) => { const x = hex2rgb(a), y = hex2rgb(b); return rgb2hex(x.map((v, i) => v + (y[i] - v) * t)); };
  const lum = (h) => { const [r, g, b] = hex2rgb(h).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const dist = (a, b) => { const x = hex2rgb(a), y = hex2rgb(b); const rm = (x[0] + y[0]) / 2; return Math.sqrt((2 + rm / 256) * (x[0] - y[0]) ** 2 + 4 * (x[1] - y[1]) ** 2 + (2 + (255 - rm) / 256) * (x[2] - y[2]) ** 2); };


  // ---- jersey ribbons
  // Every team line is a 3-stripe ribbon: primary down the middle, the stripe color on both sides.
  // Theme-aware details:
  //  * a stripe that disappears into the page (black on dark, white on light) gets a hairline of
  //    neutral piping around the ribbon, like the trim on a jersey;
  //  * if two teams would wear the same ribbon, the lower team in the standings changes: first to
  //    its inverted "away" ribbon, then to its primary on a neutral stripe;
  //  * a primary too close to its own stripe gets a neutral stripe so the middle stays readable.
  const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  function assignColors(series) {
    const dark = isDark();
    for (const k of [...slotMap.keys()]) if (!series.some((s) => s.key === k)) slotMap.delete(k);
    if (state.distinct && series.length <= 8) {
      for (const s of series) {
        if (!slotMap.has(s.key)) {
          const used = new Set(slotMap.values());
          let i = 0; while (used.has(i)) i++;
          slotMap.set(s.key, i);
        }
        const c = DISTINCT[dark ? 'dark' : 'light'][slotMap.get(s.key)];
        Object.assign(s, { color: c, ink: c, stripe: null, outer: null, pipe: false, kit: null });
      }
      return;
    }
    const surface = dark ? '#1a1a19' : '#ffffff';
    const neutral = dark ? '#f2f2f2' : '#1c1c1c';
    const pick = (c) => (c && typeof c === 'object' ? c[dark ? 'dark' : 'light'] : c);
    // Higher teams claim their ribbon first; past-season overlays come after this season's teams.
    const ranked = [...series].sort((a, b) => (a.overlay - b.overlay) || (b.ts.record.pts - a.ts.record.pts) || (a.ts.record.gp - b.ts.record.gp));
    const taken = [];
    const same = (u, v) => u.length === v.length && u.every((c, i) => dist(c, v[i]) < 85);
    const seen = {};
    for (const s of ranked) {
      let [p, st, out] = (META.teams[s.abbr]?.colors || ['#777777', '#444444']).map(pick);
      const n = (seen[s.abbr] = (seen[s.abbr] ?? -1) + 1);
      // Same team in several seasons: shade the middle stripe so each season stays tellable.
      if (n > 0) p = mix(p, lum(p) > 0.25 ? '#000000' : '#ffffff', 0.25 + 0.12 * Math.floor((n - 1) / 2));
      // Bands from the middle outwards. Away = the same bands in reverse order.
      const home = out ? [p, st, out] : [p, st];
      const kits = [['home', home], ['away', [...home].reverse()], ['alt', [p, neutral]], ['alt', [neutral, p]]];
      let [kit, bands] = (n > 0 ? kits[0] : kits.find(([, k]) => !taken.some((u) => same(u, k)))) || kits[0];
      bands = [...bands];
      // Only when the two are alike in both brightness AND hue (red vs green is equally bright but obvious).
      if (bands.length === 2 && contrast(bands[0], bands[1]) < 1.35 && dist(bands[0], bands[1]) < 150) bands[1] = lum(bands[0]) > 0.25 ? '#1c1c1c' : '#f2f2f2';
      taken.push(bands);
      const edge = bands[bands.length - 1];
      // `ink`: whichever band shows best on this page, for small marks (hollow rings, ×, pips).
      const ink = [...bands].sort((x, y) => contrast(y, surface) - contrast(x, surface))[0];
      Object.assign(s, { color: bands[0], stripe: bands[1], outer: bands[2] || null, kit, ink: contrast(bands[0], surface) >= 1.8 ? bands[0] : ink, pipe: contrast(edge, surface) < 1.8 });
    }
  }
  /** CSS background for a little ribbon swatch (legend, team list, tables). */
  function ribbonCss(s) {
    if (!s) return '';
    if (!s.stripe) return `background:${s.color}`;
    const pipe = s.pipe ? 'box-shadow:inset 0 0 0 1px var(--pipe);' : '';
    if (s.outer) return `background:linear-gradient(${s.outer} 0 17%, ${s.stripe} 17% 37%, ${s.color} 37% 63%, ${s.stripe} 63% 83%, ${s.outer} 83%);${pipe}`;
    return `background:linear-gradient(${s.stripe} 0 31%, ${s.color} 31% 69%, ${s.stripe} 69%);${pipe}`;
  }
  /** Stroke widths for the ribbon given how many lines share the chart. */
  function ribbonWidth(n) { return n <= 4 ? 8 : n <= 8 ? 7 : n <= 12 ? 6 : n <= 20 ? 5 : 4; }
  /** Draw a path as a ribbon (or a plain line in Distinct-colors mode). */
  function drawRibbon(g, d, s) {
    if (!s.stripe) { S('path', { d, class: 'line', stroke: s.color }, g); return; }
    if (s.pipe) S('path', { d, class: `rb ${s.outer ? 'rp3' : 'rp'}` }, g);
    if (s.outer) {
      S('path', { d, class: 'rb ro', stroke: s.outer }, g);
      S('path', { d, class: 'rb ri', stroke: s.stripe }, g);
      S('path', { d, class: 'rb rc3', stroke: s.color }, g);
      return;
    }
    S('path', { d, class: 'rb rs', stroke: s.stripe }, g);
    S('path', { d, class: 'rb rc', stroke: s.color }, g);
  }
  /** Ribbon widths as CSS variables on an svg, so hover can widen them in CSS. */
  function setRibbonVars(svg, w) {
    svg.style.setProperty('--rw', `${w}px`);
    svg.style.setProperty('--rc', `${Math.max(1.6, Math.round(w * 0.38 * 10) / 10)}px`);
    svg.style.setProperty('--rp', `${w + 2}px`);
    // 3-color ribbons run ~20% wider so all five bands stay readable.
    svg.style.setProperty('--ro', `${Math.round(w * 1.2 * 10) / 10}px`);
    svg.style.setProperty('--rp3', `${Math.round(w * 1.2 * 10) / 10 + 2}px`);
    svg.style.setProperty('--ri', `${Math.round(w * 0.78 * 10) / 10}px`);
    svg.style.setProperty('--rc3', `${Math.max(1.5, Math.round(w * 0.36 * 10) / 10)}px`);
  }

  // ---------------------------------------------------------------- state persistence
  function saveState() {
    const p = new URLSearchParams();
    p.set('s', state.season);
    p.set('sc', state.scope);
    p.set('t', [...state.selected].join(','));
    if (state.overlays.length) p.set('o', state.overlays.map((o) => `${o.season}:${o.abbr}`).join(','));
    p.set('m', state.mode);
    p.set('f', [state.lock, state.markers, state.labels, state.cut, state.distinct].map((b) => (b ? 1 : 0)).join(''));
    if (zoom) p.set('z', [zoom.x0, zoom.x1, zoom.y0, zoom.y1].map((v) => Math.round(v * 10) / 10).join(','));
    const h = p.toString();
    history.replaceState(null, '', `#${h}`);
    try {
      localStorage.setItem('nhlrace', h);
      // Remember whether this was the newest season, so a returning visitor moves on to next season.
      localStorage.setItem('nhlrace-latest', state.season === META.ids[META.ids.length - 1] ? '1' : '0');
    } catch { /* private mode */ }
  }
  function restoreState() {
    let h = location.hash.slice(1);
    const fromLink = !!h;
    let wasLatest = false;
    if (!h) { try { h = localStorage.getItem('nhlrace') || ''; wasLatest = localStorage.getItem('nhlrace-latest') !== '0'; } catch { h = ''; } }
    const p = new URLSearchParams(h);
    const latest = META.ids[META.ids.length - 1];
    state.season = META.byId[p.get('s')] ? p.get('s') : latest;
    // A visitor who was following the current season follows it into the next one (a shared link
    // keeps the season it names). The old zoom doesn't fit a new season, so drop it.
    if (!fromLink && wasLatest && state.season !== latest) { state.season = latest; p.delete('z'); }
    state.scope = p.get('sc') || 'd:Pacific'; // default view: Pacific division, vs playoff pace
    if (p.has('t')) state.selected = new Set(p.get('t').split(',').filter(Boolean));
    else state.selected = null; // = all in scope
    state.overlays = (p.get('o') || '').split(',').filter(Boolean).map((x) => { const [season, abbr] = x.split(':'); return { season, abbr }; })
      .filter((o) => META.byId[o.season]);
    if (['points', 'vs500', 'pace'].includes(p.get('m'))) state.mode = p.get('m');
    const f = p.get('f');
    if (f && f.length === 5) [state.lock, state.markers, state.labels, state.cut, state.distinct] = [...f].map((c) => c === '1');
    const z = (p.get('z') || '').split(',').map(Number);
    pendingZoom = z.length === 4 && z.every(Number.isFinite) && z[1] > z[0] && z[3] > z[2] ? { x0: z[0], x1: z[1], y0: z[2], y1: z[3] } : null;
  }

  // ---------------------------------------------------------------- controls
  function scopeTeams(id = state.season, scope = state.scope) {
    const info = sum(id).teamInfo;
    return Object.keys(info).filter((a) => {
      if (scope === 'League') return true;
      if (scope.startsWith('c:')) return info[a].conference === scope.slice(2);
      if (scope.startsWith('d:')) return info[a].division === scope.slice(2);
      return true;
    });
  }
  function confsAndDivs(id) {
    const info = sum(id).teamInfo;
    const confs = [...new Set(Object.values(info).map((t) => t.conference))].filter((c) => c && c !== 'League').sort();
    const divs = [...new Set(Object.values(info).map((t) => `${t.conference}|${t.division}`))].sort().map((x) => x.split('|')[1]);
    return { confs, divs };
  }

  function buildSeasonSelect() {
    const sel = $('#seasonSelect');
    sel.innerHTML = '';
    for (const id of [...META.ids].reverse()) {
      const s = sum(id);
      let note = '';
      if (!s.complete) note = ' · in progress';
      else if (s.maxGames && s.maxGames < 82) note = ` · ${s.maxGames} GP`;
      const champ = s.cupWinner ? ` · 🏆 ${s.cupWinner}` : '';
      sel.add(new Option(`${s.label}${note}${champ}`, id));
    }
    sel.value = state.season;
    sel.onchange = () => setSeason(sel.value, true);
  }

  function buildScope() {
    const { confs, divs } = confsAndDivs(state.season);
    const valid = ['League', ...confs.map((c) => `c:${c}`), ...divs.map((d) => `d:${d}`)];
    if (!valid.includes(state.scope)) state.scope = 'League';
    const top = $('#scopeTop');
    top.innerHTML = '';
    for (const k of ['League', ...confs.map((c) => `c:${c}`)]) {
      const b = document.createElement('button');
      b.textContent = k === 'League' ? 'League' : k.slice(2).replace(/ern$/, '');
      b.setAttribute('aria-pressed', state.scope === k);
      b.onclick = () => setScope(k);
      top.appendChild(b);
    }
    const dv = $('#scopeDivs');
    dv.innerHTML = '';
    for (const d of divs) {
      const b = document.createElement('button');
      b.textContent = d;
      b.title = d;
      b.setAttribute('aria-pressed', state.scope === `d:${d}`);
      b.onclick = () => setScope(`d:${d}`);
      dv.appendChild(b);
    }
    $('#qPlayoff').textContent = sum(state.season).complete ? 'Playoff teams' : 'In playoff spot';
  }

  function setScope(k) {
    state.scope = k;
    state.selected = new Set(sortByPts(scopeTeams()));
    state.pinned = null;
    buildScope();
    update();
  }

  const sortByPts = (abbrs, id = state.season) => {
    const t = sum(id).teams;
    return [...abbrs].sort((a, b) => (t[b]?.pts ?? 0) - (t[a]?.pts ?? 0) || (t[a]?.gp ?? 0) - (t[b]?.gp ?? 0));
  };
  /** Best to worst by points pace (points per game played), so games in hand don't count against a team. */
  const sortByPace = (abbrs, id = state.season) => {
    const t = sum(id).teams;
    const ppg = (a) => (t[a]?.gp ? t[a].pts / t[a].gp : -1);
    return sortByPts(abbrs, id).sort((a, b) => ppg(b) - ppg(a));
  };

  function buildTeamList() {
    const s = sum(state.season);
    const host = $('#teamList');
    host.innerHTML = '';
    const inScope = scopeTeams();
    const groups = {};
    for (const a of inScope) {
      const t = s.teamInfo[a];
      (groups[`${t.conference}|${t.division}`] ||= []).push(a);
    }
    const seriesOf = Object.fromEntries(lastSeries.filter((x) => !x.overlay).map((x) => [x.abbr, x]));
    for (const g of Object.keys(groups).sort()) {
      const [conf, div] = g.split('|');
      const box = document.createElement('div');
      box.className = 'div-group';
      const members = sortByPts(groups[g]);
      const allOn = members.every((a) => state.selected.has(a));
      box.innerHTML = `<h4><span>${esc(div === 'League' ? 'All teams' : div)}${conf !== 'League' && state.scope === 'League' ? ` · ${esc(conf.replace(/ern$/, ''))}` : ''}</span><button>${allOn ? 'none' : 'all'}</button></h4>`;
      box.querySelector('h4 button').onclick = () => {
        members.forEach((a) => (allOn ? state.selected.delete(a) : state.selected.add(a)));
        update();
      };
      for (const a of members) {
        const r = s.teams[a];
        const on = state.selected.has(a);
        const row = document.createElement('div');
        row.className = `team-row${on ? ' on' : ''}`;
        row.dataset.key = `${state.season}:${a}`;
        row.setAttribute('role', 'checkbox');
        row.setAttribute('aria-checked', on);
        row.tabIndex = 0;
        const logo = logoFor(s.teamInfo[a].logo);
        const otCol = s.rules?.ties ? `${r.t}` : `${r.otl}`;
        const po = r.playoffs;
        const trophy = po.cup ? ' 🏆' : '';
        row.title = `${teamName(a, state.season)}: ${r.w}-${r.l}-${otCol}${s.rules?.ties && s.rules?.otlPoint ? `-${r.otl}` : ''}, ${r.pts} pts in ${r.gp} GP${po.outcome ? ` · ${po.outcome} (${po.wins} playoff wins)` : ''}`;
        row.innerHTML = `<span class="sw" style="${on && seriesOf[a] ? ribbonCss(seriesOf[a]) : ''}"></span>`
          + `${logo ? `<img src="${esc(logo.src)}" alt="" loading="lazy" data-fallback="${esc(logo.fallback)}" onerror="if(this.dataset.fallback){this.src=this.dataset.fallback;this.dataset.fallback=''}else this.style.visibility='hidden'">` : '<span></span>'}`
          + `<span class="nm"><b>${a}</b>${esc(shortName(a))}${trophy}</span>`
          + `<span class="rec">${r.w}-${r.l}-${otCol} <b>${r.pts}</b></span>`
          + '<button class="only" title="Show only this team">Only</button>';
        row.onclick = (e) => {
          if (e.target.classList.contains('only') || e.altKey) state.selected = new Set([a]);
          else if (on) state.selected.delete(a);
          else state.selected.add(a);
          update();
        };
        row.onkeydown = (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); row.click(); } };
        row.onmouseenter = () => on && highlight(row.dataset.key);
        row.onmouseleave = () => highlight(null);
        box.appendChild(row);
      }
      host.appendChild(box);
    }
  }
  // NHL serves a light-background and a dark-background version of each logo. Some light versions
  // (Tampa Bay's is solid navy) vanish on a dark surface, so match the logo to the theme.
  function logoFor(url) {
    if (!url) return null;
    if (!isDark() || !/_light\.svg$/.test(url)) return { src: url, fallback: '' };
    return { src: url.replace(/_light\.svg$/, '_dark.svg'), fallback: url };
  }

  // ----- favorites: Set saves the current selection; Get adds it to whatever is already selected
  const FAV_KEY = 'nhlrace-fav';
  function loadFavs() { try { return JSON.parse(localStorage.getItem(FAV_KEY) || '[]'); } catch { return []; } }
  function flashBtn(btn, text) {
    clearTimeout(btn._t);
    btn.textContent = text;
    btn._t = setTimeout(() => { btn.textContent = btn.dataset.label; }, 1400);
  }
  function refreshFavBtns() {
    const favs = loadFavs();
    const get = $('#favGet');
    get.disabled = !favs.length;
    get.title = favs.length ? `Add to selection: ${favs.join(', ')}` : 'No favorites saved yet';
  }
  function setFavs() {
    const favs = sortByPts([...state.selected]);
    try { localStorage.setItem(FAV_KEY, JSON.stringify(favs)); } catch { /* private mode */ }
    refreshFavBtns();
    flashBtn($('#favSet'), favs.length ? `Saved ${favs.length}` : 'Cleared');
  }
  function getFavs() {
    const teams = sum(state.season).teamInfo;
    const add = loadFavs().filter((a) => teams[a] && !state.selected.has(a));
    add.forEach((a) => state.selected.add(a));
    flashBtn($('#favGet'), add.length ? `Added ${add.length}` : 'Already shown');
    if (add.length) update();
  }

  const shortName = (a) => {
    const n = teamName(a, state.season);
    const two = ['Maple Leafs', 'Red Wings', 'Blue Jackets', 'Golden Knights'].find((x) => n.endsWith(x));
    return two || n.split(' ').slice(-1)[0];
  };

  function quick(q) {
    const inScope = sortByPts(scopeTeams());
    if (q === 'all') state.selected = new Set(inScope);
    if (q === 'none') state.selected = new Set();
    if (q === 'top5') state.selected = new Set(sortByPace(inScope).slice(0, 5));
    if (q === 'bottom5') state.selected = new Set(sortByPace(inScope).slice(-5));
    if (q === 'invert') state.selected = new Set(inScope.filter((a) => !state.selected.has(a)));
    if (q === 'playoff') { const p = playoffSet(state.season); state.selected = new Set(inScope.filter((a) => p.has(a))); }
    state.pinned = null;
    update();
  }

  // ----- overlays (past seasons)
  function buildOverlayControls() {
    const all = new Map();
    for (const id of META.ids) for (const [a, t] of Object.entries(sum(id).teamInfo)) if (!all.has(a) || id > all.get(a).id) all.set(a, { id, name: t.name });
    const teamSel = $('#ovTeam');
    const prev = teamSel.value;
    teamSel.innerHTML = '';
    const current = Object.keys(sum(state.season).teamInfo);
    const sorted = [...all.keys()].sort((a, b) => (current.includes(b) - current.includes(a)) || a.localeCompare(b));
    for (const a of sorted) teamSel.add(new Option(`${a}${current.includes(a) ? '' : ' (former)'}`, a));
    teamSel.value = all.has(prev) ? prev : ([...state.selected][0] || sorted[0]);
    teamSel.onchange = fillOverlaySeasons;
    $('#ovSeason').onchange = labelPresets;
    fillOverlaySeasons();
    $('#ovAdd').onclick = () => {
      const v = $('#ovSeason').value;
      if (!v) return;
      const [season, abbr] = v.split(':');
      addOverlays([{ season, abbr }]);
    };
    $$('#presets button').forEach((b) => (b.onclick = () => preset(b.dataset.p)));
  }
  /** Seasons in which this team's franchise played (follows relocations), newest first. */
  function franchiseSeasons(abbr) {
    const f = franchise(abbr);
    const out = [];
    for (const id of [...META.ids].reverse()) {
      const hit = Object.keys(sum(id).teamInfo).find((a) => a === abbr || franchise(a) === f);
      if (hit) out.push({ season: id, abbr: hit });
    }
    return out;
  }
  function fillOverlaySeasons() {
    const a = $('#ovTeam').value;
    const sel = $('#ovSeason');
    sel.innerHTML = '';
    for (const o of franchiseSeasons(a)) {
      if (o.season === state.season && o.abbr === a) continue;
      const r = sum(o.season).teams[o.abbr];
      const po = r?.playoffs;
      const tag = po?.cup ? ' 🏆' : po?.made ? ` · ${po.wins}W` : '';
      sel.add(new Option(`${sum(o.season).label}${o.abbr !== a ? ` (${o.abbr})` : ''} · ${r?.pts ?? '?'} pts${tag}`, `${o.season}:${o.abbr}`));
    }
    labelPresets();
  }
  /** Name the team and season presets after what's chosen in the boxes, so it's clear what they add. */
  function labelPresets() {
    const a = $('#ovTeam').value;
    const sid = ($('#ovSeason').value || '').split(':')[0];
    const tb = $('#presets [data-p="teambest"]');
    const sb = $('#presets [data-p="seasonbest"]');
    if (tb) tb.textContent = a ? `${a}'s best 5 seasons` : "Team's best 5 seasons";
    if (sb) { sb.textContent = sid ? `Best 5 of ${sum(sid).label}` : 'Best 5 of the season'; sb.disabled = !sid; }
  }
  const pct = (r) => r.pts / (2 * r.gp);
  function addOverlays(list) {
    for (const o of list) {
      if (o.season === state.season && state.selected.has(o.abbr)) continue;
      if (!state.overlays.some((x) => x.season === o.season && x.abbr === o.abbr)) state.overlays.push(o);
    }
    update();
  }
  function preset(p) {
    if (p === 'clear') { state.overlays = []; return update(); }
    if (p === 'history') {
      const a = $('#ovTeam').value;
      return addOverlays(franchiseSeasons(a).filter((o) => o.season < state.season).slice(0, 5));
    }
    if (p === 'champs') {
      return addOverlays(META.ids.filter((id) => sum(id).cupWinner && id !== state.season).map((id) => ({ season: id, abbr: sum(id).cupWinner })));
    }
    if (p === 'teambest') {
      const list = franchiseSeasons($('#ovTeam').value)
        .filter((o) => sum(o.season).complete && sum(o.season).teams[o.abbr]?.gp)
        .map((o) => ({ ...o, pct: pct(sum(o.season).teams[o.abbr]) }));
      return addOverlays(list.sort((x, y) => y.pct - x.pct).slice(0, 5));
    }
    if (p === 'seasonbest') {
      const sid = ($('#ovSeason').value || '').split(':')[0];
      if (!sid) return;
      const list = Object.entries(sum(sid).teams).filter(([, r]) => r.gp).map(([abbr, r]) => ({ season: sid, abbr, pct: pct(r) }));
      return addOverlays(list.sort((x, y) => y.pct - x.pct).slice(0, 5));
    }
  }
  function buildOverlayChips() {
    const host = $('#overlayChips');
    host.innerHTML = '';
    for (const [i, o] of state.overlays.entries()) {
      const s = lastSeries.find((x) => x.overlay && x.season === o.season && x.abbr === o.abbr);
      const chip = document.createElement('span');
      chip.className = 'ochip';
      chip.dataset.key = `${o.season}:${o.abbr}`;
      chip.innerHTML = `<i style="${s ? ribbonCss(s) : 'background:var(--muted)'}"></i>${o.abbr} ${sum(o.season).label}<button aria-label="Remove">×</button>`;
      chip.querySelector('button').onclick = () => { state.overlays.splice(i, 1); update(); };
      chip.onmouseenter = () => highlight(chip.dataset.key);
      chip.onmouseleave = () => highlight(null);
      host.appendChild(chip);
    }
    if (!state.overlays.length) host.innerHTML = '<span class="muted small">Overlay any past team-season as a dashed line, e.g. last year\'s pace or a Cup winner\'s run.</span>';
  }

  // ---------------------------------------------------------------- series
  async function buildSeries() {
    const prim = await getSeason(state.season);
    const out = [];
    const mk = (season, abbr, overlay) => {
      const ts = teamSeason(season, abbr);
      return {
        key: `${season.id}:${abbr}`, abbr, season: season.id, overlay, ts,
        label: overlay ? `${abbr} '${yy(season.id)}` : abbr,
        name: `${season.teams[abbr]?.name || abbr} ${season.label}`,
        pace: paceFor(season.id), G: gamesIn(season.id), complete: season.complete,
        schedule: overlay ? null : season.schedule, played: season.games,
      };
    };
    for (const a of state.selected) if (prim.teams[a]) out.push(mk(prim, a, false));
    const ovSeasons = await Promise.all(state.overlays.map((o) => getSeason(o.season).catch(() => null)));
    state.overlays.forEach((o, i) => {
      const s = ovSeasons[i];
      if (s && s.teams[o.abbr] && !(o.season === state.season && state.selected.has(o.abbr))) out.push(mk(s, o.abbr, true));
    });
    return out;
  }

  const yOf = (s, g) => (state.mode === 'points' ? g.pts : state.mode === 'vs500' ? g.pts - g.n : g.pts - s.pace * g.n);
  const yLabel = () => ({ points: 'Points', vs500: 'Above / below .500  (wins − regulation losses; OT/SO loss = flat)', pace: 'Points above / below playoff pace' }[state.mode]);
  const fmtY = (v) => (state.mode === 'points' ? `${Math.round(v)}` : `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(Math.round(v * 10) / 10)}`);
  const recStr = (s, g) => {
    const ties = sum(s.season)?.rules?.ties;
    return ties ? `${g.w}-${g.l}-${g.t}${g.otl ? `-${g.otl}` : ''}` : `${g.w}-${g.l}-${g.otl}`;
  };
  const resClass = (res) => (res.endsWith('W') ? 'res-W' : res === 'L' ? 'res-L' : 'res-O');
  const resText = (g) => `${g.res.endsWith('W') ? 'W' : g.res === 'T' ? 'T' : 'L'} ${g.gf}–${g.ga}${g.end && g.end !== 'REG' ? ` ${g.end}` : ''}`;

  function niceStep(span, target = 8) {
    const raw = span / target;
    return [1, 2, 5, 10, 20, 25, 50].find((s) => s >= raw) || 50;
  }

  // ---------------------------------------------------------------- main chart
  // zoom = requested view {x0,x1,y0,y1} in data units (null = full view). With "True 45°" the
  // requested box is widened on one axis so both axes keep the same scale.
  let mainGeom = null;
  let zoom = null;
  let drag = null;

  function renderMain(series) {
    const host = $('#mainChart');
    // Hold the chart's height while it's rebuilt: if the page got shorter for a moment, the browser
    // would pull the scroll position up (phones: the page jumped when you pinched the chart).
    if (host.offsetHeight) host.style.minHeight = `${host.offsetHeight}px`;
    host.innerHTML = '';
    const G = series.length ? Math.max(...series.map((s) => s.G)) : 82;
    const primPace = paceFor(state.season);
    const primG = gamesIn(state.season);
    const cutPts = primPace * primG;

    let ymin = 0, ymax = 10;
    for (const s of series) for (const g of s.ts.reg) { const v = yOf(s, g); if (v < ymin) ymin = v; if (v > ymax) ymax = v; }
    if (state.cut) {
      if (state.mode === 'points') ymax = Math.max(ymax, cutPts);
      if (state.mode === 'vs500') ymax = Math.max(ymax, cutPts - primG);
    }
    const fullStep = niceStep(ymax - ymin);
    ymax = Math.ceil((ymax + 1) / fullStep) * fullStep;
    ymin = state.mode === 'points' ? 0 : Math.floor((ymin - 1) / fullStep) * fullStep;

    // Plot size is always taken from the full view, so zooming never resizes the chart.
    const unit = state.mode === 'points' ? 2 : 1;
    const m = { l: 44, r: state.labels ? 56 : 18, t: 12, b: 38 };
    const availW = Math.max(150, host.clientWidth - m.l - m.r);
    const availH = (chartH || autoChartH()) - m.t - m.b;
    let iw = availW, ih = availH;
    if (state.lock) {
      const ppuW = availW / G;
      const need = ((ymax - ymin) / unit) * ppuW;
      if (need <= availH) {
        // Room to spare: keep full width and give the Y axis extra headroom instead of shrinking.
        const extra = (availH / ppuW) * unit - (ymax - ymin);
        if (state.mode === 'points') ymax += extra;
        else { ymin -= extra / 2; ymax += extra / 2; }
      } else {
        // Data is taller than the box (e.g. full past seasons overlaid on a young season): keep the
        // full width and make the chart taller, rather than leaving the right of the box empty.
        ih = need;
      }
    }

    let X0 = 0, X1 = G, Y0 = ymin, Y1 = ymax;
    if (zoom) {
      ({ x0: X0, x1: X1, y0: Y0, y1: Y1 } = zoom);
      if (state.lock) {
        const p = Math.min(iw / (X1 - X0), (ih * unit) / (Y1 - Y0));
        const cx = (X0 + X1) / 2, cy = (Y0 + Y1) / 2, xr = iw / p, yr = (ih * unit) / p;
        X0 = cx - xr / 2; X1 = cx + xr / 2; Y0 = cy - yr / 2; Y1 = cy + yr / 2;
      }
    }
    const zoomed = !!zoom;
    const x = (v) => m.l + ((v - X0) / (X1 - X0)) * iw;
    const y = (v) => m.t + ((Y1 - v) / (Y1 - Y0)) * ih;
    const W = m.l + iw + m.r, H = m.t + ih + m.b;
    const svg = S('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, 'aria-hidden': 'true' }, host);
    const clipRect = S('rect', { x: m.l, y: m.t, width: iw, height: ih }, S('clipPath', { id: 'plotClip' }, S('defs', {}, svg)));
    void clipRect;

    // grid + axes
    const grid = S('g', { class: 'grid' }, svg);
    const ax = S('g', { class: 'axis' }, svg);
    const ystep = niceStep(Y1 - Y0, ih > 500 ? 10 : 8);
    void fullStep;
    for (let v = Math.ceil(Y0 / ystep) * ystep; v <= Y1 + 1e-9; v += ystep) {
      S('line', { x1: m.l, x2: m.l + iw, y1: y(v), y2: y(v), class: v === 0 && state.mode !== 'points' ? 'zero' : null }, grid);
      S('text', { x: m.l - 6, y: y(v) + 4, 'text-anchor': 'end' }, ax).textContent = state.mode === 'points' ? v : fmtY(v);
    }
    const xt = [];
    if (!zoomed) { for (let v = 0; v <= G; v += 10) xt.push(v); if (G % 10) xt.push(G); }
    else { const xs = niceStep(X1 - X0, 10); for (let v = Math.max(0, Math.ceil(X0 / xs) * xs); v <= X1 + 1e-9; v += xs) xt.push(v); }
    for (const v of xt) {
      S('line', { x1: x(v), x2: x(v), y1: m.t, y2: m.t + ih }, grid);
      if (zoomed || G - v >= 4 || v === G) S('text', { x: x(v), y: m.t + ih + 15, 'text-anchor': 'middle' }, ax).textContent = v;
    }
    S('line', { x1: m.l, x2: m.l + iw, y1: m.t + ih, y2: m.t + ih, class: 'base' }, ax);
    S('text', { x: m.l + iw / 2, y: H - 4, 'text-anchor': 'middle', class: 'axis-title' }, svg).textContent = 'Game number';
    S('text', { x: 12, y: m.t + ih / 2, transform: `rotate(-90 12 ${m.t + ih / 2})`, 'text-anchor': 'middle', class: 'axis-title' }, svg).textContent = yLabel();

    const plot = S('g', { 'clip-path': 'url(#plotClip)' }, svg);

    // playoff line
    if (state.cut) {
      const s = sum(state.season);
      const what = s.complete ? `Last team in: ${s.playoffCut} pts` : `Playoff pace ≈ ${Math.round(cutPts)} pts`;
      const x2 = primG;
      const y2 = state.mode === 'points' ? cutPts : state.mode === 'vs500' ? cutPts - primG : 0;
      S('line', { x1: x(0), y1: y(0), x2: x(x2), y2: y(y2), class: 'cutline' }, plot);
      const lbl = S('text', { x: Math.min(x(x2), m.l + iw), y: y(Math.min(y2, Y1)) + 16, 'text-anchor': 'end', class: 'cut-label' }, plot);
      lbl.textContent = state.mode === 'pace'
        ? `Playoff pace (${s.complete ? `last team in: ${s.playoffCut} pts` : `≈ ${Math.round(cutPts)} pts`})`
        : what;
    }

    // series (lines clipped to the plot; end labels drawn outside the clip)
    const layer = S('g', {}, plot);
    const labelLayer = S('g', {}, svg);
    const labels = [];
    const showMarks = state.markers && series.length <= 10;
    // Thinner ribbons on small plots (phones) so 82 games of zig-zag don't turn into a blob.
    const rw = clamp(Math.min(ribbonWidth(series.length), iw / 45), 3, 8);
    setRibbonVars(svg, rw);
    const ribbons = series.some((s) => s.stripe);
    const markR = Math.max(zoomed ? clamp(3.2 * Math.sqrt(G / (X1 - X0)), 3.2, 6) : 3.2, ribbons ? rw / 2 + 0.8 : 0);
    const inView = (px, py) => px >= m.l - 0.5 && px <= m.l + iw + 0.5 && py >= m.t - 0.5 && py <= m.t + ih + 0.5;
    for (const s of series) {
      const g = S('g', { class: `series${s.overlay ? ' ov' : ''}`, 'data-key': s.key }, layer);
      if (!s.ts.reg.length) continue;
      let d = `M${x(0)},${y(0)}`;
      for (const p of s.ts.reg) d += `L${x(p.n).toFixed(1)},${y(yOf(s, p)).toFixed(1)}`;
      drawRibbon(g, d, s);
      if (showMarks) {
        for (const p of s.ts.reg) {
          if (p.end === 'REG' && p.res !== 'T') continue;
          const won = p.res.endsWith('W');
          // Hollow = OT/SO loss. Stroke goes in `style` so it beats the stylesheet rule.
          // Wins: a puck in the team's colors. Losses: hollow ring. Sized to sit over the ribbon.
          S('circle', { cx: x(p.n), cy: y(yOf(s, p)), r: won ? markR : markR + 0.2, class: `mk${won ? '' : ' hollow'}`, fill: s.color, style: won ? (s.stripe ? `stroke:${s.stripe};stroke-width:1.5` : null) : `stroke:${s.ink}` }, g);
        }
      }
      const last = s.ts.reg[s.ts.reg.length - 1];
      const ex = x(last.n), ey = y(yOf(s, last));
      // A filled end dot would read as an "OT/SO win" mark (and hide a last-game OT-loss ring),
      // so only cap the line when OT/SO marks are off. Lines have round caps either way.
      if (!showMarks) S('circle', { cx: ex, cy: ey, r: s.stripe ? rw / 2 + 1 : 3.5, fill: s.color, class: 'endcap', style: s.stripe ? `stroke:${s.stripe};stroke-width:2` : null }, g);
      if (state.labels && series.length <= 16 && inView(ex, ey)) {
        const lg = S('g', { class: `series${s.overlay ? ' ov' : ''}`, 'data-key': s.key }, labelLayer);
        labels.push({ s, g: lg, x: ex + 6, y: ey + 4 });
      }
    }
    labels.sort((a, b) => a.y - b.y);
    for (let i = 0; i < labels.length; i++) {
      for (let j = 0; j < i; j++) {
        if (Math.abs(labels[i].x - labels[j].x) < 44 && labels[i].y - labels[j].y < 12) labels[i].y = labels[j].y + 12;
      }
    }
    for (const l of labels) S('text', { x: l.x, y: l.y, class: 'lbl' }, l.g).textContent = l.s.label;

    if (!series.length) {
      S('text', { x: m.l + iw / 2, y: m.t + ih / 2, 'text-anchor': 'middle', class: 'po-empty' }, svg).textContent = 'Pick teams on the left, or add a past season to compare.';
    }

    const cross = S('line', { y1: m.t, y2: m.t + ih, class: 'crosshair', visibility: 'hidden' }, svg);
    const box = S('rect', { class: 'zoombox', visibility: 'hidden' }, svg);
    const hit = S('rect', { x: m.l, y: m.t, width: iw, height: ih, class: 'hitarea pannable' }, svg);
    // Touch: while zoomed, the chart owns one-finger drags (pan); otherwise vertical swipes scroll the page.
    host.classList.toggle('zoomed', !!zoomed);
    mainGeom = { x, y, G, m, iw, ih, X0, X1, Y0, Y1, full: { x0: 0, x1: G, y0: ymin, y1: ymax } };

    // zoom controls
    const ctl = $('#zoomCtl');
    ctl.innerHTML = `${zoomed ? '<button data-z="reset" title="Back to the full season (double-click the chart)">Reset zoom</button>' : `<span class="zoom-hint">${TOUCH ? 'Pinch to zoom · tap a line for details' : 'Drag to pan · Shift+drag to zoom · wheel zooms'}</span>`}`
      + '<button data-z="in" title="Zoom in (mouse wheel)">+</button><button data-z="out" title="Zoom out (mouse wheel)">−</button>';
    ctl.onclick = (e) => {
      const z = e.target.dataset.z;
      if (z === 'reset') setZoom(null);
      else if (z) zoomAt((X0 + X1) / 2, (Y0 + Y1) / 2, z === 'in' ? 1 / 1.5 : 1.5);
    };

    const handle = document.createElement('div');
    handle.className = 'resize-handle';
    handle.title = 'Drag to resize the chart · double-click for automatic size';
    handle.innerHTML = '<span></span>';
    handle.addEventListener('pointerdown', (e) => { if (e.button === 0) startResize(e, m.t + ih + m.b); });
    handle.addEventListener('dblclick', () => { chartH = null; try { localStorage.removeItem('nhlrace-h'); } catch { /* ignore */ } renderMain(lastSeries); highlight(null); });
    host.appendChild(handle);
    host.style.minHeight = '';

    const local = (e) => { const r = svg.getBoundingClientRect(); return { px: e.clientX - r.left, py: e.clientY - r.top }; };
    const toData = (px, py) => ({ dx: X0 + ((px - m.l) / iw) * (X1 - X0), dy: Y1 - ((py - m.t) / ih) * (Y1 - Y0) });

    hit.addEventListener('mousemove', (e) => { if (!drag) onMainMove(e, svg, cross, series); });
    hit.addEventListener('mouseleave', () => { if (drag) return; cross.setAttribute('visibility', 'hidden'); hideTip(); highlight(null); });
    hit.addEventListener('dblclick', (e) => { e.preventDefault(); setZoom(null); });
    hit.addEventListener('wheel', (e) => {
      e.preventDefault();
      const { px, py } = local(e);
      const { dx, dy } = toData(px, py);
      zoomAt(dx, dy, e.deltaY < 0 ? 1 / 1.2 : 1.2);
    }, { passive: false });
    hit.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const { px, py } = local(e);
      drag = { sx: px, sy: py, cx: e.clientX, cy: e.clientY, pan: !e.shiftKey, moved: false, dom: { X0, X1, Y0, Y1 }, box, iw, ih, m, toData };
      hideTip();
      document.body.classList.add(drag.pan ? 'panning' : 'boxing');
      window.addEventListener('mousemove', onDragMove);
      window.addEventListener('mouseup', onDragEnd, { once: true });
    });
  }

  // ----- user-resizable chart height (remembered per browser)
  let chartH = null;
  try { chartH = Number(localStorage.getItem('nhlrace-h')) || null; } catch { /* ignore */ }
  // Phones: size from the chart's width (a tall narrow plot under True 45° is mostly empty headroom).
  const autoChartH = () => {
    const w = $('#mainChart')?.clientWidth || window.innerWidth;
    return w < 640 ? clamp(Math.round(w * 1.1), 320, window.innerHeight - 140) : clamp(window.innerHeight - 250, 320, 900);
  };
  function startResize(e, startH) {
    e.preventDefault();
    const y0 = e.clientY;
    let raf = 0;
    document.body.classList.add('resizing');
    const move = (ev) => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        chartH = clamp(startH + ev.clientY - y0, 260, 2400);
        renderMain(lastSeries);
        highlight(null);
      });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', () => {
      window.removeEventListener('pointermove', move);
      document.body.classList.remove('resizing');
      try { localStorage.setItem('nhlrace-h', String(Math.round(chartH))); } catch { /* ignore */ }
    }, { once: true });
  }

  function setZoom(z) {
    zoom = z;
    saveState();
    renderMain(lastSeries);
    highlight(null);
  }

  /** Zoom by `factor` (<1 = in) keeping data point (cx, cy) fixed under the cursor. */
  function zoomAt(cx, cy, factor) {
    const { X0, X1, Y0, Y1, full } = mainGeom;
    const nz = { x0: cx - (cx - X0) * factor, x1: cx + (X1 - cx) * factor, y0: cy - (cy - Y0) * factor, y1: cy + (Y1 - cy) * factor };
    if (nz.x1 - nz.x0 >= full.x1 - full.x0 - 1e-6 && factor > 1) return setZoom(null);
    if (nz.x1 - nz.x0 < 3) return; // max zoom: ~3 games across
    setZoom(nz);
  }

  function onDragMove(e) {
    const d = drag;
    if (!d) return;
    const mx = e.clientX - d.cx, my = e.clientY - d.cy;
    if (!d.moved && Math.hypot(mx, my) < 5) return;
    d.moved = true;
    if (d.pan) {
      if (d.raf) return;
      d.raf = requestAnimationFrame(() => {
        d.raf = 0;
        const { X0, X1, Y0, Y1 } = d.dom;
        const sx = (-(e.clientX - d.cx) / d.iw) * (X1 - X0), sy = ((e.clientY - d.cy) / d.ih) * (Y1 - Y0);
        zoom = { x0: X0 + sx, x1: X1 + sx, y0: Y0 + sy, y1: Y1 + sy };
        renderMain(lastSeries);
        highlight(null);
      });
      return;
    }
    const x1 = clamp(d.sx + mx, d.m.l, d.m.l + d.iw), y1 = clamp(d.sy + my, d.m.t, d.m.t + d.ih);
    d.box.setAttribute('x', Math.min(d.sx, x1));
    d.box.setAttribute('y', Math.min(d.sy, y1));
    d.box.setAttribute('width', Math.abs(x1 - d.sx));
    d.box.setAttribute('height', Math.abs(y1 - d.sy));
    d.box.setAttribute('visibility', 'visible');
    d.ex = x1; d.ey = y1;
  }

  function onDragEnd() {
    window.removeEventListener('mousemove', onDragMove);
    const d = drag;
    drag = null;
    document.body.classList.remove('panning', 'boxing');
    if (!d) return;
    if (!d.moved) { if (hoverKey) pin(hoverKey); return; }
    if (d.pan) { saveState(); return; }
    d.box.setAttribute('visibility', 'hidden');
    if (Math.abs(d.ex - d.sx) < 8 || Math.abs(d.ey - d.sy) < 8) return;
    const a = d.toData(Math.min(d.sx, d.ex), Math.min(d.sy, d.ey));
    const b = d.toData(Math.max(d.sx, d.ex), Math.max(d.sy, d.ey));
    if (b.dx - a.dx < 3) { const c = (a.dx + b.dx) / 2; a.dx = c - 1.5; b.dx = c + 1.5; }
    setZoom({ x0: a.dx, x1: b.dx, y0: b.dy, y1: a.dy });
  }

  // ----- touch: pinch to zoom, one-finger pan when zoomed, double-tap to reset.
  // Bound once on #mainChart (which persists) because the svg inside is rebuilt on every render.
  const TOUCH = matchMedia('(pointer: coarse)').matches;
  function bindTouch() {
    const host = $('#mainChart');
    let g = null; // active gesture
    let lastTap = 0;
    const plotPt = (t) => { const r = host.querySelector('svg').getBoundingClientRect(); return { px: t.clientX - r.left, py: t.clientY - r.top }; };
    const toData = (px, py, d) => ({ dx: d.X0 + ((px - d.m.l) / d.iw) * (d.X1 - d.X0), dy: d.Y1 - ((py - d.m.t) / d.ih) * (d.Y1 - d.Y0) });
    const mid = (a, b) => ({ clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 });
    const spread = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const snap = () => { const { X0, X1, Y0, Y1, m, iw, ih, full } = mainGeom; return { X0, X1, Y0, Y1, m, iw, ih, full }; };
    let raf = 0;
    const paint = (z) => {
      zoom = z;
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; renderMain(lastSeries); highlight(null); });
    };
    // Finish any pending redraw first, so a new gesture starts from what's actually on screen.
    const flush = () => { if (raf) { cancelAnimationFrame(raf); raf = 0; renderMain(lastSeries); highlight(null); } };
    const start = (e) => {
      flush();
      const ts = e.touches;
      if (ts.length === 2) {
        const c = plotPt(mid(ts[0], ts[1]));
        const d = snap();
        g = { type: 'pinch', d, d0: spread(ts[0], ts[1]), anchor: toData(c.px, c.py, d) };
        hideTip();
      } else if (ts.length === 1) {
        g = { type: 'one', d: snap(), x: ts[0].clientX, y: ts[0].clientY, moved: false };
      }
    };
    // Touch events keep going to the element the finger first landed on, even after a re-render
    // removes it from the page (and then they no longer bubble up to #mainChart). So listen on that
    // element directly for the rest of the gesture, and on the host for anything still attached.
    const seen = new WeakSet();
    const targets = new Set();
    const once = (fn) => (e) => { if (seen.has(e)) return; seen.add(e); fn(e); };
    const listen = (el) => {
      if (targets.has(el)) return;
      targets.add(el);
      el.addEventListener('touchmove', onMove, { passive: false });
      el.addEventListener('touchend', onEnd);
      el.addEventListener('touchcancel', onCancel);
    };
    const release = () => {
      for (const el of targets) {
        if (el === host) continue;
        el.removeEventListener('touchmove', onMove);
        el.removeEventListener('touchend', onEnd);
        el.removeEventListener('touchcancel', onCancel);
      }
      targets.clear();
      targets.add(host);
    };
    host.addEventListener('touchstart', (e) => {
      if (e.target.closest && e.target.closest('.resize-handle')) return;
      listen(e.target);
      start(e);
    }, { passive: true });
    const onMove = once((e) => {
      if (!g || !mainGeom) return;
      const ts = e.touches;
      if (g.type === 'pinch' && ts.length === 2) {
        e.preventDefault();
        const { d } = g;
        const f = clamp(g.d0 / Math.max(10, spread(ts[0], ts[1])), 0.05, 20);
        const w = (d.X1 - d.X0) * f, h = (d.Y1 - d.Y0) * f;
        if (f > 1 && w >= d.full.x1 - d.full.x0) return paint(null);
        if (w < 3) return;
        // Keep the data point that started under the fingers under the fingers (pinch + two-finger pan).
        const c = plotPt(mid(ts[0], ts[1]));
        const fx = (c.px - d.m.l) / d.iw, fy = (c.py - d.m.t) / d.ih;
        const x0 = g.anchor.dx - fx * w, y1 = g.anchor.dy + fy * h;
        return paint({ x0, x1: x0 + w, y0: y1 - h, y1 });
      }
      if (g.type === 'one' && ts.length === 1) {
        const mx = ts[0].clientX - g.x, my = ts[0].clientY - g.y;
        if (!g.moved && Math.hypot(mx, my) < 8) return;
        g.moved = true;
        // Not zoomed: leave vertical swipes to the page; a sideways drag pans the season.
        if (!zoom && !g.pan) { if (Math.abs(my) > Math.abs(mx)) { g = null; return; } }
        if (!e.cancelable) return;
        e.preventDefault();
        g.pan = true;
        hideTip();
        const { d } = g;
        const sx = (-mx / d.iw) * (d.X1 - d.X0), sy = (my / d.ih) * (d.Y1 - d.Y0);
        paint({ x0: d.X0 + sx, x1: d.X1 + sx, y0: d.Y0 + sy, y1: d.Y1 + sy });
      }
    });
    const onEnd = once((e) => {
      if (!e.touches.length) setTimeout(release, 0);
      if (g && (g.type === 'pinch' || g.pan)) { flush(); saveState(); }
      if (g && g.type === 'one' && !g.moved) {
        const now = Date.now();
        if (now - lastTap < 320 && zoom) { e.preventDefault(); lastTap = 0; setZoom(null); g = null; return; }
        lastTap = now;
      }
      // Lifting one finger of a pinch: continue as a one-finger pan from here.
      g = null;
      if (e.touches.length) start(e);
    });
    const onCancel = once((e) => { g = null; if (!e.touches.length) setTimeout(release, 0); });
    targets.add(host);
    host.addEventListener('touchmove', onMove, { passive: false });
    host.addEventListener('touchend', onEnd);
    host.addEventListener('touchcancel', onCancel);
  }

  function onMainMove(e, svg, cross, series) {
    const { x, y, G, m, iw, X0, X1 } = mainGeom;
    const r = svg.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const n = clamp(Math.round(X0 + ((mx - m.l) / iw) * (X1 - X0)), 1, G);
    cross.setAttribute('x1', x(n)); cross.setAttribute('x2', x(n)); cross.setAttribute('visibility', 'visible');
    const at = series.map((s) => ({ s, p: s.ts.reg[n - 1] })).filter((o) => o.p);
    let best = null, bd = Infinity;
    for (const o of at) { const d = Math.abs(y(yOf(o.s, o.p)) - my); if (d < bd) { bd = d; best = o; } }
    // A pinned team wins the detail section whenever its line is within reach, so lines that
    // cross or overlap it can't steal the hover.
    const pinned = state.pinned && at.find((o) => o.s.key === state.pinned);
    if (pinned) { const d = Math.abs(y(yOf(pinned.s, pinned.p)) - my); if (d < 36) { bd = d; best = pinned; } }
    hoverKey = best && bd < 36 ? best.s.key : null;
    highlight(hoverKey);
    // Only the pinned (or else the hovered) team's game: listing every team made the tooltip too busy.
    // Away from every line there is nothing to say, so no tooltip.
    if (!best || !hoverKey) return hideTip();
    let html = `<div class="tt-head">After game ${n}</div>`;
    const p = best.p, s = best.s;
    html += `<div class="tt-game"><b>${esc(s.name)}</b><br>${fmtDate(p.date)} ${p.home ? 'vs' : '@'} ${p.opp} · <span class="${resClass(p.res)}">${resText(p)}</span>`
      + `<br>Record ${recStr(s, p)} · <b>${p.pts} pts in ${p.n} GP</b>${state.mode === 'vs500' ? ` · ${fmtY(yOf(s, p))} vs .500` : state.mode === 'pace' ? ` · ${fmtY(yOf(s, p))} vs pace` : ''}</div>`;
    const nx = nextGame(s);
    if (nx) html += `<div class="tt-next">Next: ${nx}</div>`;
    showTip(html, e.clientX, e.clientY);
  }

  /** A team's next unplayed game from the season's schedule, e.g. "Sat, Dec 12 @ BOS · 7:00 PM PST". */
  function nextGame(s) {
    if (!s.schedule || !s.schedule.length) return null;
    const done = new Set(s.played.map((g) => String(g.id)));
    const stale = Date.now() - 6 * 3600e3; // started over 6h ago with no result: not "next" any more
    const g = s.schedule.find((u) => (u.home === s.abbr || u.away === s.abbr) && u.hs == null && !done.has(u.id) && Date.parse(u.start) > stale);
    if (!g) return null;
    const t = new Date(g.start);
    const tz = TZ[tickerTz].zone;
    const day = t.toLocaleDateString('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric' });
    const time = t.toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
    const live = t <= new Date() ? ' · <b>in progress</b>' : '';
    return `${day} ${g.home === s.abbr ? 'vs' : '@'} ${g.home === s.abbr ? g.away : g.home} · ${time}${live}`;
  }

  // ---------------------------------------------------------------- game ticker
  // Today's (or tomorrow's) games across the top. "Today" runs midnight to midnight in the chosen
  // time zone (Pacific by default, so a 7 PM Pacific game is still tonight's), and times show in it.
  const TZ = {
    pt: { zone: 'America/Los_Angeles' }, mt: { zone: 'America/Denver' },
    ct: { zone: 'America/Chicago' }, et: { zone: 'America/New_York' },
  };
  let tickerTz = 'pt', tickerDay = 0, tickerSeason = null;
  const tzAbbr = (zone, d = new Date()) => new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' })
    .formatToParts(d).find((x) => x.type === 'timeZoneName').value; // PST / PDT, MST / MDT, ...
  const dayIn = (zone, d) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

  function renderTicker() {
    const box = $('#ticker');
    const sched = tickerSeason && tickerSeason.schedule;
    if (!sched) { box.hidden = true; return; }
    box.hidden = false;
    const zone = TZ[tickerTz].zone;
    $$('#tickerTz button').forEach((b) => { b.textContent = tzAbbr(TZ[b.dataset.tz].zone); b.setAttribute('aria-pressed', b.dataset.tz === tickerTz); });
    $$('#tickerDay button').forEach((b) => b.setAttribute('aria-pressed', Number(b.dataset.day) === tickerDay));
    const want = dayIn(zone, new Date(Date.now() + tickerDay * 864e5));
    const recorded = new Map(tickerSeason.games.map((g) => [String(g.id), g]));
    const pinnedAbbr = state.pinned && state.pinned.startsWith(`${tickerSeason.id}:`) ? state.pinned.split(':')[1] : null;
    const games = sched.filter((g) => dayIn(zone, new Date(g.start)) === want);
    const item = (g) => {
      const r = g.hs != null ? g : recorded.get(g.id);
      const t = new Date(g.start);
      let a = `<b>${g.away}</b>`, h = `<b>${g.home}</b>`, tail;
      if (r && r.hs != null) {
        const aw = r.as > r.hs;
        a = `<b>${g.away}</b> <span class="${aw ? 'win' : ''}">${r.as}</span>`;
        h = `<b>${g.home}</b> <span class="${aw ? '' : 'win'}">${r.hs}</span>`;
        tail = `<span class="when">F${r.end && r.end !== 'REG' ? `/${r.end}` : ''}</span>`;
      } else if (t <= new Date()) tail = '<span class="live">LIVE</span>';
      else tail = `<span class="when">${t.toLocaleTimeString('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M$/, '')}</span>`;
      const mine = pinnedAbbr && (g.home === pinnedAbbr || g.away === pinnedAbbr);
      return `<span class="ticker-game${mine ? ' mine' : ''}">${a} @ ${h}${tail}</span>`;
    };
    const track = $('#tickerTrack');
    track.classList.remove('run');
    if (!games.length) { track.innerHTML = `<span class="ticker-empty">No games ${tickerDay ? 'tomorrow' : 'today'}</span>`; return; }
    const once = games.map(item).join('');
    track.innerHTML = once;
    // Scroll only when the games don't fit; two copies make the loop seamless.
    const w = track.scrollWidth;
    if (w > $('#tickerView').clientWidth) {
      track.innerHTML = once + once;
      track.style.setProperty('--ticker-dur', `${Math.max(20, w / 40)}s`);
      track.classList.add('run');
    }
  }
  async function loadTicker(fresh) {
    const id = META.ids[META.ids.length - 1];
    try {
      tickerSeason = fresh ? await fetchJson(api(`season/${id}`), { cache: 'no-cache' }) : await getSeason(id);
    } catch { /* keep what we had */ }
    renderTicker();
  }
  function initTicker() {
    try { const t = localStorage.getItem('nhlrace-tz'); if (TZ[t]) tickerTz = t; } catch { /* ignore */ }
    $('#tickerTz').innerHTML = Object.keys(TZ).map((k) => `<button type="button" data-tz="${k}"></button>`).join('');
    $('#tickerTz').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      tickerTz = b.dataset.tz;
      try { localStorage.setItem('nhlrace-tz', tickerTz); } catch { /* ignore */ }
      renderTicker();
    });
    $('#tickerDay').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      tickerDay = Number(b.dataset.day);
      renderTicker();
    });
    window.addEventListener('resize', debounce(renderTicker, 200));
    loadTicker(false);
    setInterval(renderTicker, 60000);              // LIVE flags, midnight rollover
    setInterval(() => loadTicker(true), 10 * 60000); // new scores and times
  }

  // ---------------------------------------------------------------- playoff chart
  function renderPO(series) {
    const host = $('#poChart');
    host.innerHTML = '';
    const X = 28, Y = C.CUP_WINS;
    const m = { l: 26, r: 8, t: 8, b: 30 };
    const iw = clamp(host.clientWidth - m.l - m.r, 150, 560);
    const ppu = iw / X, ih = ppu * Y;
    const x = (v) => m.l + v * ppu, y = (v) => m.t + (Y - v) * ppu;
    const W = m.l + iw + m.r, H = m.t + ih + m.b;
    const svg = S('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, 'aria-hidden': 'true' }, host);
    const names = ['Round 1', 'Round 2', 'Conf. Final', 'Cup Final'];
    for (let r = 0; r < 4; r++) {
      if (r % 2 === 0) S('rect', { x: m.l, y: y(r * 4 + 4), width: iw, height: 4 * ppu, class: 'round-band' }, svg);
      S('text', { x: m.l + iw - 4, y: y(r * 4) - 4, 'text-anchor': 'end', class: 'round-label' }, svg).textContent = names[r];
    }
    const ax = S('g', { class: 'axis' }, svg);
    for (const v of [0, 4, 8, 12, 16]) S('text', { x: m.l - 5, y: y(v) + 4, 'text-anchor': 'end' }, ax).textContent = v;
    for (const v of [0, 7, 14, 21, 28]) S('text', { x: x(v), y: m.t + ih + 14, 'text-anchor': 'middle' }, ax).textContent = v;
    S('line', { x1: m.l, x2: m.l + iw, y1: y(0), y2: y(0), class: 'base' }, ax);
    S('text', { x: m.l + iw / 2, y: H - 3, 'text-anchor': 'middle', class: 'axis-title' }, svg).textContent = 'Playoff game';
    S('line', { x1: m.l, x2: m.l + iw, y1: y(16), y2: y(16), class: 'finish' }, svg);

    const withPO = series.filter((s) => s.ts.po.length);
    setRibbonVars(svg, Math.max(4, ribbonWidth(withPO.length) - 2));
    const layer = S('g', {}, svg);
    for (const s of withPO) {
      const g = S('g', { class: `series${s.overlay ? ' ov' : ''}`, 'data-key': s.key }, layer);
      let d = `M${x(0)},${y(0)}`;
      for (const p of s.ts.po) d += `L${x(p.n)},${y(p.wins)}`;
      drawRibbon(g, d, s);
      const last = s.ts.po[s.ts.po.length - 1];
      const cx = x(last.n), cy = y(last.wins);
      if (s.ts.playoffs.cup) {
        S('circle', { cx, cy, r: 6, fill: 'none', stroke: 'var(--gold)', 'stroke-width': 2 }, g);
        S('circle', { cx, cy, r: 3.5, fill: s.color, class: 'endcap' }, g);
      } else if (s.ts.playoffs.eliminated) {
        S('path', { d: `M${cx - 3.5},${cy - 3.5}L${cx + 3.5},${cy + 3.5}M${cx + 3.5},${cy - 3.5}L${cx - 3.5},${cy + 3.5}`, stroke: s.ink, 'stroke-width': 2.2, 'stroke-linecap': 'round' }, g);
      } else {
        S('circle', { cx, cy, r: 3.5, fill: s.color, class: 'endcap' }, g);
      }
    }
    if (!withPO.length) {
      const t = S('text', { x: m.l + iw / 2, y: m.t + ih / 2, 'text-anchor': 'middle', class: 'po-empty' }, svg);
      t.textContent = sum(state.season).complete ? 'None of these teams made the playoffs' : 'Playoffs start in April';
      S('text', { x: m.l + iw / 2, y: m.t + ih / 2 + 16, 'text-anchor': 'middle', class: 'po-empty' }, svg).textContent = 'Add a past season to see its run';
    }
    const cross = S('line', { y1: m.t, y2: m.t + ih, class: 'crosshair', visibility: 'hidden' }, svg);
    const hit = S('rect', { x: m.l, y: m.t, width: iw, height: ih, class: 'hitarea' }, svg);
    hit.addEventListener('mousemove', (e) => {
      const r = svg.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      const n = clamp(Math.round((mx - m.l) / ppu), 1, X);
      cross.setAttribute('x1', x(n)); cross.setAttribute('x2', x(n)); cross.setAttribute('visibility', 'visible');
      const at = withPO.map((s) => ({ s, p: s.ts.po[Math.min(n, s.ts.po.length) - 1] }));
      let best = null, bd = Infinity;
      for (const o of at) { const d = Math.abs(y(o.p.wins) - my); if (d < bd) { bd = d; best = o; } }
      hoverKey = best && bd < 30 ? best.s.key : null;
      highlight(hoverKey);
      at.sort((a, b) => b.p.wins - a.p.wins);
      let html = `<div class="tt-head">Playoff game ${n}</div>`;
      if (best && hoverKey) {
        const p = best.s.ts.po[n - 1];
        html += p
          ? `<div class="tt-game"><b>${esc(best.s.name)}</b><br>${C.ROUND_NAMES[p.round]} · ${fmtDate(p.date)} ${p.home ? 'vs' : '@'} ${p.opp} · <span class="${p.won ? 'res-W' : 'res-L'}">${p.won ? 'W' : 'L'} ${p.gf}–${p.ga}${p.end !== 'REG' ? ' OT' : ''}</span><br>${p.wins} of 16 wins</div>`
          : `<div class="tt-game"><b>${esc(best.s.name)}</b><br>${esc(best.s.ts.playoffs.outcome || '')} after ${best.s.ts.po.length} games</div>`;
      }
      html += `<table>${at.slice(0, 12).map((o) => `<tr class="${o.s.key === hoverKey ? 'hl' : ''}"><td><i style="${ribbonCss(o.s)}"></i>${esc(o.s.label)}</td><td>${o.p.wins} W</td><td>${o.s.ts.po.length < n ? esc(o.s.ts.playoffs.cup ? '🏆' : 'out') : ''}</td></tr>`).join('')}</table>`;
      showTip(html, e.clientX, e.clientY);
    });
    hit.addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); hideTip(); highlight(null); });
    hit.addEventListener('click', () => { if (hoverKey) pin(hoverKey); });
  }

  // ---------------------------------------------------------------- side lists
  function renderCloseness(series) {
    const host = $('#closeness');
    const inSpot = playoffSet(state.season);
    // Rank by season pace (points per game × schedule length), not raw points: a team with games
    // in hand isn't behind just because it has played fewer. A finished season's pace is its total.
    const pace = (s) => (s.ts.record.gp ? (s.ts.record.pts / s.ts.record.gp) * s.G : -1);
    const rows = [...series].sort((a, b) => b.ts.playoffs.wins - a.ts.playoffs.wins || pace(b) - pace(a) || b.ts.record.pts - a.ts.record.pts);
    host.innerHTML = rows.length ? '' : '<span class="muted small">No teams selected.</span>';
    for (const s of rows) {
      const po = s.ts.playoffs, rec = s.ts.record;
      let pips = '';
      for (let r = 0; r < 4; r++) {
        pips += '<span>';
        for (let k = 0; k < 4; k++) pips += `<b style="${r * 4 + k < po.wins ? `background:${s.ink}` : ''}"></b>`;
        pips += '</span>';
      }
      let out;
      if (po.cup) out = `🏆 Won the Stanley Cup (${po.wins}–${po.losses})`;
      else if (po.made) out = `${po.outcome} · ${po.wins} of 16 wins`;
      else if (s.complete) out = `Missed playoffs (${rec.pts} pts)`;
      else if (rec.gp) out = `${rec.gp} GP · on pace for ${Math.round((rec.pts / rec.gp) * s.G)} pts${!s.overlay && inSpot.has(s.abbr) ? ' · in a playoff spot' : ''}`;
      else out = 'No games yet';
      const row = document.createElement('div');
      row.className = 'crow';
      row.dataset.key = s.key;
      row.innerHTML = `<span class="who"><i style="${ribbonCss(s)}"></i>${esc(s.label)}</span><span class="bar" title="${po.wins} of 16 playoff wins">${pips}</span><span class="out${po.cup ? ' cup' : ''}">${out}</span>`;
      row.onmouseenter = () => highlight(s.key);
      row.onmouseleave = () => highlight(null);
      host.appendChild(row);
    }
  }

  function renderLegend(series) {
    const host = $('#legend');
    host.innerHTML = '';
    for (const s of series) {
      const b = document.createElement('button');
      b.className = `${s.overlay ? 'ov' : ''}${state.pinned === s.key ? ' pinned' : ''}`;
      b.dataset.key = s.key;
      b.title = `${s.name}: click to pin the highlight`;
      b.innerHTML = `<i style="${ribbonCss(s)}"></i>${esc(s.label)}`;
      b.onclick = () => pin(s.key);
      b.onmouseenter = () => highlight(s.key);
      b.onmouseleave = () => highlight(null);
      host.appendChild(b);
    }
    const sKey = (d) => `<svg width="12" height="12"><circle cx="6" cy="6" r="3.5" ${d}/></svg>`;
    $('#legendKey').innerHTML = state.markers && series.length <= 10
      ? `<span>${sKey('fill="var(--text-2)"')}OT/SO win</span><span>${sKey('fill="none" stroke="var(--text-2)" stroke-width="1.6"')}OT/SO loss (1 pt)</span><span><svg width="18" height="8"><line x1="0" y1="4" x2="18" y2="4" stroke="var(--text-2)" stroke-width="2" stroke-dasharray="5 3"/></svg>past season</span>`
      : '<span>Hover a line for details · click to pin</span>';
    const s = sum(state.season);
    $('#chartTitle').textContent = `${s.label} regular season${s.complete ? '' : ' (in progress)'}`;
  }

  let tableSort = { k: 'pts', dir: -1 };
  function renderTable(series) {
    const cols = [
      ['team', 'Team'], ['season', 'Season'], ['gp', 'GP'], ['w', 'W'], ['l', 'L'], ['otl', 'OTL'], ['t', 'T'], ['pts', 'PTS'], ['pct', 'P%'], ['pace', 'Season pace'], ['pw', 'Playoff W'], ['res', 'Result'],
    ];
    const rows = series.map((s) => {
      const r = s.ts.record, po = s.ts.playoffs;
      return {
        s, team: s.abbr, season: sum(s.season).label, gp: r.gp, w: r.w, l: r.l, otl: r.otl, t: r.t, pts: r.pts,
        pct: r.gp ? r.pts / (2 * r.gp) : 0, pace: r.gp ? Math.round((r.pts / r.gp) * s.G) : 0, pw: po.wins,
        res: po.cup ? '🏆 Champion' : po.outcome || (s.complete ? 'Missed playoffs' : 'In progress'),
      };
    });
    const { k, dir } = tableSort;
    rows.sort((a, b) => (a[k] < b[k] ? -dir : a[k] > b[k] ? dir : 0));
    const showT = rows.some((r) => r.t);
    const vis = cols.filter(([c]) => c !== 't' || showT);
    $('#tableWrap').innerHTML = `<table><thead><tr>${vis.map(([c, h]) => `<th data-k="${c}">${h}${k === c ? (dir < 0 ? ' ▾' : ' ▴') : ''}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${vis.map(([c]) => {
      if (c === 'team') return `<td><i style="${ribbonCss(r.s)}"></i>${esc(teamName(r.team, r.s.season))}</td>`;
      if (c === 'pct') return `<td>${r.pct.toFixed(3).replace(/^0/, '')}</td>`;
      return `<td>${esc(r[c])}</td>`;
    }).join('')}</tr>`).join('')}</tbody></table>`;
    $$('#tableWrap th').forEach((th) => (th.onclick = () => {
      tableSort = { k: th.dataset.k, dir: tableSort.k === th.dataset.k ? -tableSort.dir : -1 };
      renderTable(lastSeries);
    }));
  }

  // ---------------------------------------------------------------- highlight / tooltip
  function highlight(key) {
    const k = key || state.pinned;
    for (const svg of $$('.chart-host svg')) {
      svg.classList.toggle('dimming', !!k);
      for (const g of svg.querySelectorAll('.series')) g.classList.toggle('hl', g.dataset.key === k);
      if (k) { const g = svg.querySelector(`.series[data-key="${CSS.escape(k)}"]`); if (g) g.parentNode.appendChild(g); }
    }
    $$('.crow').forEach((r) => r.classList.toggle('hl', r.dataset.key === k));
  }
  function pin(key) {
    state.pinned = state.pinned === key ? null : key;
    $$('#legend button').forEach((b) => b.classList.toggle('pinned', b.dataset.key === state.pinned));
    highlight(state.pinned);
    renderTicker();
  }
  const tip = $('#tooltip');
  function showTip(html, cx, cy) {
    tip.innerHTML = html;
    tip.hidden = false;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let left = cx + 16, top = cy + 14;
    if (left + w > innerWidth - 8) left = cx - w - 16;
    if (top + h > innerHeight - 8) top = Math.max(8, innerHeight - h - 8);
    tip.style.left = `${Math.max(8, left)}px`;
    tip.style.top = `${top}px`;
  }
  const hideTip = () => { tip.hidden = true; };

  // ---------------------------------------------------------------- render loop
  let renderToken = 0;
  async function update() {
    saveState();
    const token = ++renderToken;
    const series = await buildSeries();
    if (token !== renderToken) return;
    assignColors(series);
    lastSeries = series;
    if (state.pinned && !series.some((s) => s.key === state.pinned)) state.pinned = null;
    buildTeamList();
    buildOverlayChips();
    render();
  }
  function render() {
    const series = lastSeries;
    renderMain(series);
    renderPO(series);
    renderCloseness(series);
    renderLegend(series);
    renderTable(series);
    highlight(null);
    $$('#modeSeg button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.mode === state.mode));
  }

  async function setSeason(id, keep = false) {
    const prevScopeTeams = state.selected;
    state.season = id;
    zoom = null;
    $('#seasonSelect').value = id;
    await getSeason(id);
    buildScope();
    const inScope = scopeTeams();
    if (!keep || !state.selected) state.selected = new Set(sortByPts(inScope));
    else state.selected = new Set([...prevScopeTeams].filter((a) => sum(id).teamInfo[a]));
    if (!state.selected.size) state.selected = new Set(inScope);
    state.pinned = null;
    buildOverlayControls();
    await update();
  }

  // ---------------------------------------------------------------- status / refresh
  const ago = (iso) => {
    if (!iso) return 'never';
    const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m} min ago`;
    if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
    return `${Math.round(m / 1440)} days ago`;
  };
  async function refreshStatus() {
    try {
      const st = await fetchJson(api('status'));
      const box = $('#statusBox');
      box.classList.remove('ok', 'warn', 'err');
      const age = st.lastSuccess ? Date.now() - Date.parse(st.lastSuccess) : Infinity;
      const lastRunFailed = st.lastRun && (!st.lastSuccess || Date.parse(st.lastRun) - Date.parse(st.lastSuccess) > 60000);
      box.classList.add(lastRunFailed ? 'err' : age < 3 * 3600e3 ? 'ok' : 'warn');
      $('#statusText').textContent = st.lastSuccess ? `Updated ${ago(st.lastSuccess)}` : 'Not refreshed yet';
      if (STATIC) return; // public site: just the time, no source details
      $('#sourceList').innerHTML = st.sourceOrder.map((k) => {
        const mm = st.methods?.[k] || {};
        const okNewer = mm.lastOk && (!mm.lastErrorAt || mm.lastOk > mm.lastErrorAt);
        return `<li><b>${esc(st.sources[k] || k)}</b><br><span class="${okNewer ? 'ok' : mm.lastError ? 'err' : 'muted'}">${okNewer ? `✓ OK ${ago(mm.lastOk)} (${mm.lastCount} games)` : mm.lastError ? `✗ ${esc(mm.lastError)} (${ago(mm.lastErrorAt)})` : 'not used yet'}</span></li>`;
      }).join('');
      $('#statusLog').textContent = (st.log || []).slice(-12).reverse().map((l) => `${l.t.slice(5, 16).replace('T', ' ')}  ${l.msg}`).join('\n');
    } catch {
      $('#statusText').textContent = 'Server unreachable';
      $('#statusBox').classList.add('err');
    }
  }
  async function doRefresh(method) {
    const btns = $$('[data-refresh], #verifyBtn');
    btns.forEach((b) => (b.disabled = true));
    $('#statusBox').classList.add('busy');
    $('#statusText').textContent = 'Refreshing…';
    try {
      const r = await fetchJson(`/api/refresh?method=${method}`, { method: 'POST' });
      for (const x of r.results) if (x.season) seasonCache.delete(x.season);
      await loadMeta();
      buildSeasonSelect();
      await update();
      loadTicker(false);
    } catch (e) {
      $('#statusLog').textContent = `Refresh failed: ${e.message}`;
    } finally {
      btns.forEach((b) => (b.disabled = false));
      $('#statusBox').classList.remove('busy');
      refreshStatus();
    }
  }
  async function doVerify() {
    const out = $('#statusLog');
    out.textContent = 'Fetching the last 7 days from all three sources…';
    try {
      const r = await fetchJson('/api/verify?days=7');
      const lines = [`${r.range[0]} → ${r.range[1]}: ${r.gamesCompared} games compared`];
      for (const [k, v] of Object.entries(r.methods)) lines.push(`${k.padEnd(10)} ${v.ok ? `✓ ${v.games} games` : `✗ ${v.error}`}`);
      lines.push(r.disagreements.length ? `\n${r.disagreements.length} disagreement(s):` : '\nAll available sources agree. ✓');
      for (const d of r.disagreements.slice(0, 20)) lines.push(`${d.game}  ${Object.entries(d).filter(([kk]) => kk !== 'game').map(([kk, v]) => `${kk}=${v}`).join('  ')}`);
      out.textContent = lines.join('\n');
    } catch (e) {
      out.textContent = `Verify failed: ${e.message}`;
    }
  }

  // ---------------------------------------------------------------- cup icon
  function drawCup() {
    $('#cupIcon').innerHTML = `
<svg viewBox="0 0 60 96" width="54" height="84" aria-hidden="true">
  <defs>
    <linearGradient id="silver" x1="0" x2="1">
      <stop offset="0" stop-color="#8d939a"/><stop offset=".35" stop-color="#f4f6f8"/>
      <stop offset=".55" stop-color="#c9ced4"/><stop offset="1" stop-color="#7c828a"/>
    </linearGradient>
  </defs>
  <g fill="url(#silver)" stroke="#6b7178" stroke-width=".8">
    <ellipse cx="30" cy="7" rx="17" ry="3.5"/>
    <path d="M13 7 Q14 20 26 23 L34 23 Q46 20 47 7 Q30 11 13 7Z"/>
    <rect x="26.5" y="23" width="7" height="6"/>
    <path d="M22 29 H38 L40 34 H20Z"/>
    <rect x="19" y="34" width="22" height="10" rx="1"/>
    <rect x="17" y="44" width="26" height="11" rx="1"/>
    <rect x="15" y="55" width="30" height="12" rx="1"/>
    <rect x="12" y="67" width="36" height="13" rx="1"/>
    <path d="M10 80 H50 L52 92 H8Z"/>
  </g>
  <g stroke="#6b7178" stroke-width=".5" opacity=".7">
    <line x1="19" y1="39" x2="41" y2="39"/><line x1="17" y1="49.5" x2="43" y2="49.5"/>
    <line x1="15" y1="61" x2="45" y2="61"/><line x1="12" y1="73.5" x2="48" y2="73.5"/><line x1="9" y1="86" x2="51" y2="86"/>
  </g>
</svg>`;
  }

  // ---------------------------------------------------------------- boot
  function bindStatic() {
    $$('#quick button[data-q]').forEach((b) => (b.onclick = () => quick(b.dataset.q)));
    bindSideResize();
    bindTouch();
    $('#favSet').onclick = setFavs;
    $('#favGet').onclick = getFavs;
    refreshFavBtns();
    $$('#modeSeg button').forEach((b) => (b.onclick = () => { state.mode = b.dataset.mode; zoom = null; saveState(); render(); }));
    const toggles = { tLock: 'lock', tMarkers: 'markers', tLabels: 'labels', tCut: 'cut', tDistinct: 'distinct' };
    for (const [id, k] of Object.entries(toggles)) {
      const el = $(`#${id}`);
      el.checked = state[k];
      el.onchange = () => { state[k] = el.checked; if (k === 'distinct') update(); else { saveState(); render(); } };
    }
    $$('[data-refresh]').forEach((b) => (b.onclick = () => doRefresh(b.dataset.refresh)));
    const vb = $('#verifyBtn'); // absent on the public (static) site
    if (vb) vb.onclick = doVerify;
    const wideBtn = $('#wideBtn');
    const applyWide = (on) => { document.body.classList.toggle('wide', on); wideBtn.setAttribute('aria-pressed', on); };
    try { applyWide(localStorage.getItem('nhlrace-wide') === '1'); } catch { applyWide(false); }
    wideBtn.onclick = () => {
      const on = !document.body.classList.contains('wide');
      applyWide(on);
      try { localStorage.setItem('nhlrace-wide', on ? '1' : '0'); } catch { /* ignore */ }
      render();
    };
    $('#themeBtn').onclick = () => {
      const cur = document.documentElement.dataset.theme;
      const next = cur ? (cur === 'dark' ? 'light' : 'dark') : (isDark() ? 'light' : 'dark');
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem('nhlrace-theme', next); } catch { /* ignore */ }
      update();
    };
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { state.pinned = null; $$('#legend button').forEach((b) => b.classList.remove('pinned')); highlight(null); renderTicker(); } });
    // Phones fire 'resize' whenever the address bar slides in or out while scrolling. Only the width
    // matters there, so skip those, or the whole page would redraw (and could jump) mid-scroll.
    let lastW = window.innerWidth;
    window.addEventListener('resize', debounce(() => {
      if (TOUCH && window.innerWidth === lastW) return;
      lastW = window.innerWidth;
      render();
    }, 150));
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => update());
  }

  // ----- resizable team panel (width remembered in localStorage)
  const SIDE_KEY = 'nhlrace-side';
  function bindSideResize() {
    const layout = $('.layout'), handle = $('#sideResize');
    const apply = (w) => {
      if (w) layout.style.setProperty('--side-w', `${clamp(Math.round(w), 240, Math.min(640, innerWidth - 480))}px`);
      else layout.style.removeProperty('--side-w');
    };
    try { apply(Number(localStorage.getItem(SIDE_KEY)) || null); } catch { /* ignore */ }
    const rerender = debounce(render, 60);
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const side = $('.sidebar');
      const startX = e.clientX, startW = side.getBoundingClientRect().width;
      handle.setPointerCapture(e.pointerId);
      document.body.classList.add('side-resizing');
      const move = (ev) => { apply(startW + ev.clientX - startX); rerender(); };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        document.body.classList.remove('side-resizing');
        try { localStorage.setItem(SIDE_KEY, String(Math.round(side.getBoundingClientRect().width))); } catch { /* ignore */ }
        render();
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up, { once: true });
      handle.addEventListener('pointercancel', up, { once: true });
    });
    handle.addEventListener('dblclick', () => {
      apply(null);
      try { localStorage.removeItem(SIDE_KEY); } catch { /* ignore */ }
      render();
    });
  }

  async function boot() {
    if (STATIC) {
      // Public site: the "Updated …" pill is plain text with no details menu behind it.
      document.body.classList.add('static');
      $('#statusBox .status-pop').remove();
      $('#statusBox summary').addEventListener('click', (e) => e.preventDefault());
      $('#statusBox summary').removeAttribute('tabindex');
    }
    try { const t = localStorage.getItem('nhlrace-theme'); if (t) document.documentElement.dataset.theme = t; } catch { /* ignore */ }
    drawCup();
    try {
      await loadMeta();
    } catch (e) {
      document.querySelector('.main').innerHTML = `<div class="chart-card"><h2>Can't reach the server</h2><p>${esc(e.message)}</p></div>`;
      return;
    }
    if (!META.ids.length) {
      document.querySelector('.main').innerHTML = '<div class="chart-card"><h2>No data cached yet</h2><p>Run <code>npm run init</code> in the project folder, then reload.</p></div>';
      return;
    }
    restoreState();
    bindStatic();
    buildSeasonSelect();
    const keep = state.selected !== null;
    await setSeason(state.season, keep);
    if (pendingZoom) { zoom = pendingZoom; saveState(); renderMain(lastSeries); }
    initTicker();
    refreshStatus();
    setInterval(refreshStatus, 60000);
  }
  boot();
})();
