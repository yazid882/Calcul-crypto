import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMarkets, parseMarketChart, parseSearch, parseFearGreed, parseFx,
  convertViaUsd, convertAmount, fiatUnitUsdValue, dcaBuys,
  summarizeTransactions, legacyHoldingsSummary, allocation,
  alertTriggered, checkAlerts, chartStats,
  formatPrice, formatCompact, formatPct, fearGreedLabelKey,
  validateExportData, cacheFresh, backoffDelayMs,
} from '../js/platform.js';

const close = (actual, expected, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= eps * Math.max(1, Math.abs(expected)),
    `expected ${actual} ≈ ${expected}`);

// --- parseMarkets (CoinGecko /coins/markets fixture) ---
test('parseMarkets maps fields and upper-cases symbol', () => {
  const rows = parseMarkets([
    {
      id: 'bitcoin', symbol: 'btc', name: 'Bitcoin',
      image: 'https://example.test/btc.png', current_price: 67890.12,
      market_cap: 1_340_000_000_000, market_cap_rank: 1,
      total_volume: 28_000_000_000, price_change_percentage_24h: 2.5,
    },
    {
      id: 'ethereum', symbol: 'eth', name: 'Ethereum', image: null,
      current_price: '3500.5', market_cap: null, market_cap_rank: 2,
      total_volume: 12_000_000_000, price_change_percentage_24h: null,
    },
  ]);
  assert.deepEqual(rows[0], {
    id: 'bitcoin', symbol: 'BTC', name: 'Bitcoin',
    image: 'https://example.test/btc.png', priceUsd: 67890.12,
    marketCap: 1_340_000_000_000, rank: 1,
    volume24h: 28_000_000_000, change24h: 2.5,
  });
  assert.equal(rows[1].priceUsd, 3500.5); // numeric string coerced
  assert.equal(rows[1].marketCap, null);  // optional fields -> null
  assert.equal(rows[1].change24h, null);
  assert.equal(rows[1].image, null);
});

test('parseMarkets filters malformed rows and duplicate ids', () => {
  const rows = parseMarkets([
    null,
    'bitcoin',
    { symbol: 'btc', name: 'No id', current_price: 1 },
    { id: 'x', name: 'No symbol', current_price: 1 },
    { id: 'x', symbol: 'x', current_price: 1 },               // no name
    { id: 'x', symbol: 'x', name: 'Zero price', current_price: 0 },
    { id: 'x', symbol: 'x', name: 'NaN price', current_price: NaN },
    { id: 'x', symbol: 'x', name: 'Bool price', current_price: true },
    { id: 'ok', symbol: 'ok', name: 'OK', current_price: 1.5 },
    { id: 'ok', symbol: 'ok', name: 'OK duplicate', current_price: 2.5 },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].priceUsd, 1.5); // first occurrence wins
  assert.throws(() => parseMarkets({ coins: [] }), TypeError);
  assert.throws(() => parseMarkets(null), TypeError);
});

// --- parseMarketChart ---
test('parseMarketChart sorts, dedupes (last wins) and drops bad points', () => {
  const points = parseMarketChart({
    prices: [
      [3000, 30],
      [1000, 10],
      [2000, 20],
      [2000, 21],          // correction for same t: last wins
      [4000, 0],           // non-positive price dropped
      ['bad', 40],
      [5000],              // too short
      'nope',
      [6000, '60.5'],
    ],
    market_caps: [[1000, 1]],
    total_volumes: [[1000, 1]],
  });
  assert.deepEqual(points, [
    { t: 1000, price: 10 },
    { t: 2000, price: 21 },
    { t: 3000, price: 30 },
    { t: 6000, price: 60.5 },
  ]);
  assert.deepEqual(parseMarketChart([[2, 2], [1, 1]]),
    [{ t: 1, price: 1 }, { t: 2, price: 2 }]); // bare array accepted
  assert.throws(() => parseMarketChart({}), TypeError);
  assert.throws(() => parseMarketChart(null), TypeError);
});

// --- parseSearch ---
test('parseSearch maps coins, picks thumb image, filters malformed', () => {
  const rows = parseSearch({
    coins: [
      { id: 'bitcoin', name: 'Bitcoin', symbol: 'btc', market_cap_rank: 1, thumb: 't.png', large: 'l.png' },
      { id: 'bitcoin-cash', name: 'Bitcoin Cash', symbol: 'bch', market_cap_rank: null, large: 'l2.png' },
      { id: 'bitcoin', name: 'Dupe', symbol: 'btc' },
      { name: 'No id', symbol: 'x' },
      null,
    ],
    exchanges: [],
  });
  assert.deepEqual(rows, [
    { id: 'bitcoin', symbol: 'BTC', name: 'Bitcoin', image: 't.png', rank: 1 },
    { id: 'bitcoin-cash', symbol: 'BCH', name: 'Bitcoin Cash', image: 'l2.png', rank: null },
  ]);
  assert.throws(() => parseSearch({}), TypeError);
});

// --- parseFearGreed (alternative.me fixture) ---
test('parseFearGreed sorts newest first and converts seconds to ms', () => {
  const rows = parseFearGreed({
    name: 'Fear and Greed Index',
    data: [
      { value: '30', value_classification: 'Fear', timestamp: '1700000000' },
      { value: '55', value_classification: 'Neutral', timestamp: '1700086400' },
      { value: '101', value_classification: 'Broken', timestamp: '1700172800' },
      { value: '40', value_classification: 'Fear', timestamp: 'bad' },
      { value: '72', timestamp: '1700172800' }, // classification derived
    ],
    metadata: { error: null },
  });
  assert.deepEqual(rows, [
    { value: 72, classification: 'Greed', timestamp: 1700172800000 },
    { value: 55, classification: 'Neutral', timestamp: 1700086400000 },
    { value: 30, classification: 'Fear', timestamp: 1700000000000 },
  ]);
  assert.throws(() => parseFearGreed({}), TypeError);
});

test('fearGreedLabelKey bands and validation', () => {
  assert.equal(fearGreedLabelKey(0), 'extremeFear');
  assert.equal(fearGreedLabelKey(24), 'extremeFear');
  assert.equal(fearGreedLabelKey(25), 'fear');
  assert.equal(fearGreedLabelKey(44), 'fear');
  assert.equal(fearGreedLabelKey(45), 'neutral');
  assert.equal(fearGreedLabelKey(55), 'neutral');
  assert.equal(fearGreedLabelKey(56), 'greed');
  assert.equal(fearGreedLabelKey(74), 'greed');
  assert.equal(fearGreedLabelKey(75), 'extremeGreed');
  assert.equal(fearGreedLabelKey(100), 'extremeGreed');
  assert.throws(() => fearGreedLabelKey(-1), RangeError);
  assert.throws(() => fearGreedLabelKey(101), RangeError);
  assert.throws(() => fearGreedLabelKey(NaN), TypeError);
});

// --- parseFx ---
test('parseFx accepts open.er-api shape and forces USD = 1', () => {
  const fx = parseFx({
    result: 'success',
    base_code: 'USD',
    rates: { USD: 1, EUR: 0.92, MAD: 9.98, GBP: 0.79 },
    time_last_update_utc: 'Thu, 17 Dec 2026 00:02:31 +0000',
  });
  assert.equal(fx.base, 'USD');
  assert.equal(fx.rates.USD, 1);
  assert.equal(fx.rates.MAD, 9.98);
  assert.equal(fx.updatedUtc, '2026-12-17T00:02:31.000Z');
});

test('parseFx accepts exchangerate.host / Frankfurter date shape', () => {
  const fx = parseFx({ base: 'USD', date: '2026-12-17', rates: { eur: 0.92, mad: 10 } });
  assert.equal(fx.rates.EUR, 0.92); // keys upper-cased
  assert.equal(fx.rates.USD, 1);    // injected when absent
  assert.equal(fx.updatedUtc, '2026-12-17T00:00:00.000Z');
});

test('parseFx throws on unusable payloads instead of guessing', () => {
  const good = { base: 'USD', date: '2026-12-17', rates: { EUR: 0.92, MAD: 10 } };
  assert.throws(() => parseFx(null), TypeError);
  assert.throws(() => parseFx({ ...good, result: 'error' }), RangeError);
  assert.throws(() => parseFx({ ...good, base: 'EUR' }), RangeError);
  assert.throws(() => parseFx({ ...good, rates: { EUR: 0.92 } }), RangeError); // no MAD
  assert.throws(() => parseFx({ ...good, rates: { MAD: 10 } }), RangeError);   // no EUR
  assert.throws(() => parseFx({ ...good, rates: { EUR: 0, MAD: 10 } }), RangeError);
  assert.throws(() => parseFx({ ...good, rates: { EUR: 0.92, MAD: -10 } }), RangeError);
  assert.throws(() => parseFx({ ...good, rates: { EUR: 0.92, MAD: 10, USD: 2 } }), RangeError);
  assert.throws(() => parseFx({ base: 'USD', rates: { EUR: 0.92, MAD: 10 } }), TypeError);
});

// --- conversion via USD ---
test('convertViaUsd converts BTC -> MAD through USD', () => {
  // 1 BTC = 60000 USD; 10 MAD per USD -> 1 MAD = 0.1 USD.
  assert.equal(fiatUnitUsdValue(10), 0.1);
  assert.equal(convertViaUsd(0.5, 60000, fiatUnitUsdValue(10)), 300000);
  // ...and back: 300000 MAD -> 0.5 BTC.
  close(convertViaUsd(300000, fiatUnitUsdValue(10), 60000), 0.5);
  // Fiat -> fiat: 100 EUR (0.92 per USD) -> MAD (10 per USD).
  close(convertViaUsd(100, fiatUnitUsdValue(0.92), fiatUnitUsdValue(10)), (100 / 0.92) * 10);
  // USD is its own unit value 1.
  assert.equal(convertViaUsd(2, 3500, 1), 7000);
  assert.equal(convertAmount, convertViaUsd); // documented alias
  assert.equal(convertViaUsd(0, 60000, 0.1), 0);
});

test('converter rejects invalid inputs', () => {
  assert.throws(() => convertViaUsd(-1, 60000, 0.1), RangeError);
  assert.throws(() => convertViaUsd(1, 0, 0.1), RangeError);
  assert.throws(() => convertViaUsd(1, 60000, NaN), TypeError);
  assert.throws(() => fiatUnitUsdValue(0), RangeError);
  assert.throws(() => fiatUnitUsdValue(-10), RangeError);
});

// --- dcaBuys ---
test('dcaBuys includes fees in invested, average and break-even', () => {
  const r = dcaBuys([
    { price: 100, quantity: 1, fee: 1 },   // 101
    { price: 50, quantity: 2, fee: 1 },    // 101
    { price: 200, quantity: 0.5 },         // 100, no fee
  ], 80);
  assert.equal(r.totalInvested, 302);
  assert.equal(r.totalQuantity, 3.5);
  close(r.avgBuyPrice, 302 / 3.5);
  assert.equal(r.breakEvenPrice, r.avgBuyPrice);
  assert.equal(r.currentValue, 280);
  assert.equal(r.unrealizedPl, -22);
  close(r.unrealizedPlPct, (-22 / 302) * 100);
  // Selling everything at break-even exactly recovers the invested amount.
  close(r.totalQuantity * r.breakEvenPrice, r.totalInvested);
});

test('dcaBuys without current price leaves valuation null', () => {
  const r = dcaBuys([{ price: 100, quantity: 2 }]);
  assert.equal(r.currentValue, null);
  assert.equal(r.unrealizedPl, null);
  assert.equal(r.unrealizedPlPct, null);
  assert.equal(r.breakEvenPrice, 100);
  assert.throws(() => dcaBuys([]), RangeError);
  assert.throws(() => dcaBuys([{ price: 0, quantity: 1 }]), RangeError);
  assert.throws(() => dcaBuys([{ price: 1, quantity: 1, fee: -1 }]), RangeError);
  assert.throws(() => dcaBuys([{ price: 1, quantity: 1 }], -5), RangeError);
});

// --- summarizeTransactions ---
const tx = (over) => ({
  id: over.id ?? Math.random().toString(36).slice(2),
  coinId: 'bitcoin', symbol: 'btc', type: 'buy', quantity: 1,
  priceUsd: 100, feeUsd: 0, datetime: '2026-01-01T00:00:00.000Z', note: '',
  ...over,
});

test('summarizeTransactions: multi-buy average cost with fees, then partial sell', () => {
  // Buy 1 @100 +1 fee, buy 1 @200 +1 fee -> 2 coins, cost 302, avg 151.
  // Sell 1 @300 -2 fee -> realized = 300 - 2 - 151 = 147.
  // Remaining: 1 coin, cost basis 151. At price 250: value 250, +99.
  const r = summarizeTransactions([
    tx({ id: 2, quantity: 1, priceUsd: 200, feeUsd: 1, datetime: '2026-02-01T00:00:00Z' }),
    tx({ id: 1, quantity: 1, priceUsd: 100, feeUsd: 1, datetime: '2026-01-01T00:00:00Z' }),
    tx({ id: 3, type: 'sell', quantity: 1, priceUsd: 300, feeUsd: 2, datetime: '2026-03-01T00:00:00Z' }),
  ], { bitcoin: { price: 250, change24h: 10 } });
  assert.equal(r.holdings.length, 1);
  const h = r.holdings[0];
  assert.equal(h.symbol, 'BTC');
  assert.equal(h.quantity, 1);
  assert.equal(h.avgCost, 151);
  assert.equal(h.invested, 151);
  assert.equal(h.currentPrice, 250);
  assert.equal(h.value, 250);
  assert.equal(h.unrealizedPl, 99);
  close(h.unrealizedPlPct, (99 / 151) * 100);
  assert.equal(h.allocationPct, 100);
  assert.equal(h.change24h, 10);
  assert.equal(h.priced, true);
  assert.equal(r.totalInvested, 151);
  assert.equal(r.totalValue, 250);
  assert.equal(r.unrealizedPl, 99);
  assert.equal(r.realizedPl, 147);
  close(r.dailyPl, (250 * 10) / 110); // value*change/(100+change)
  assert.equal(r.best, h);
  assert.equal(r.worst, h);
  assert.equal(r.unpricedCount, 0);
});

test('summarizeTransactions: realised loss, full exit, allocation, best/worst', () => {
  const r = summarizeTransactions([
    tx({ id: 1, coinId: 'bitcoin', symbol: 'BTC', quantity: 2, priceUsd: 100, datetime: '2026-01-01T00:00:00Z' }),
    tx({ id: 2, coinId: 'ethereum', symbol: 'ETH', quantity: 10, priceUsd: 10, datetime: '2026-01-02T00:00:00Z' }),
    tx({ id: 3, coinId: 'solana', symbol: 'SOL', quantity: 5, priceUsd: 20, datetime: '2026-01-03T00:00:00Z' }),
    // Sell all SOL at a loss: 5*10 - 5*20 = -50 realised, coin leaves holdings.
    tx({ id: 4, coinId: 'solana', symbol: 'SOL', type: 'sell', quantity: 5, priceUsd: 10, datetime: '2026-01-04T00:00:00Z' }),
  ], { bitcoin: 150, ethereum: 5 }); // plain-number prices, no change24h
  assert.deepEqual(r.holdings.map((h) => h.coinId), ['bitcoin', 'ethereum']); // by value desc
  assert.equal(r.realizedPl, -50);
  assert.equal(r.totalInvested, 300); // 200 BTC + 100 ETH remaining basis
  assert.equal(r.totalValue, 350);    // 300 + 50
  assert.equal(r.unrealizedPl, 50);
  close(r.unrealizedPlPct, (50 / 300) * 100);
  close(r.holdings[0].allocationPct, (300 / 350) * 100);
  close(r.holdings[0].allocationPct + r.holdings[1].allocationPct, 100);
  assert.equal(r.best.coinId, 'bitcoin');   // +50%
  assert.equal(r.worst.coinId, 'ethereum'); // -50%
  assert.equal(r.dailyPl, null); // no change24h anywhere -> unknown, not 0
});

test('summarizeTransactions: unpriced holdings are excluded from totals', () => {
  const r = summarizeTransactions([
    tx({ id: 1, quantity: 1, priceUsd: 100 }),
    tx({ id: 2, coinId: 'obscure-coin', symbol: 'OBS', quantity: 1000, priceUsd: 1, datetime: '2026-01-02T00:00:00Z' }),
  ], { bitcoin: 120 });
  assert.equal(r.unpricedCount, 1);
  const obs = r.holdings.find((h) => h.coinId === 'obscure-coin');
  assert.equal(obs.priced, false);
  assert.equal(obs.currentPrice, null);
  assert.equal(obs.value, null);
  assert.equal(obs.unrealizedPl, null);
  assert.equal(obs.allocationPct, null);
  assert.equal(obs.invested, 1000); // basis still reported per holding...
  assert.equal(r.totalInvested, 100); // ...but excluded from totals
  assert.equal(r.totalValue, 120);
  assert.equal(r.unrealizedPl, 20);
  assert.equal(r.holdings[1], obs); // unpriced sorted last
});

test('summarizeTransactions: oversell throws RangeError with code OVERSELL', () => {
  const sellTooMuch = () => summarizeTransactions([
    tx({ id: 1, quantity: 1, priceUsd: 100 }),
    tx({ id: 2, type: 'sell', quantity: 1.5, priceUsd: 100, datetime: '2026-01-02T00:00:00Z' }),
  ], {});
  assert.throws(sellTooMuch, (err) => {
    assert.ok(err instanceof RangeError);
    assert.equal(err.code, 'OVERSELL');
    assert.match(err.message, /OVERSELL/);
    return true;
  });
  // Selling a coin never bought is also an oversell.
  assert.throws(
    () => summarizeTransactions([tx({ id: 1, type: 'sell', quantity: 1 })], {}),
    (err) => err.code === 'OVERSELL');
  // Chronology matters: a sell dated before its covering buy oversells.
  assert.throws(() => summarizeTransactions([
    tx({ id: 1, quantity: 1, datetime: '2026-02-01T00:00:00Z' }),
    tx({ id: 2, type: 'sell', quantity: 1, datetime: '2026-01-01T00:00:00Z' }),
  ], {}), (err) => err.code === 'OVERSELL');
  // Float dust within epsilon is clamped, not an oversell.
  const dust = summarizeTransactions([
    tx({ id: 1, quantity: 0.3, priceUsd: 100 }),
    tx({ id: 2, type: 'sell', quantity: 0.1 + 0.2, priceUsd: 100, datetime: '2026-01-02T00:00:00Z' }),
  ], { bitcoin: 100 });
  assert.equal(dust.holdings.length, 0);
  close(dust.realizedPl, 0);
});

test('summarizeTransactions: empty input and invalid records', () => {
  const empty = summarizeTransactions([], {});
  assert.deepEqual(empty.holdings, []);
  assert.equal(empty.totalValue, 0);
  assert.equal(empty.unrealizedPlPct, null);
  assert.equal(empty.best, null);
  assert.equal(empty.worst, null);
  assert.throws(() => summarizeTransactions('nope', {}), TypeError);
  assert.throws(() => summarizeTransactions([tx({ type: 'hold' })], {}), RangeError);
  assert.throws(() => summarizeTransactions([tx({ quantity: 0 })], {}), RangeError);
  assert.throws(() => summarizeTransactions([tx({ feeUsd: -1 })], {}), RangeError);
  assert.throws(() => summarizeTransactions([tx({ datetime: 'not a date' })], {}), TypeError);
  assert.throws(() => summarizeTransactions([tx({ coinId: '' })], {}), TypeError);
  assert.throws(
    () => summarizeTransactions([tx({})], { bitcoin: { price: -1 } }), RangeError);
  assert.throws(
    () => summarizeTransactions([tx({})], { bitcoin: { price: 1, change24h: -100 } }),
    RangeError);
});

// --- legacyHoldingsSummary ---
test('legacyHoldingsSummary prefers live price, falls back to stored', () => {
  const r = legacyHoldingsSummary([
    { id: 1, symbol: 'btc', quantity: 0.5, buyPrice: 60000, currentPrice: 70000 },
    { id: 2, symbol: 'ETH', quantity: 2, buyPrice: 3000, currentPrice: 2500 },
  ], { BTC: { price: 80000, change24h: 5 } }); // ETH has no live price
  const [btc, eth] = r.holdings;
  assert.equal(btc.symbol, 'BTC');
  assert.equal(btc.currentPrice, 80000);
  assert.equal(btc.storedCurrentPrice, 70000);
  assert.equal(btc.priceSource, 'live');
  assert.equal(btc.invested, 30000);
  assert.equal(btc.value, 40000);
  assert.equal(eth.currentPrice, 2500);
  assert.equal(eth.priceSource, 'stored');
  assert.equal(r.totalInvested, 36000);
  assert.equal(r.totalValue, 45000);
  assert.equal(r.unrealizedPl, 9000);
  close(r.unrealizedPlPct, 25);
  close(btc.allocationPct + eth.allocationPct, 100);
  close(r.dailyPl, (40000 * 5) / 105); // only BTC carries change24h
  assert.equal(r.best.symbol, 'BTC');
  assert.equal(r.worst.symbol, 'ETH');
});

test('legacyHoldingsSummary: price keys are case-insensitive, validation', () => {
  const r = legacyHoldingsSummary(
    [{ id: 'a', symbol: 'SOL', quantity: 10, buyPrice: 20, currentPrice: 25 }],
    { sol: 30 });
  assert.equal(r.holdings[0].currentPrice, 30);
  assert.equal(r.holdings[0].priceSource, 'live');
  assert.equal(r.dailyPl, null);
  assert.deepEqual(legacyHoldingsSummary([], {}).holdings, []);
  assert.throws(
    () => legacyHoldingsSummary([{ id: 1, symbol: 'BTC', quantity: 0, buyPrice: 1, currentPrice: 1 }]),
    RangeError);
  assert.throws(
    () => legacyHoldingsSummary([{ symbol: 'BTC', quantity: 1, buyPrice: 1, currentPrice: 1 }]),
    TypeError); // id required
});

// --- allocation ---
test('allocation computes percentages and handles zero total', () => {
  assert.deepEqual(allocation([{ label: 'BTC', value: 75 }, { label: 'ETH', value: 25 }]),
    [{ label: 'BTC', value: 75, pct: 75 }, { label: 'ETH', value: 25, pct: 25 }]);
  assert.deepEqual(allocation([{ label: 'BTC', value: 0 }]),
    [{ label: 'BTC', value: 0, pct: 0 }]);
  assert.deepEqual(allocation([]), []);
  assert.throws(() => allocation([{ label: 'BTC', value: -1 }]), RangeError);
  assert.throws(() => allocation([{ label: '', value: 1 }]), TypeError);
});

// --- alerts ---
test('alertTriggered above/below are inclusive; inactive/triggered never fire', () => {
  const above = { target: 70000, direction: 'above', active: true, triggeredAt: null };
  assert.equal(alertTriggered(above, 69999.99), false);
  assert.equal(alertTriggered(above, 70000), true);
  assert.equal(alertTriggered(above, 71000), true);
  const below = { target: 50000, direction: 'below', active: true, triggeredAt: null };
  assert.equal(alertTriggered(below, 50000.01), false);
  assert.equal(alertTriggered(below, 50000), true);
  assert.equal(alertTriggered({ ...above, active: false }, 999999), false);
  assert.equal(alertTriggered({ ...above, triggeredAt: 1700000000000 }, 999999), false);
  assert.equal(alertTriggered({ ...above, triggeredAt: '2026-01-01T00:00:00Z' }, 999999), false);
  assert.throws(() => alertTriggered({ target: 0, direction: 'above' }, 1), RangeError);
  assert.throws(() => alertTriggered({ target: 1, direction: 'sideways' }, 1), RangeError);
  assert.throws(() => alertTriggered(above, NaN), TypeError);
});

test('checkAlerts returns fired ids in order, skips unpriced/inactive', () => {
  const alerts = [
    { id: 'a1', coinId: 'bitcoin', target: 70000, direction: 'above', active: true, triggeredAt: null },
    { id: 'a2', coinId: 'bitcoin', target: 60000, direction: 'below', active: true, triggeredAt: null },
    { id: 'a3', coinId: 'ethereum', target: 3000, direction: 'above', active: false, triggeredAt: null },
    { id: 'a4', coinId: 'solana', target: 100, direction: 'above', active: true, triggeredAt: null },
    { id: 'a5', coinId: 'ethereum', target: 3000, direction: 'above', active: true, triggeredAt: 1700000000000 },
  ];
  // solana has no price -> a4 skipped; a3 inactive; a5 already triggered.
  assert.deepEqual(
    checkAlerts(alerts, { bitcoin: 71000, ethereum: { price: 3500, change24h: 1 } }),
    ['a1']);
  assert.deepEqual(checkAlerts(alerts, {}), []);
  assert.throws(() => checkAlerts([{ coinId: 'bitcoin', target: 1, direction: 'above' }], {}),
    TypeError); // id required
});

// --- chartStats ---
test('chartStats uses chronological first/last regardless of input order', () => {
  const stats = chartStats([
    { t: 3000, price: 120 },
    { t: 1000, price: 100 },
    { t: 2000, price: 80 },
    { t: 4000, price: 150 },
  ]);
  assert.deepEqual(stats, { first: 100, last: 150, high: 150, low: 80, changePct: 50 });
  assert.deepEqual(chartStats([{ t: 1, price: 42 }]),
    { first: 42, last: 42, high: 42, low: 42, changePct: 0 });
  assert.throws(() => chartStats([]), RangeError);
  assert.throws(() => chartStats([{ t: 1, price: 0 }]), RangeError);
});

// --- formatting ---
test('formatPrice adapts decimals to magnitude', () => {
  assert.equal(formatPrice(67890.123), '$67,890.12');   // >= 1000: 2dp
  assert.equal(formatPrice(1234.5), '$1,234.50');
  assert.equal(formatPrice(1.5), '$1.50');               // >= 1: 2..4dp
  assert.equal(formatPrice(1.23456), '$1.2346');
  assert.equal(formatPrice(0.123456), '$0.1235');        // >= 0.01: 4dp
  assert.equal(formatPrice(0.01), '$0.0100');
  assert.equal(formatPrice(0), '$0.00');
});

test('formatPrice keeps tiny prices visible instead of $0.00', () => {
  assert.equal(formatPrice(0.000012345), '$0.00001235');
  assert.equal(formatPrice(0.001234), '$0.001234');
  assert.equal(formatPrice(0.00000000123), '$0.00000000123');
  assert.notEqual(formatPrice(0.0000001), '$0.00');
});

test('formatPrice supports other currencies and rejects bad input', () => {
  assert.match(formatPrice(1234.5, 'EUR'), /€/);
  assert.match(formatPrice(1234.5, 'MAD'), /MAD/);
  assert.match(formatPrice(1234.5, 'mad'), /MAD/); // code upper-cased
  assert.throws(() => formatPrice(-1), RangeError);
  assert.throws(() => formatPrice(NaN), TypeError);
  assert.throws(() => formatPrice(1, 'US'), RangeError);
  assert.throws(() => formatPrice(1, ''), TypeError);
});

test('formatCompact and formatPct', () => {
  assert.equal(formatCompact(1_230_000_000_000), '$1.23T');
  assert.match(formatCompact(456_700_000_000), /^\$456\.70?B$/); // ICU versions differ on trailing zero
  assert.equal(formatCompact(1_500_000, null), '1.5M');
  assert.equal(formatPct(2.5), '+2.50%');
  assert.equal(formatPct(-1), '-1.00%');
  assert.equal(formatPct(0), '0.00%');
  assert.equal(formatPct(12.345, 'en-US', 1), '+12.3%');
  assert.throws(() => formatCompact(-1), RangeError);
  assert.throws(() => formatPct(Infinity), TypeError);
});

// --- validateExportData ---
test('validateExportData accepts the legacy history-only array', () => {
  const out = validateExportData([
    { id: 7, kind: 'converter', createdAt: 1700000000000, summary: '1 BTC = 60000' },
    { kind: 'dca', createdAt: 1700000001000 },
  ]);
  assert.equal(out.version, 2);
  assert.equal(out.history.length, 2);
  assert.equal(out.history[0].id, 7);
  assert.deepEqual(out.holdings, []);
  assert.deepEqual(out.transactions, []);
  assert.deepEqual(out.watchlist, []);
  assert.deepEqual(out.alerts, []);
  assert.deepEqual(out.settings, {});
  assert.throws(() => validateExportData([{ createdAt: 1 }]), TypeError); // kind required
  assert.throws(() => validateExportData('nope'), TypeError);
  assert.throws(() => validateExportData(null), TypeError);
});

test('validateExportData normalises a full v2 envelope', () => {
  const out = validateExportData({
    version: 2,
    holdings: [{ id: 1, symbol: 'btc', quantity: 0.5, buyPrice: 60000, currentPrice: 70000 }],
    history: [{ kind: 'staking', createdAt: 1700000000000 }],
    watchlist: ['bitcoin', { id: 'ethereum', symbol: 'eth', name: 'Ethereum' }, 'bitcoin'],
    alerts: [
      { id: 'a1', coinId: 'bitcoin', symbol: 'btc', target: 70000, direction: 'above' },
      { coinId: 'ethereum', target: 3000, direction: 'below', active: false, triggeredAt: '2026-01-01T00:00:00.000Z' },
    ],
    transactions: [
      { id: 10, coinId: 'bitcoin', symbol: 'btc', type: 'buy', quantity: 1, priceUsd: 60000, datetime: 1700000000000 },
      { coinId: 'bitcoin', symbol: 'BTC', type: 'sell', quantity: 0.4, priceUsd: 70000, feeUsd: 5, datetime: '2026-02-01T00:00:00.000Z', note: 'partial' },
    ],
    settings: { lang: 'ar', currency: 'MAD' },
  });
  assert.equal(out.holdings[0].symbol, 'BTC');
  assert.deepEqual(out.watchlist, [
    { coinId: 'bitcoin', symbol: null, name: null, image: null },
    { coinId: 'ethereum', symbol: 'ETH', name: 'Ethereum', image: null },
  ]); // duplicate 'bitcoin' deduplicated
  assert.equal(out.alerts[0].active, true);        // default
  assert.equal(out.alerts[0].triggeredAt, null);   // default
  assert.equal(out.alerts[1].id, null);            // absent id -> null
  assert.equal(out.alerts[1].triggeredAt, Date.parse('2026-01-01T00:00:00.000Z'));
  assert.equal(out.transactions[0].feeUsd, 0);     // default
  assert.equal(out.transactions[0].note, '');       // default
  assert.equal(out.transactions[0].datetime, new Date(1700000000000).toISOString());
  assert.equal(out.transactions[1].id, null);
  assert.deepEqual(out.settings, { lang: 'ar', currency: 'MAD' });
});

test('validateExportData defaults missing collections and rejects bad data', () => {
  const minimal = validateExportData({ version: 2 });
  assert.deepEqual(minimal, {
    version: 2, holdings: [], history: [], watchlist: [],
    alerts: [], transactions: [], settings: {},
  });
  assert.throws(() => validateExportData({ version: 1 }), RangeError);
  assert.throws(() => validateExportData({}), RangeError); // no version
  assert.throws(() => validateExportData({ version: 2, holdings: {} }), TypeError);
  assert.throws(() => validateExportData({ version: 2, settings: [] }), TypeError);
  assert.throws(() => validateExportData({
    version: 2,
    holdings: [{ symbol: 'BTC', quantity: -1, buyPrice: 1 }],
  }), RangeError);
  assert.throws(() => validateExportData({
    version: 2,
    alerts: [{ coinId: 'bitcoin', target: 1, direction: 'sideways' }],
  }), RangeError);
  assert.throws(() => validateExportData({
    version: 2,
    transactions: [
      { id: 1, coinId: 'bitcoin', symbol: 'BTC', type: 'buy', quantity: 1, priceUsd: 1, datetime: '2026-01-01T00:00:00Z' },
      { id: 1, coinId: 'bitcoin', symbol: 'BTC', type: 'buy', quantity: 1, priceUsd: 1, datetime: '2026-01-02T00:00:00Z' },
    ],
  }), RangeError); // duplicate transaction id
});

test('validateExportData rejects an oversold transaction set', () => {
  assert.throws(() => validateExportData({
    version: 2,
    transactions: [
      { coinId: 'bitcoin', symbol: 'BTC', type: 'buy', quantity: 1, priceUsd: 100, datetime: '2026-01-01T00:00:00Z' },
      { coinId: 'bitcoin', symbol: 'BTC', type: 'sell', quantity: 2, priceUsd: 100, datetime: '2026-01-02T00:00:00Z' },
    ],
  }), (err) => err.code === 'OVERSELL');
});

// --- cacheFresh / backoffDelayMs ---
test('cacheFresh honours TTL boundary and clock skew', () => {
  const now = 1_700_000_000_000;
  assert.equal(cacheFresh(now - 1000, 60_000, now), true);
  assert.equal(cacheFresh(now - 60_000, 60_000, now), false); // age == ttl: stale
  assert.equal(cacheFresh(now - 60_001, 60_000, now), false);
  assert.equal(cacheFresh(now + 1000, 60_000, now), false);   // future: not fresh
  assert.equal(cacheFresh(now, 0, now), false);
  assert.equal(cacheFresh(new Date(now - 500), 1000, new Date(now)), true);
  assert.throws(() => cacheFresh('bad', 1000, now), TypeError);
  assert.throws(() => cacheFresh(now, -1, now), RangeError);
});

test('backoffDelayMs doubles and caps', () => {
  assert.equal(backoffDelayMs(0), 1000);
  assert.equal(backoffDelayMs(1), 2000);
  assert.equal(backoffDelayMs(2), 4000);
  assert.equal(backoffDelayMs(4), 16000);
  assert.equal(backoffDelayMs(5), 30000); // capped
  assert.equal(backoffDelayMs(100), 30000);
  assert.equal(backoffDelayMs(3, { baseMs: 500, maxMs: 10000 }), 4000);
  assert.throws(() => backoffDelayMs(-1), RangeError);
  assert.throws(() => backoffDelayMs(1.5), RangeError);
  assert.throws(() => backoffDelayMs(0, { baseMs: 5000, maxMs: 1000 }), RangeError);
});

// --- no NaN/Infinity escapes ---
test('results are always finite for extreme-but-valid inputs', () => {
  const summary = summarizeTransactions([
    tx({ id: 1, quantity: 1e9, priceUsd: 1e-8 }),
    tx({ id: 2, coinId: 'tiny', symbol: 'TNY', quantity: 1e12, priceUsd: 1e-12, datetime: '2026-01-02T00:00:00Z' }),
  ], { bitcoin: { price: 1e6, change24h: 999 }, tiny: 1e-9 });
  const check = (v) => {
    if (typeof v === 'number') assert.ok(Number.isFinite(v));
    else if (v && typeof v === 'object') Object.values(v).forEach(check);
  };
  check(summary);
  check(dcaBuys([{ price: 1e-8, quantity: 1e9, fee: 1e6 }], 1e6));
  check(legacyHoldingsSummary(
    [{ id: 1, symbol: 'BTC', quantity: 1e-9, buyPrice: 1e9, currentPrice: 1e9 }], {}));
  // Overflow is an error, never Infinity.
  assert.throws(() => convertViaUsd(1e308, 1e308, 1), RangeError);
});
