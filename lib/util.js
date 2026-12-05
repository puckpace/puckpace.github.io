'use strict';
// Shared helpers: polite HTTP with timeout + retry, small concurrency pool, date utils.

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) nhl-points-race/1.0 (personal, non-commercial)';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class HttpError extends Error {
  constructor(status, url) {
    super(`HTTP ${status} for ${url}`);
    this.status = status;
    this.url = url;
  }
}

/**
 * fetch with timeout and exponential backoff. Retries on network errors, 429 and 5xx.
 * Never retries 4xx other than 429 (those are permanent for our purposes).
 */
async function httpGet(url, { as = 'json', retries = 3, timeoutMs = 20000, headers = {} } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: as === 'json' ? 'application/json' : 'text/html,*/*', ...headers },
        signal: ctrl.signal,
        redirect: 'follow',
      });
      if (!res.ok) {
        const err = new HttpError(res.status, url);
        if (res.status !== 429 && res.status < 500) throw Object.assign(err, { permanent: true });
        throw err;
      }
      return as === 'json' ? await res.json() : await res.text();
    } catch (err) {
      lastErr = err;
      if (err.permanent || attempt === retries) break;
      const retryAfter = err.status === 429 ? 30000 : 0;
      await sleep(Math.max(retryAfter, 800 * 2 ** attempt));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

/** Run async fn over items with at most `limit` in flight. Results keep input order. */
async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}

const pad = (n) => String(n).padStart(2, '0');
const isoDate = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

/** Calendar date (YYYY-MM-DD) of a UTC timestamp as seen in US/Eastern — how the NHL dates games. */
function easternDate(utcString) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(utcString));
}

function todayEastern() {
  return easternDate(new Date().toISOString());
}

function addDays(iso, n) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return isoDate(d);
}

function dateRange(fromIso, toIso) {
  const out = [];
  for (let d = fromIso; d <= toIso; d = addDays(d, 1)) out.push(d);
  return out;
}

/** NHL season id ("20262027") that is in progress / most recent on a given date. */
function seasonIdForDate(iso) {
  const [y, m] = iso.split('-').map(Number);
  const start = m >= 8 ? y : y - 1;
  return `${start}${start + 1}`;
}

const seasonLabel = (id) => `${id.slice(0, 4)}-${id.slice(6)}`;

module.exports = {
  UA, sleep, httpGet, HttpError, pool, isoDate, easternDate, todayEastern, addDays, dateRange,
  seasonIdForDate, seasonLabel,
};
