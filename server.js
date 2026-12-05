'use strict';
// Zero-dependency HTTP server: static UI + JSON API + periodic auto-refresh.

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const config = require('./lib/config');
const store = require('./lib/store');
const { runUpdate, verify, SOURCES } = require('./lib/update');
const payloads = require('./lib/payloads');

const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon', '.png': 'image/png' };

function send(req, res, code, body, type = 'application/json; charset=utf-8') {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const headers = { 'Content-Type': type, 'Cache-Control': 'no-cache' };
  if (buf.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    headers['Content-Encoding'] = 'gzip';
    return res.writeHead(code, headers).end(zlib.gzipSync(buf));
  }
  res.writeHead(code, headers).end(buf);
}

async function api(req, res, url) {
  const p = url.pathname;
  if (p === '/api/meta') {
    return send(req, res, 200, payloads.meta());
  }
  const m = p.match(/^\/api\/season\/(\d{8})$/);
  if (m) {
    const s = store.readSeason(m[1]);
    return s ? send(req, res, 200, s) : send(req, res, 404, { error: 'season not cached' });
  }
  if (p === '/api/status') {
    return send(req, res, 200, payloads.status());
  }
  if (p === '/api/refresh' && req.method === 'POST') {
    const method = url.searchParams.get('method') || 'auto';
    if (method !== 'auto' && !SOURCES[method]) return send(req, res, 400, { error: 'unknown method' });
    return send(req, res, 200, await runUpdate({ method }));
  }
  if (p === '/api/verify') {
    return send(req, res, 200, await verify(Math.min(30, Number(url.searchParams.get('days') || 7))));
  }
  send(req, res, 404, { error: 'not found' });
}

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) return send(req, res, 403, 'forbidden', 'text/plain');
  fs.readFile(file, (err, data) => {
    if (err) return send(req, res, 404, 'not found', 'text/plain');
    send(req, res, 200, data, MIME[path.extname(file)] || 'application/octet-stream');
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else serveStatic(req, res, url);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(req, res, 500, { error: e.message });
  }
});

server.listen(config.port, () => {
  console.log(`NHL Points Race running at http://localhost:${config.port}`);
  if (!store.listSeasonIds().length) console.warn('No cached data yet — run `npm run init` first.');
});

// Auto-refresh: now if the last success is stale, then on an interval.
async function autoRefresh() {
  try {
    const r = await runUpdate({ method: 'auto' });
    console.log(`[auto-refresh] ${r.ok ? 'ok' : 'had failures'}`);
  } catch (e) {
    console.error('[auto-refresh] failed:', e.message);
  }
}
if (config.refreshMinutes > 0 && store.listSeasonIds().length) {
  const last = Date.parse(store.readStatus().lastSuccess || 0) || 0;
  if (Date.now() - last > 30 * 60 * 1000) setTimeout(autoRefresh, 2000);
  setInterval(autoRefresh, config.refreshMinutes * 60 * 1000).unref();
}
