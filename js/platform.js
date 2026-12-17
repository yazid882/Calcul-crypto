// Calcul-crypto — platform pure logic (shared by browser UI and Node tests).
//
// No DOM, no fetch, no storage: every function takes plain data (usually a
// parsed API JSON payload or local records) and returns plain data, so the
// whole module is testable offline with fixtures.
//
// Data-model decision (2026-12):
//   * NEW portfolio data is transaction-based. `transactions` are the source
//     of truth; current holdings, average cost and realised/unrealised P/L
//     are DERIVED from them by summarizeTransactions() (average-cost method).
//   * LEGACY holdings keep their old shape {id, symbol, quantity, buyPrice,
//     currentPrice}. They remain separate legacy entries: displayed and
//     valued by legacyHoldingsSummary(), but NEVER auto-converted into
//     transactions (we do not know their real trade dates/fees, and inventing
//     them would corrupt realised P/L). The two summaries are reported side
//     by side; the UI must not silently merge them.
//
// Validation policy (same as js/calc.js): core numeric inputs must be finite
// numbers; invalid inputs throw TypeError/RangeError instead of ever
// producing NaN/Infinity. API parsers are the exception: they FILTER OUT
// malformed rows (a single bad coin must not break a whole market list) and
// only throw when the payload shape itself is unusable.

// ---------------------------------------------------------------------------
// Small validation helpers
// ---------------------------------------------------------------------------

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function assertFinite(name, value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${name} must be a finite number`);
  }
}
function assertPositive(name, value) {
  assertFinite(name, value);
  if (value <= 0) throw new RangeError(`${name} must be greater than 0`);
}
function assertNonNegative(name, value) {
  assertFinite(name, value);
  if (value < 0) throw new RangeError(`${name} must be 0 or greater`);
}
function assertNonEmptyString(name, value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`${name} must be a non-empty string`);
  }
  return value.trim();
}

/** Recursively verify no NaN/Infinity hides in a result object. */
function assertResultFinite(obj, seen = new Set()) {
  if (typeof obj === 'number') {
    if (!Number.isFinite(obj)) throw new RangeError('result is not finite');
    return obj;
  }
  if (obj && typeof obj === 'object') {
    if (seen.has(obj)) return obj; // e.g. best/worst referencing a holding row
    seen.add(obj);
    for (const v of Object.values(obj)) assertResultFinite(v, seen);
  }
  return obj;
}

/**
 * Lenient numeric coercion for API payloads only: accepts finite numbers and
 * numeric strings ("42", " 3.5 "), rejects booleans/null/objects/''.
 * Returns null when the value is not a usable number.
 */
function toFiniteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function cleanString(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function cleanRank(value) {
  const n = toFiniteNumber(value);
  return n !== null && Number.isInteger(n) && n > 0 ? n : null;
}

function cleanOptionalNonNegative(value) {
  const n = toFiniteNumber(value);
  return n !== null && n >= 0 ? n : null;
}

function cleanOptionalFinite(value) {
  return toFiniteNumber(value);
}

/** Parse a datetime given as ms epoch number, Date, or date string -> ms. */
function toTimestampMs(name, value) {
  let ms = null;
  if (typeof value === 'number' && Number.isFinite(value)) ms = value;
  else if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'string' && value.trim() !== '') {
    const numeric = Number(value);
    ms = Number.isFinite(numeric) && /^[+-]?\d+(\.\d+)?$/.test(value.trim())
      ? numeric
      : Date.parse(value);
  }
  if (ms === null || !Number.isFinite(ms)) {
    throw new TypeError(`${name} must be a valid datetime (ISO string or ms epoch)`);
  }
  return ms;
}

// ---------------------------------------------------------------------------
// API parsers (CoinGecko-shaped markets/search/chart, alternative.me
// Fear & Greed, open.er-api / exchangerate.host / Frankfurter FX).
// Malformed ROWS are filtered; a malformed top-level shape throws TypeError.
// ---------------------------------------------------------------------------

/**
 * Parse a CoinGecko /coins/markets payload (array).
 * -> [{id, symbol (upper), name, image, priceUsd, marketCap, rank,
 *      volume24h, change24h}]
 * Rows missing id/symbol/name or a positive current_price are dropped.
 * Optional numeric fields become null when missing/invalid. Duplicate ids:
 * first occurrence wins. Input order is preserved.
 */
export function parseMarkets(json) {
  if (!Array.isArray(json)) throw new TypeError('markets payload must be an array');
  const seen = new Set();
  const out = [];
  for (const row of json) {
    if (!isPlainObject(row)) continue;
    const id = cleanString(row.id);
    const symbol = cleanString(row.symbol);
    const name = cleanString(row.name);
    const priceUsd = toFiniteNumber(row.current_price ?? row.priceUsd ?? row.price);
    if (!id || !symbol || !name || priceUsd === null || priceUsd <= 0) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      symbol: symbol.toUpperCase(),
      name,
      image: cleanString(row.image),
      priceUsd,
      marketCap: cleanOptionalNonNegative(row.market_cap ?? row.marketCap),
      rank: cleanRank(row.market_cap_rank ?? row.rank),
      volume24h: cleanOptionalNonNegative(row.total_volume ?? row.volume24h),
      change24h: cleanOptionalFinite(
        row.price_change_percentage_24h ?? row.change24h),
    });
  }
  return assertResultFinite(out);
}

/**
 * Parse a CoinGecko /coins/{id}/market_chart payload {prices: [[t, price]]}
 * (a bare [[t, price], ...] array is also accepted).
 * -> [{t, price}] with t in ms epoch, sorted ascending, deduplicated by t
 * (for a repeated timestamp the LAST occurrence in the payload wins, as it
 * is the most recent correction). Invalid points are dropped.
 */
export function parseMarketChart(json) {
  const prices = Array.isArray(json) ? json : (isPlainObject(json) ? json.prices : null);
  if (!Array.isArray(prices)) {
    throw new TypeError('market chart payload must be {prices: [[t, price], ...]}');
  }
  const byT = new Map();
  for (const point of prices) {
    if (!Array.isArray(point) || point.length < 2) continue;
    const t = toFiniteNumber(point[0]);
    const price = toFiniteNumber(point[1]);
    if (t === null || t <= 0 || price === null || price <= 0) continue;
    byT.set(t, price);
  }
  const out = [...byT.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, price]) => ({ t, price }));
  return assertResultFinite(out);
}

/**
 * Parse a CoinGecko /search payload {coins: [...]} (bare array accepted).
 * -> [{id, symbol (upper), name, image, rank}] in payload order,
 * deduplicated by id; rows missing id/symbol/name are dropped.
 */
export function parseSearch(json) {
  const coins = Array.isArray(json) ? json : (isPlainObject(json) ? json.coins : null);
  if (!Array.isArray(coins)) {
    throw new TypeError('search payload must be {coins: [...]}');
  }
  const seen = new Set();
  const out = [];
  for (const row of coins) {
    if (!isPlainObject(row)) continue;
    const id = cleanString(row.id);
    const symbol = cleanString(row.symbol);
    const name = cleanString(row.name);
    if (!id || !symbol || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      symbol: symbol.toUpperCase(),
      name,
      image: cleanString(row.thumb) ?? cleanString(row.large) ?? cleanString(row.image),
      rank: cleanRank(row.market_cap_rank ?? row.rank),
    });
  }
  return assertResultFinite(out);
}

/**
 * Parse an alternative.me Fear & Greed payload
 * {data: [{value: "42", value_classification: "Fear", timestamp: "1700..."}]}
 * (bare array accepted). -> [{value, classification, timestamp}] newest
 * first, deduplicated by timestamp. `timestamp` is normalised to MS epoch
 * (the API sends seconds). A missing classification is derived from the
 * value; rows with value outside 0..100 or a bad timestamp are dropped.
 */
export function parseFearGreed(json) {
  const data = Array.isArray(json) ? json : (isPlainObject(json) ? json.data : null);
  if (!Array.isArray(data)) {
    throw new TypeError('fear & greed payload must be {data: [...]}');
  }
  const byTs = new Map();
  for (const row of data) {
    if (!isPlainObject(row)) continue;
    const value = toFiniteNumber(row.value);
    const rawTs = toFiniteNumber(row.timestamp);
    if (value === null || value < 0 || value > 100 || rawTs === null || rawTs <= 0) continue;
    // Seconds vs milliseconds: current epoch seconds are ~1.7e9, ms ~1.7e12.
    const timestamp = rawTs < 1e11 ? rawTs * 1000 : rawTs;
    if (byTs.has(timestamp)) continue;
    const classification = cleanString(row.value_classification)
      ?? cleanString(row.classification)
      ?? defaultFearGreedClassification(value);
    byTs.set(timestamp, { value, classification, timestamp });
  }
  const out = [...byTs.values()].sort((a, b) => b.timestamp - a.timestamp);
  return assertResultFinite(out);
}

function defaultFearGreedClassification(value) {
  return {
    extremeFear: 'Extreme Fear', fear: 'Fear', neutral: 'Neutral',
    greed: 'Greed', extremeGreed: 'Extreme Greed',
  }[fearGreedLabelKey(value)];
}

/**
 * Parse a USD-based FX payload. Accepted shapes:
 *   open.er-api:       {result:'success', base_code:'USD', rates:{...},
 *                       time_last_update_utc:'Thu, 17 Dec 2026 00:02:31 +0000'}
 *   exchangerate.host: {base:'USD', rates:{...}, date:'2026-12-17'} (or timestamp)
 *   Frankfurter:       {base:'USD', rates:{...}, date:'2026-12-17'}
 * -> {base:'USD', rates:{USD:1, EUR, MAD, ...}, updatedUtc: ISO string}
 * Rates are units of currency per 1 USD. Unlike the row parsers this THROWS
 * on any problem (non-USD base, missing EUR/MAD, non-positive rate, bad
 * timestamp): silently using wrong FX rates would misprice everything.
 * Unknown extra fields are ignored; rate keys are upper-cased and must look
 * like 3-letter codes. A date-only update stamp means midnight UTC.
 */
export function parseFx(json) {
  if (!isPlainObject(json)) throw new TypeError('fx payload must be an object');
  if (json.result !== undefined && json.result !== 'success') {
    throw new RangeError(`fx payload result is not success: ${String(json.result)}`);
  }
  const base = cleanString(json.base_code ?? json.base);
  if (!base || base.toUpperCase() !== 'USD') {
    throw new RangeError('fx payload base must be USD');
  }
  if (!isPlainObject(json.rates)) throw new TypeError('fx payload rates must be an object');
  const rates = {};
  for (const [key, raw] of Object.entries(json.rates)) {
    const code = key.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) throw new RangeError(`fx rate code is invalid: ${key}`);
    const rate = toFiniteNumber(raw);
    if (rate === null || rate <= 0) {
      throw new RangeError(`fx rate for ${code} must be greater than 0`);
    }
    rates[code] = rate;
  }
  for (const required of ['EUR', 'MAD']) {
    if (rates[required] === undefined) {
      throw new RangeError(`fx payload is missing the ${required} rate`);
    }
  }
  if (rates.USD !== undefined && Math.abs(rates.USD - 1) > 1e-9) {
    throw new RangeError('fx USD rate must be 1 for a USD-based payload');
  }
  rates.USD = 1;

  let updatedMs = null;
  const stamp = json.time_last_update_utc ?? json.updatedUtc ?? json.date;
  if (typeof stamp === 'string' && stamp.trim() !== '') {
    updatedMs = /^\d{4}-\d{2}-\d{2}$/.test(stamp.trim())
      ? Date.parse(`${stamp.trim()}T00:00:00.000Z`)
      : Date.parse(stamp);
  } else if (json.timestamp !== undefined) {
    const ts = toFiniteNumber(json.timestamp);
    if (ts !== null && ts > 0) updatedMs = ts < 1e11 ? ts * 1000 : ts;
  }
  if (updatedMs === null || !Number.isFinite(updatedMs)) {
    throw new TypeError('fx payload has no valid update timestamp');
  }
  return assertResultFinite({
    base: 'USD',
    rates,
    updatedUtc: new Date(updatedMs).toISOString(),
  });
}

// ---------------------------------------------------------------------------
// Currency conversion via USD
// ---------------------------------------------------------------------------

/**
 * USD value of ONE unit of a fiat currency, given an FX rate quoted as
 * "units of fiat per 1 USD" (the parseFx convention).
 * Example: ratePerUsd = 10 MAD per USD  ->  1 MAD is worth 0.1 USD.
 */
export function fiatUnitUsdValue(ratePerUsd) {
  assertPositive('ratePerUsd', ratePerUsd);
  return assertResultFinite(1 / ratePerUsd);
}

/**
 * Convert `amount` from one unit to another through USD, where each unit is
 * described by the USD value of ONE unit of it:
 *   result = amount * fromUnitUsdValue / toUnitUsdValue
 * For a crypto coin, the unit USD value is its price in USD
 * (1 BTC = 60000 USD). For a fiat currency it is fiatUnitUsdValue(rate)
 * (1 MAD = 0.1 USD when the rate is 10 MAD per USD); for USD itself it is 1.
 * Example BTC -> MAD: convertViaUsd(0.5, 60000, fiatUnitUsdValue(10)) = 300000.
 */
export function convertViaUsd(amount, fromUnitUsdValue, toUnitUsdValue) {
  assertNonNegative('amount', amount);
  assertPositive('fromUnitUsdValue', fromUnitUsdValue);
  assertPositive('toUnitUsdValue', toUnitUsdValue);
  return assertResultFinite((amount * fromUnitUsdValue) / toUnitUsdValue);
}

/** Alias of convertViaUsd (same unit-USD-value semantics). */
export const convertAmount = convertViaUsd;

// ---------------------------------------------------------------------------
// DCA buys (actual recorded purchases, not a projection — see calc.dcaPlan)
// ---------------------------------------------------------------------------

/**
 * Summarise a list of DCA buys [{price, quantity, fee?}] (fee in the same
 * currency as price*quantity, default 0), optionally valued at currentPrice.
 * -> {totalInvested (incl. fees), totalQuantity, avgBuyPrice,
 *     currentValue, unrealizedPl, unrealizedPlPct, breakEvenPrice}
 * avgBuyPrice includes fees (totalInvested / totalQuantity), so it is also
 * the break-even selling price before any sell fee. Without currentPrice
 * the three valuation fields are null.
 */
export function dcaBuys(entries, currentPrice = null) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new RangeError('entries must contain at least one buy');
  }
  let totalInvested = 0;
  let totalQuantity = 0;
  entries.forEach((e, i) => {
    if (!isPlainObject(e)) throw new TypeError(`entries[${i}] must be an object`);
    assertPositive(`entries[${i}].price`, e.price);
    assertPositive(`entries[${i}].quantity`, e.quantity);
    const fee = e.fee ?? 0;
    assertNonNegative(`entries[${i}].fee`, fee);
    totalInvested += e.quantity * e.price + fee;
    totalQuantity += e.quantity;
  });
  const avgBuyPrice = totalInvested / totalQuantity;
  const out = {
    totalInvested,
    totalQuantity,
    avgBuyPrice,
    currentValue: null,
    unrealizedPl: null,
    unrealizedPlPct: null,
    breakEvenPrice: avgBuyPrice,
  };
  if (currentPrice !== null && currentPrice !== undefined) {
    assertNonNegative('currentPrice', currentPrice);
    out.currentValue = totalQuantity * currentPrice;
    out.unrealizedPl = out.currentValue - totalInvested;
    out.unrealizedPlPct = (out.unrealizedPl / totalInvested) * 100;
  }
  return assertResultFinite(out);
}

// ---------------------------------------------------------------------------
// Transaction-based portfolio (source of truth) + legacy holdings
// ---------------------------------------------------------------------------

const QTY_EPSILON = 1e-9;

/**
 * Validate/normalise one transaction record.
 * tx = {id, coinId, symbol, type:'buy'|'sell', quantity, priceUsd,
 *       feeUsd? (default 0), datetime, note? (default '')}
 */
function normalizeTransaction(tx, index) {
  const at = `transactions[${index}]`;
  if (!isPlainObject(tx)) throw new TypeError(`${at} must be an object`);
  if (tx.id === undefined || tx.id === null || tx.id === '') {
    throw new TypeError(`${at}.id is required`);
  }
  const coinId = assertNonEmptyString(`${at}.coinId`, tx.coinId);
  const symbol = assertNonEmptyString(`${at}.symbol`, tx.symbol).toUpperCase();
  if (tx.type !== 'buy' && tx.type !== 'sell') {
    throw new RangeError(`${at}.type must be 'buy' or 'sell'`);
  }
  assertPositive(`${at}.quantity`, tx.quantity);
  assertNonNegative(`${at}.priceUsd`, tx.priceUsd);
  const feeUsd = tx.feeUsd ?? 0;
  assertNonNegative(`${at}.feeUsd`, feeUsd);
  const datetimeMs = toTimestampMs(`${at}.datetime`, tx.datetime);
  const note = tx.note ?? '';
  if (typeof note !== 'string') throw new TypeError(`${at}.note must be a string`);
  return {
    id: tx.id, coinId, symbol, type: tx.type, quantity: tx.quantity,
    priceUsd: tx.priceUsd, feeUsd, datetimeMs, note, index,
  };
}

/**
 * Look up a price-map entry. Values may be a plain number (price) or
 * {price, change24h}. Missing/null -> null (unpriced). A present-but-invalid
 * entry throws: silently treating it as unpriced would hide a caller bug.
 */
function readPriceEntry(map, key, label) {
  if (map === null || map === undefined) return null;
  let raw;
  if (map instanceof Map) raw = map.get(key);
  else if (isPlainObject(map)) raw = map[key];
  else throw new TypeError(`${label} must be an object or a Map`);
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'number') {
    assertNonNegative(`${label}[${key}]`, raw);
    return { price: raw, change24h: null };
  }
  if (isPlainObject(raw)) {
    assertNonNegative(`${label}[${key}].price`, raw.price);
    let change24h = null;
    if (raw.change24h !== undefined && raw.change24h !== null) {
      assertFinite(`${label}[${key}].change24h`, raw.change24h);
      if (raw.change24h <= -100) {
        throw new RangeError(`${label}[${key}].change24h must be greater than -100`);
      }
      change24h = raw.change24h;
    }
    return { price: raw.price, change24h };
  }
  throw new TypeError(`${label}[${key}] must be a number or {price, change24h}`);
}

/** Daily P/L contribution: value now minus value 24h ago (approx., since
 *  quantity is assumed unchanged over the day):
 *  value - value / (1 + change/100) = value * change / (100 + change). */
function dailyPlOf(value, change24h) {
  return (value * change24h) / (100 + change24h);
}

function pickBestWorst(rows) {
  const eligible = rows.filter((r) => r.unrealizedPlPct !== null);
  if (eligible.length === 0) return { best: null, worst: null };
  let best = eligible[0];
  let worst = eligible[0];
  for (const r of eligible) {
    if (r.unrealizedPlPct > best.unrealizedPlPct) best = r;
    if (r.unrealizedPlPct < worst.unrealizedPlPct) worst = r;
  }
  return { best, worst };
}

/**
 * Derive the portfolio from transactions (average-cost method).
 *
 * Transactions are applied chronologically (stable for equal datetimes).
 * Buys add quantity and cost basis (quantity*priceUsd + feeUsd). Sells
 * realise P/L against the current average cost:
 *   realized += qty*sellPrice - feeUsd - avgCost*qty
 * and reduce the cost basis proportionally. Selling more than held (beyond
 * a 1e-9 quantity epsilon for float dust) throws a RangeError with
 * code 'OVERSELL'. Fully sold coins leave `holdings` but their realised
 * P/L stays in the total.
 *
 * pricesByCoinId: {coinId: price | {price, change24h}} (Map also accepted).
 * A holding with no price is `priced:false` with value/unrealizedPl/
 * unrealizedPlPct/allocationPct = null; it is EXCLUDED from totalInvested,
 * totalValue, unrealizedPl and dailyPl (so those totals always reconcile)
 * and counted in unpricedCount. `invested` per holding is its REMAINING
 * cost basis; totalInvested is the remaining cost basis of priced holdings.
 * unrealizedPlPct is null when the cost basis is 0 (e.g. free coins).
 * dailyPl sums the 24h approximation (see dailyPlOf) over priced holdings
 * that carry change24h; it is null when none do.
 * Holdings are sorted by value descending, unpriced last, then symbol.
 * best/worst are holding rows (by unrealizedPlPct, cost basis > 0) or null.
 */
export function summarizeTransactions(txs, pricesByCoinId = {}) {
  if (!Array.isArray(txs)) throw new TypeError('transactions must be an array');
  const ordered = txs
    .map((tx, i) => normalizeTransaction(tx, i))
    .sort((a, b) => (a.datetimeMs - b.datetimeMs) || (a.index - b.index));

  const state = new Map(); // coinId -> {coinId, symbol, quantity, costBasis}
  let realizedPl = 0;
  for (const tx of ordered) {
    let s = state.get(tx.coinId);
    if (!s) {
      s = { coinId: tx.coinId, symbol: tx.symbol, quantity: 0, costBasis: 0 };
      state.set(tx.coinId, s);
    }
    s.symbol = tx.symbol;
    if (tx.type === 'buy') {
      s.quantity += tx.quantity;
      s.costBasis += tx.quantity * tx.priceUsd + tx.feeUsd;
    } else {
      if (tx.quantity > s.quantity + QTY_EPSILON) {
        const err = new RangeError(
          `OVERSELL: cannot sell ${tx.quantity} ${tx.symbol} (${tx.coinId}) `
          + `while holding ${s.quantity}`);
        err.code = 'OVERSELL';
        throw err;
      }
      const qty = Math.min(tx.quantity, s.quantity);
      const avgCost = s.quantity > 0 ? s.costBasis / s.quantity : 0;
      realizedPl += qty * tx.priceUsd - tx.feeUsd - avgCost * qty;
      s.quantity -= qty;
      s.costBasis -= avgCost * qty;
      if (s.quantity <= QTY_EPSILON) { s.quantity = 0; s.costBasis = 0; }
    }
  }

  const holdings = [];
  let totalInvested = 0;
  let totalValue = 0;
  let dailyPl = null;
  let unpricedCount = 0;
  for (const s of state.values()) {
    if (s.quantity <= 0) continue;
    const entry = readPriceEntry(pricesByCoinId, s.coinId, 'pricesByCoinId');
    const row = {
      coinId: s.coinId,
      symbol: s.symbol,
      quantity: s.quantity,
      avgCost: s.costBasis / s.quantity,
      invested: s.costBasis,
      currentPrice: entry ? entry.price : null,
      value: null,
      unrealizedPl: null,
      unrealizedPlPct: null,
      allocationPct: null,
      change24h: entry ? entry.change24h : null,
      priced: entry !== null,
    };
    if (entry) {
      row.value = s.quantity * entry.price;
      row.unrealizedPl = row.value - s.costBasis;
      row.unrealizedPlPct = s.costBasis > 0
        ? (row.unrealizedPl / s.costBasis) * 100
        : null;
      totalInvested += s.costBasis;
      totalValue += row.value;
      if (entry.change24h !== null) {
        dailyPl = (dailyPl ?? 0) + dailyPlOf(row.value, entry.change24h);
      }
    } else {
      unpricedCount += 1;
    }
    holdings.push(row);
  }
  for (const row of holdings) {
    if (row.priced) {
      row.allocationPct = totalValue > 0 ? (row.value / totalValue) * 100 : 0;
    }
  }
  holdings.sort((a, b) => {
    if (a.priced !== b.priced) return a.priced ? -1 : 1;
    if (a.priced && b.value !== a.value) return b.value - a.value;
    return a.symbol.localeCompare(b.symbol);
  });

  const unrealizedPl = totalValue - totalInvested;
  const { best, worst } = pickBestWorst(holdings.filter((r) => r.invested > 0));
  return assertResultFinite({
    holdings,
    totalInvested,
    totalValue,
    unrealizedPl,
    unrealizedPlPct: totalInvested > 0 ? (unrealizedPl / totalInvested) * 100 : null,
    realizedPl,
    dailyPl,
    best,
    worst,
    unpricedCount,
  });
}

/**
 * Value LEGACY holdings {id, symbol, quantity, buyPrice, currentPrice}.
 * These stay separate from the transaction portfolio and are never
 * auto-converted (see module header). The live price from pricesBySymbol
 * (keys matched case-insensitively; number or {price, change24h}) wins when
 * present, otherwise the stored currentPrice is used; `priceSource` says
 * which. Rows keep input order. Totals mirror summarizeTransactions:
 * dailyPl is null when no row carries change24h, best/worst by
 * unrealizedPlPct among rows with cost > 0 (or null).
 */
export function legacyHoldingsSummary(holdings, pricesBySymbol = {}) {
  if (!Array.isArray(holdings)) throw new TypeError('holdings must be an array');
  // Normalise price-map keys to upper-case symbols once.
  let priceMap = pricesBySymbol;
  if (isPlainObject(pricesBySymbol)) {
    priceMap = {};
    for (const [k, v] of Object.entries(pricesBySymbol)) {
      priceMap[k.trim().toUpperCase()] = v;
    }
  } else if (pricesBySymbol instanceof Map) {
    priceMap = new Map([...pricesBySymbol.entries()]
      .map(([k, v]) => [String(k).trim().toUpperCase(), v]));
  } else if (pricesBySymbol !== null && pricesBySymbol !== undefined) {
    throw new TypeError('pricesBySymbol must be an object or a Map');
  }

  let totalInvested = 0;
  let totalValue = 0;
  let dailyPl = null;
  const rows = holdings.map((h, i) => {
    const at = `holdings[${i}]`;
    if (!isPlainObject(h)) throw new TypeError(`${at} must be an object`);
    if (h.id === undefined || h.id === null || h.id === '') {
      throw new TypeError(`${at}.id is required`);
    }
    const symbol = assertNonEmptyString(`${at}.symbol`, h.symbol).toUpperCase();
    assertPositive(`${at}.quantity`, h.quantity);
    assertNonNegative(`${at}.buyPrice`, h.buyPrice);
    const storedCurrentPrice = h.currentPrice ?? 0;
    assertNonNegative(`${at}.currentPrice`, storedCurrentPrice);
    const entry = readPriceEntry(priceMap, symbol, 'pricesBySymbol');
    const currentPrice = entry ? entry.price : storedCurrentPrice;
    const invested = h.quantity * h.buyPrice;
    const value = h.quantity * currentPrice;
    totalInvested += invested;
    totalValue += value;
    if (entry && entry.change24h !== null) {
      dailyPl = (dailyPl ?? 0) + dailyPlOf(value, entry.change24h);
    }
    return {
      id: h.id,
      symbol,
      quantity: h.quantity,
      buyPrice: h.buyPrice,
      currentPrice,
      storedCurrentPrice,
      priceSource: entry ? 'live' : 'stored',
      invested,
      value,
      unrealizedPl: value - invested,
      unrealizedPlPct: invested > 0 ? ((value - invested) / invested) * 100 : null,
      allocationPct: 0, // filled below, once totalValue is known
      change24h: entry ? entry.change24h : null,
    };
  });
  for (const row of rows) {
    row.allocationPct = totalValue > 0 ? (row.value / totalValue) * 100 : 0;
  }
  const unrealizedPl = totalValue - totalInvested;
  const { best, worst } = pickBestWorst(rows.filter((r) => r.invested > 0));
  return assertResultFinite({
    holdings: rows,
    totalInvested,
    totalValue,
    unrealizedPl,
    unrealizedPlPct: totalInvested > 0 ? (unrealizedPl / totalInvested) * 100 : null,
    dailyPl,
    best,
    worst,
  });
}

/**
 * Allocation percentages for [{label, value}] -> [{label, value, pct}]
 * in input order. pct is 0 for every row when the total value is 0.
 */
export function allocation(rows) {
  if (!Array.isArray(rows)) throw new TypeError('rows must be an array');
  const clean = rows.map((r, i) => {
    if (!isPlainObject(r)) throw new TypeError(`rows[${i}] must be an object`);
    const label = assertNonEmptyString(`rows[${i}].label`, r.label);
    assertNonNegative(`rows[${i}].value`, r.value);
    return { label, value: r.value };
  });
  const total = clean.reduce((sum, r) => sum + r.value, 0);
  return assertResultFinite(clean.map((r) => ({
    ...r,
    pct: total > 0 ? (r.value / total) * 100 : 0,
  })));
}

// ---------------------------------------------------------------------------
// Price alerts
// ---------------------------------------------------------------------------

function normalizeAlert(alert, at) {
  if (!isPlainObject(alert)) throw new TypeError(`${at} must be an object`);
  assertPositive(`${at}.target`, alert.target);
  if (alert.direction !== 'above' && alert.direction !== 'below') {
    throw new RangeError(`${at}.direction must be 'above' or 'below'`);
  }
  const active = alert.active ?? true;
  if (typeof active !== 'boolean') throw new TypeError(`${at}.active must be a boolean`);
  let triggeredAt = null;
  if (alert.triggeredAt !== undefined && alert.triggeredAt !== null) {
    triggeredAt = toTimestampMs(`${at}.triggeredAt`, alert.triggeredAt);
  }
  return { target: alert.target, direction: alert.direction, active, triggeredAt };
}

/**
 * Would this alert fire at `price`? Only active, not-yet-triggered alerts
 * can fire. Thresholds are inclusive: 'above' fires at price >= target,
 * 'below' at price <= target.
 */
export function alertTriggered(alert, price) {
  const a = normalizeAlert(alert, 'alert');
  assertNonNegative('price', price);
  if (!a.active || a.triggeredAt !== null) return false;
  return a.direction === 'above' ? price >= a.target : price <= a.target;
}

/**
 * Ids of alerts that fire at the given prices, in input order. Alerts need
 * {id, coinId, target, direction, active, triggeredAt}; an alert whose coin
 * has no price in pricesByCoinId is skipped (not fired). Inactive or
 * already-triggered alerts never fire. Pure: marking them triggered is the
 * caller's job.
 */
export function checkAlerts(alerts, pricesByCoinId = {}) {
  if (!Array.isArray(alerts)) throw new TypeError('alerts must be an array');
  const fired = [];
  alerts.forEach((alert, i) => {
    if (!isPlainObject(alert)) throw new TypeError(`alerts[${i}] must be an object`);
    if (alert.id === undefined || alert.id === null || alert.id === '') {
      throw new TypeError(`alerts[${i}].id is required`);
    }
    const coinId = assertNonEmptyString(`alerts[${i}].coinId`, alert.coinId);
    const entry = readPriceEntry(pricesByCoinId, coinId, 'pricesByCoinId');
    if (!entry) return;
    if (alertTriggered(alert, entry.price)) fired.push(alert.id);
  });
  return fired;
}

// ---------------------------------------------------------------------------
// Chart statistics + formatting
// ---------------------------------------------------------------------------

/**
 * Stats for chart points [{t, price}] -> {first, last, high, low, changePct}
 * where first/last are chronological (input order does not matter) and
 * changePct is ((last - first) / first) * 100. Prices must be > 0.
 */
export function chartStats(points) {
  if (!Array.isArray(points) || points.length === 0) {
    throw new RangeError('points must contain at least one point');
  }
  const clean = points.map((p, i) => {
    if (!isPlainObject(p)) throw new TypeError(`points[${i}] must be an object`);
    assertFinite(`points[${i}].t`, p.t);
    assertPositive(`points[${i}].price`, p.price);
    return { t: p.t, price: p.price };
  }).sort((a, b) => a.t - b.t);
  const first = clean[0].price;
  const last = clean[clean.length - 1].price;
  let high = first;
  let low = first;
  for (const p of clean) {
    if (p.price > high) high = p.price;
    if (p.price < low) low = p.price;
  }
  return assertResultFinite({
    first, last, high, low, changePct: ((last - first) / first) * 100,
  });
}

function currencyFormatter(locale, currency, options) {
  assertNonEmptyString('locale', locale);
  if (currency === null) return new Intl.NumberFormat(locale, options);
  const code = assertNonEmptyString('currency', currency).toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) {
    throw new RangeError('currency must be a 3-letter code such as USD, EUR or MAD');
  }
  return new Intl.NumberFormat(locale, { style: 'currency', currency: code, ...options });
}

/**
 * Adaptive price formatting via Intl:
 *   value >= 1000  -> 2 decimals            ($67,890.12)
 *   value >= 1     -> 2..4 decimals         ($1.50, $1.2346)
 *   value >= 0.01  -> 4 decimals            ($0.1234)
 *   value < 0.01   -> enough decimals (up to 12) for ~4 significant digits,
 *                     so tiny coin prices never render as $0.00
 *                     ($0.00001235, $0.00000000123)
 * Zero renders with 2 decimals. Negative values throw.
 */
export function formatPrice(value, currency = 'USD', locale = 'en-US') {
  assertNonNegative('value', value);
  let minFrac;
  let maxFrac;
  if (value === 0 || value >= 1000) { minFrac = 2; maxFrac = 2; }
  else if (value >= 1) { minFrac = 2; maxFrac = 4; }
  else if (value >= 0.01) { minFrac = 4; maxFrac = 4; }
  else {
    maxFrac = Math.min(12, Math.max(4, Math.ceil(-Math.log10(value)) + 3));
    minFrac = Math.min(4, maxFrac);
  }
  return currencyFormatter(locale, currency, {
    minimumFractionDigits: minFrac,
    maximumFractionDigits: maxFrac,
  }).format(value);
}

/**
 * Compact formatting for market caps / volumes: $1.23T, €456.7B.
 * Pass currency = null for a plain compact number.
 */
export function formatCompact(value, currency = 'USD', locale = 'en-US') {
  assertNonNegative('value', value);
  return currencyFormatter(locale, currency, {
    notation: 'compact',
    maximumFractionDigits: 2,
  }).format(value);
}

/**
 * Signed percentage: formatPct(2.5) -> "+2.50%", formatPct(-1) -> "-1.00%",
 * formatPct(0) -> "0.00%". Input is in percent units (2.5 means 2.5%).
 */
export function formatPct(value, locale = 'en-US', maximumFractionDigits = 2) {
  assertFinite('value', value);
  assertNonEmptyString('locale', locale);
  if (!Number.isInteger(maximumFractionDigits)
      || maximumFractionDigits < 0 || maximumFractionDigits > 6) {
    throw new RangeError('maximumFractionDigits must be an integer between 0 and 6');
  }
  return new Intl.NumberFormat(locale, {
    style: 'percent',
    signDisplay: 'exceptZero',
    minimumFractionDigits: maximumFractionDigits,
    maximumFractionDigits,
  }).format(value / 100);
}

/**
 * i18n key for a Fear & Greed value (alternative.me bands):
 * 0-24 extremeFear, 25-44 fear, 45-55 neutral, 56-74 greed,
 * 75-100 extremeGreed.
 */
export function fearGreedLabelKey(value) {
  assertFinite('value', value);
  if (value < 0 || value > 100) throw new RangeError('value must be between 0 and 100');
  if (value < 25) return 'extremeFear';
  if (value < 45) return 'fear';
  if (value <= 55) return 'neutral';
  if (value < 75) return 'greed';
  return 'extremeGreed';
}

// ---------------------------------------------------------------------------
// Export / import validation (v2 envelope + legacy history array)
// ---------------------------------------------------------------------------

function normalizeHistoryEntry(entry, i) {
  const at = `history[${i}]`;
  if (!isPlainObject(entry)) throw new TypeError(`${at} must be an object`);
  assertNonEmptyString(`${at}.kind`, entry.kind);
  if (entry.createdAt !== undefined && entry.createdAt !== null) {
    toTimestampMs(`${at}.createdAt`, entry.createdAt); // validate only
  }
  return { ...entry };
}

function normalizeLegacyHolding(h, i) {
  const at = `holdings[${i}]`;
  if (!isPlainObject(h)) throw new TypeError(`${at} must be an object`);
  const symbol = assertNonEmptyString(`${at}.symbol`, h.symbol).toUpperCase();
  assertPositive(`${at}.quantity`, h.quantity);
  assertNonNegative(`${at}.buyPrice`, h.buyPrice);
  const currentPrice = h.currentPrice ?? 0;
  assertNonNegative(`${at}.currentPrice`, currentPrice);
  return { id: h.id ?? null, symbol, quantity: h.quantity, buyPrice: h.buyPrice, currentPrice };
}

function normalizeWatchlistEntry(entry, i) {
  const at = `watchlist[${i}]`;
  if (typeof entry === 'string') {
    return { coinId: assertNonEmptyString(at, entry), symbol: null, name: null, image: null };
  }
  if (!isPlainObject(entry)) throw new TypeError(`${at} must be a coin id string or an object`);
  const coinId = assertNonEmptyString(`${at}.coinId`, entry.coinId ?? entry.id);
  const symbol = entry.symbol === undefined || entry.symbol === null
    ? null
    : assertNonEmptyString(`${at}.symbol`, entry.symbol).toUpperCase();
  return {
    coinId,
    symbol,
    name: cleanString(entry.name),
    image: cleanString(entry.image),
  };
}

function normalizeExportAlert(alert, i) {
  const at = `alerts[${i}]`;
  if (!isPlainObject(alert)) throw new TypeError(`${at} must be an object`);
  const coinId = assertNonEmptyString(`${at}.coinId`, alert.coinId);
  const { target, direction, active, triggeredAt } = normalizeAlert(alert, at);
  const symbol = alert.symbol === undefined || alert.symbol === null
    ? null
    : assertNonEmptyString(`${at}.symbol`, alert.symbol).toUpperCase();
  return {
    id: alert.id ?? null, coinId, symbol, target, direction, active, triggeredAt,
  };
}

function assertUniqueIds(rows, label) {
  const seen = new Set();
  for (const row of rows) {
    if (row.id === null || row.id === undefined) continue;
    const key = `${typeof row.id}:${String(row.id)}`;
    if (seen.has(key)) throw new RangeError(`${label} contains duplicate id ${String(row.id)}`);
    seen.add(key);
  }
}

/**
 * Validate + normalise imported data. Returns a fresh v2 envelope:
 *   {version: 2, holdings, history, watchlist, alerts, transactions, settings}
 * Accepts either that envelope (missing collections default to [] / {}) or
 * the LEGACY export: a bare array of history entries (history only, every
 * other collection empty). Normalisation: symbols upper-cased, defaults
 * filled (feeUsd 0, note '', active true, currentPrice 0), transaction
 * datetimes rewritten as ISO strings, alert triggeredAt as ms epoch or null,
 * watchlist strings/objects unified to {coinId, symbol, name, image} and
 * deduplicated by coinId. Ids are preserved when present (null when absent)
 * and must be unique within a collection; the caller decides whether to
 * keep or strip them on insert. Transactions are also checked for oversell
 * (RangeError code 'OVERSELL'). Anything invalid throws with a path-like
 * message; nothing is partially returned.
 */
export function validateExportData(obj) {
  if (Array.isArray(obj)) {
    return {
      version: 2,
      holdings: [],
      history: obj.map(normalizeHistoryEntry),
      watchlist: [],
      alerts: [],
      transactions: [],
      settings: {},
    };
  }
  if (!isPlainObject(obj)) {
    throw new TypeError('export data must be a v2 object or a legacy history array');
  }
  if (obj.version !== 2) {
    throw new RangeError(`unsupported export version: ${String(obj.version)} (expected 2)`);
  }
  const collection = (name) => {
    const v = obj[name] ?? [];
    if (!Array.isArray(v)) throw new TypeError(`${name} must be an array`);
    return v;
  };
  const settings = obj.settings ?? {};
  if (!isPlainObject(settings)) throw new TypeError('settings must be an object');

  const holdings = collection('holdings').map(normalizeLegacyHolding);
  const history = collection('history').map(normalizeHistoryEntry);
  const alerts = collection('alerts').map(normalizeExportAlert);
  const transactions = collection('transactions').map((tx, i) => {
    // Ids are optional in an import file; synthesise a placeholder only for
    // validation, then restore null so the caller can assign fresh ids.
    const n = normalizeTransaction(
      isPlainObject(tx) && (tx.id === undefined || tx.id === null)
        ? { ...tx, id: `__import_${i}` }
        : tx,
      i,
    );
    return {
      id: isPlainObject(tx) ? (tx.id ?? null) : null,
      coinId: n.coinId,
      symbol: n.symbol,
      type: n.type,
      quantity: n.quantity,
      priceUsd: n.priceUsd,
      feeUsd: n.feeUsd,
      datetime: new Date(n.datetimeMs).toISOString(),
      note: n.note,
    };
  });
  const watchlist = [];
  const watchSeen = new Set();
  collection('watchlist').forEach((entry, i) => {
    const n = normalizeWatchlistEntry(entry, i);
    if (watchSeen.has(n.coinId)) return;
    watchSeen.add(n.coinId);
    watchlist.push(n);
  });

  assertUniqueIds(holdings, 'holdings');
  assertUniqueIds(alerts, 'alerts');
  assertUniqueIds(transactions, 'transactions');
  // Integrity: an import must not create an impossible (oversold) portfolio.
  summarizeTransactions(
    transactions.map((tx, i) => ({ ...tx, id: tx.id ?? `__import_${i}` })),
    {},
  );

  return {
    version: 2,
    holdings,
    history,
    watchlist,
    alerts,
    transactions,
    settings: { ...settings },
  };
}

// ---------------------------------------------------------------------------
// Cache freshness + retry backoff
// ---------------------------------------------------------------------------

/**
 * Is a cache entry saved at `savedAt` (ms epoch / Date / date string) still
 * fresh at `now` (default: current time) for a TTL of `ttlMs`?
 * Fresh means 0 <= age < ttlMs; a future savedAt (clock skew) is not fresh.
 */
export function cacheFresh(savedAt, ttlMs, now = Date.now()) {
  const savedMs = toTimestampMs('savedAt', savedAt);
  assertNonNegative('ttlMs', ttlMs);
  const nowMs = toTimestampMs('now', now);
  const age = nowMs - savedMs;
  return age >= 0 && age < ttlMs;
}

/**
 * Exponential backoff delay for retry `attempt` (0 = first retry):
 * baseMs * 2^attempt, capped at maxMs. Defaults: 1s, 2s, 4s, ... 30s cap.
 * Deterministic on purpose (pure logic); callers may add their own jitter.
 */
export function backoffDelayMs(attempt, { baseMs = 1000, maxMs = 30000 } = {}) {
  if (!Number.isInteger(attempt) || attempt < 0) {
    throw new RangeError('attempt must be an integer of 0 or greater');
  }
  assertPositive('baseMs', baseMs);
  assertPositive('maxMs', maxMs);
  if (maxMs < baseMs) throw new RangeError('maxMs must be at least baseMs');
  return Math.min(maxMs, baseMs * 2 ** attempt);
}
