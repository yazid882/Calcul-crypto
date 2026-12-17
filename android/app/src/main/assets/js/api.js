// Calcul-crypto v2 — live data layer.
// Sources (no API keys, verified 2026-12-17):
//   CoinGecko free API  — market list, coin charts, coin search (USD only)
//   alternative.me      — Fear & Greed index
//   open.er-api.com     — fiat FX rates incl. MAD (base USD)
// Every successful response is cached in localStorage with a timestamp.
// On network failure / HTTP 429 the cached copy is returned flagged
// `stale: true` so the UI can say so honestly. Prices are never invented:
// with no cache and no network the call throws.
import {
  parseMarkets, parseMarketChart, parseSearch, parseFearGreed, parseFx,
} from './platform.js';

const CG = 'https://api.coingecko.com/api/v3';
const CACHE_PREFIX = 'calcul-crypto:cache:';
export const TTL = {
  markets: 60 * 1000,
  fx: 6 * 60 * 60 * 1000,
  fng: 30 * 60 * 1000,
  chart: 5 * 60 * 1000,
  search: 10 * 60 * 1000,
};

function cacheRead(key) {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.at !== 'number' || !('data' in parsed)) return null;
    return parsed;
  } catch { return null; }
}
function cacheWrite(key, data) {
  try {
    localStorage.setItem(CACHE_PREFIX + key, JSON.stringify({ at: Date.now(), data }));
  } catch { /* storage full/unavailable: live data still returned */ }
}

export class ApiError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // 'offline' | 'rateLimit' | 'http' | 'badData'
  }
}

async function fetchJson(url) {
  let res;
  try {
    res = await fetch(url, { headers: { accept: 'application/json' } });
  } catch {
    throw new ApiError('offline', 'Network request failed');
  }
  if (res.status === 429) throw new ApiError('rateLimit', 'API rate limit (429)');
  if (!res.ok) throw new ApiError('http', `HTTP ${res.status}`);
  try { return await res.json(); } catch { throw new ApiError('badData', 'Invalid JSON'); }
}

/**
 * Cache-aware getter. Returns { data, at, stale, fromCache }.
 * Fresh cache (within ttl) is served without a request unless force=true.
 * On fetch failure, any cache is returned with stale=true and `error` set;
 * with no cache the ApiError is rethrown.
 */
async function cached(key, ttl, loader, { force = false } = {}) {
  const hit = cacheRead(key);
  if (hit && !force && Date.now() - hit.at < ttl) {
    return { data: hit.data, at: hit.at, stale: false, fromCache: true };
  }
  try {
    const data = await loader();
    cacheWrite(key, data);
    return { data, at: Date.now(), stale: false, fromCache: false };
  } catch (err) {
    if (hit) return { data: hit.data, at: hit.at, stale: true, fromCache: true, error: err };
    throw err;
  }
}

/** Top 50 coins by market cap, USD. One batched request for the whole list. */
export function getMarkets(opts) {
  return cached('markets', TTL.markets, async () => parseMarkets(await fetchJson(
    `${CG}/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=50&page=1&price_change_percentage=24h`,
  )), opts);
}

/** Historical prices for one coin. days: 1 | 7 | 30 | 90 | 365 | 'max'. */
export function getChart(coinId, days, opts) {
  const safeId = encodeURIComponent(coinId);
  return cached(`chart:${coinId}:${days}`, TTL.chart, async () => parseMarketChart(
    await fetchJson(`${CG}/coins/${safeId}/market_chart?vs_currency=usd&days=${days}`),
  ), opts);
}

/** Search coins by name/symbol (beyond the top-50 list). */
export function getSearch(query, opts) {
  const q = query.trim().toLowerCase();
  return cached(`search:${q}`, TTL.search, async () => parseSearch(
    await fetchJson(`${CG}/search?query=${encodeURIComponent(q)}`),
  ), opts);
}

/** Fear & Greed index, last 30 days (alternative.me). */
export function getFearGreed(opts) {
  return cached('fng', TTL.fng, async () => parseFearGreed(
    await fetchJson('https://api.alternative.me/fng/?limit=30'),
  ), opts);
}

/** Fiat FX rates, base USD, incl. MAD/EUR (open.er-api.com). */
export function getFx(opts) {
  return cached('fx', TTL.fx, async () => parseFx(
    await fetchJson('https://open.er-api.com/v6/latest/USD'),
  ), opts);
}

/** Peek at cached markets without any network request (offline first paint). */
export function peekMarkets() {
  const hit = cacheRead('markets');
  return hit ? { data: hit.data, at: hit.at, stale: true, fromCache: true } : null;
}
export function peekFx() {
  const hit = cacheRead('fx');
  return hit ? { data: hit.data, at: hit.at, stale: true, fromCache: true } : null;
}
export function peekFearGreed() {
  const hit = cacheRead('fng');
  return hit ? { data: hit.data, at: hit.at, stale: true, fromCache: true } : null;
}
