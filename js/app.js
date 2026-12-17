// Calcul-crypto — UI logic. Every control on the page is wired here.
import {
  cryptoToFiat, fiatToCrypto, profitLoss, averageBuy, dcaPlan, staking,
  percentChange, priceForPercent, positionSize, portfolioTotals,
} from './calc.js';
import * as db from './db.js';
import { t } from './i18n.js';
import * as api from './api.js';
import {
  dcaBuys, summarizeTransactions, legacyHoldingsSummary, allocation,
  checkAlerts, chartStats, formatPrice, formatCompact, fearGreedLabelKey,
  validateExportData, convertViaUsd, fiatUnitUsdValue,
} from './platform.js';

const $ = (id) => document.getElementById(id);
const state = {
  lang: 'ar', theme: 'dark', currency: 'MAD',
  convDirection: 'cryptoToFiat', // or 'fiatToCrypto'
  last: {}, // last result per calculator, for "save to history"
  editingHoldingId: null,
};
const FX_DEFAULTS = { MAD: 10, USD: 1, EUR: 0.92 };
const L = (key) => t(state.lang, key);

function num(id) {
  const v = $(id).value.trim();
  return v === '' ? null : Number(v);
}
function fmt(value, { currency = false, maxFrac = 8 } = {}) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const locale = state.lang === 'ar' ? 'ar-MA' : 'fr-FR';
  if (currency) {
    return new Intl.NumberFormat(locale, {
      style: 'currency', currency: state.currency,
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    }).format(value);
  }
  return new Intl.NumberFormat(locale, { maximumFractionDigits: maxFrac }).format(value);
}
const fmtPct = (v) => `${fmt(v, { maxFrac: 4 })}%`;
function rowsHtml(rows) {
  const body = rows.map(([label, value, cls = '']) =>
    `<tr><th>${label}</th><td class="${cls}">${value}</td></tr>`).join('');
  return `<table>${body}</table>`;
}
function showMsg(id, text, ok = false) {
  const el = $(id);
  el.textContent = text;
  el.classList.toggle('ok', ok);
}
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- i18n / theme / currency ----------
function applyLanguage() {
  document.documentElement.lang = state.lang;
  document.documentElement.dir = state.lang === 'ar' ? 'rtl' : 'ltr';
  document.title = L('appTitle');
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = L(el.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-ph]').forEach((el) => {
    el.placeholder = L(el.dataset.i18nPh);
  });
  if (typeof renderPlatform === 'function') renderPlatform();
  $('langSelect').value = state.lang;
  updateConvDirectionLabel();
  renderAvgRowLabels();
  refreshPortfolio();
  refreshHistory();
}
function applyTheme() {
  document.documentElement.dataset.theme = state.theme;
}
async function persistSettings() {
  await db.setSetting('lang', state.lang);
  await db.setSetting('theme', state.theme);
  await db.setSetting('currency', state.currency);
}

// ---------- tabs ----------
document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === tab));
    document.querySelectorAll('.panel').forEach((p) =>
      p.classList.toggle('active', p.id === `panel-${tab.dataset.tab}`));
  });
});

// ---------- save to history helper ----------
async function saveLast(kind, msgId) {
  const entry = state.last[kind];
  if (!entry) { showMsg(msgId, L('errNeedCalc')); return; }
  await db.addHistory({ kind, createdAt: Date.now(), currency: state.currency, ...entry });
  showMsg(msgId, L('saved'), true);
  refreshHistory();
}
function wireSave(btnId, kind, msgId) {
  $(btnId).addEventListener('click', () => saveLast(kind, msgId));
}

// ---------- 1. Converter ----------
function updateConvDirectionLabel() {
  $('convDirection').textContent = state.convDirection === 'cryptoToFiat'
    ? L('directionCryptoToFiat') : L('directionFiatToCrypto');
}
function calcConverter() {
  try {
    const amount = num('convAmount');
    const price = num('convPrice');
    const coin = $('convCoin').value;
    if (amount === null || price === null) throw new RangeError('missing');
    const result = state.convDirection === 'cryptoToFiat'
      ? cryptoToFiat(amount, price) : fiatToCrypto(amount, price);
    const resultText = state.convDirection === 'cryptoToFiat'
      ? fmt(result, { currency: true }) : `${fmt(result)} ${coin}`;
    const inputText = state.convDirection === 'cryptoToFiat'
      ? `${fmt(amount)} ${coin}` : fmt(amount, { currency: true });
    $('convResult').innerHTML = rowsHtml([
      [L('amount'), inputText],
      [L('pricePerCoin'), fmt(price, { currency: true })],
      [L('youGet'), resultText],
    ]);
    state.last.converter = {
      inputs: { coin, amount, price, direction: state.convDirection },
      summary: `${inputText} = ${resultText}`,
      result,
    };
    showMsg('convMsg', '', true);
  } catch { showMsg('convMsg', L('errInvalid')); }
}
$('convCalc').addEventListener('click', calcConverter);
$('convSwap').addEventListener('click', () => {
  state.convDirection = state.convDirection === 'cryptoToFiat' ? 'fiatToCrypto' : 'cryptoToFiat';
  updateConvDirectionLabel();
  if (num('convPrice') !== null && num('convAmount') !== null) calcConverter();
});
$('convCopy').addEventListener('click', async () => {
  const text = state.last.converter?.summary;
  if (!text) { showMsg('convMsg', L('errNeedCalc')); return; }
  try {
    // Inside the Android app, copy through the native bridge (clipboard API
    // is not guaranteed in a WebView); on the web use navigator.clipboard.
    if (window.AndroidBridge?.copyText) {
      if (!window.AndroidBridge.copyText(text)) throw new Error('copy failed');
    } else {
      await navigator.clipboard.writeText(text);
    }
    showMsg('convMsg', L('copied'), true);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); ta.remove();
    showMsg('convMsg', L('copied'), true);
  }
});
$('convLive').addEventListener('click', async () => {
  const coin = $('convCoin').value;
  const fx = num('convFx');
  showMsg('convMsg', L('fetching'), true);
  try {
    if (fx === null || !(fx > 0)) throw new RangeError('fx');
    const ids = { BTC: 'bitcoin', ETH: 'ethereum', BNB: 'binancecoin', SOL: 'solana',
      XRP: 'ripple', DOGE: 'dogecoin', ADA: 'cardano' };
    const res = await fetch(
      `https://api.coingecko.com/api/v3/simple/price?ids=${ids[coin]}&vs_currencies=usd`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const usdPrice = Number(data[ids[coin]]?.usd);
    if (!Number.isFinite(usdPrice) || usdPrice <= 0) throw new Error('bad price');
    $('convPrice').value = String(usdPrice * fx);
    showMsg('convMsg', L('liveOk'), true);
    if (num('convAmount') !== null) calcConverter();
  } catch { showMsg('convMsg', L('liveFail')); }
});
wireSave('convSave', 'converter', 'convMsg');

// ---------- 2. Profit / loss ----------
function calcProfit() {
  try {
    const qty = num('plQty');
    const invested = num('plInvested');
    const r = profitLoss({
      buyPrice: num('plBuy'), sellPrice: num('plSell'),
      quantity: qty, invested: qty === null ? invested : null,
      buyFeePct: num('plBuyFee') ?? 0, sellFeePct: num('plSellFee') ?? 0,
    });
    const cls = r.netProfit >= 0 ? 'pos' : 'neg';
    $('plResult').innerHTML = rowsHtml([
      [L('quantity'), fmt(r.quantity)],
      [L('totalCost'), fmt(r.totalCost, { currency: true })],
      [L('grossProfit'), fmt(r.grossProfit, { currency: true }), r.grossProfit >= 0 ? 'pos' : 'neg'],
      [L('totalFees'), fmt(r.totalFees, { currency: true })],
      [L('netProceeds'), fmt(r.netProceeds, { currency: true })],
      [L('netProfit'), fmt(r.netProfit, { currency: true }), cls],
      [L('roi'), fmtPct(r.roiPct), cls],
      [L('breakEven'), fmt(r.breakEvenPrice, { currency: true })],
    ]);
    state.last.profit = {
      inputs: { buyPrice: num('plBuy'), sellPrice: num('plSell'), quantity: qty, invested },
      summary: `${L('netProfit')}: ${fmt(r.netProfit, { currency: true })} (${fmtPct(r.roiPct)})`,
      result: r,
    };
    showMsg('plMsg', '', true);
  } catch { showMsg('plMsg', L('errInvalid')); }
}
$('plCalc').addEventListener('click', calcProfit);
wireSave('plSave', 'profit', 'plMsg');

// ---------- 3. Average buy ----------
function addAvgRow(price = '', invested = '') {
  const row = document.createElement('div');
  row.className = 'avgRow';
  row.innerHTML = `
    <label><span data-avg-label="buyPrice"></span>
      <input type="number" min="0" step="any" class="avgPrice" value="${esc(price)}"></label>
    <label><span data-avg-label="invested"></span>
      <input type="number" min="0" step="any" class="avgInvested" value="${esc(invested)}"></label>
    <button type="button" class="avgRemove"></button>`;
  row.querySelector('.avgRemove').addEventListener('click', () => {
    if (document.querySelectorAll('.avgRow').length > 1) row.remove();
  });
  $('avgRows').appendChild(row);
  renderAvgRowLabels();
}
function renderAvgRowLabels() {
  document.querySelectorAll('[data-avg-label]').forEach((el) => {
    el.textContent = L(el.dataset.avgLabel);
  });
  document.querySelectorAll('.avgRemove').forEach((el) => { el.textContent = L('removeRow'); });
}
function calcAverage() {
  try {
    const entries = [...document.querySelectorAll('.avgRow')].map((row) => ({
      price: Number(row.querySelector('.avgPrice').value),
      invested: Number(row.querySelector('.avgInvested').value),
    }));
    const current = num('avgCurrent');
    const r = averageBuy(entries, current);
    const rows = [
      [L('totalInvested'), fmt(r.totalInvested, { currency: true })],
      [L('totalCoins'), fmt(r.totalCoins)],
      [L('averagePrice'), fmt(r.averagePrice, { currency: true })],
    ];
    if (r.currentValue !== null) {
      rows.push([L('currentValue'), fmt(r.currentValue, { currency: true })]);
      rows.push([L('profitLoss'),
        `${fmt(r.profitLoss, { currency: true })} (${fmtPct(r.profitLossPct)})`,
        r.profitLoss >= 0 ? 'pos' : 'neg']);
    }
    $('avgResult').innerHTML = rowsHtml(rows);
    state.last.average = {
      inputs: { entries, currentPrice: current },
      summary: `${L('averagePrice')}: ${fmt(r.averagePrice, { currency: true })}`,
      result: r,
    };
    showMsg('avgMsg', '', true);
  } catch { showMsg('avgMsg', L('errInvalid')); }
}
$('avgAdd').addEventListener('click', () => addAvgRow());
$('avgCalc').addEventListener('click', calcAverage);
wireSave('avgSave', 'average', 'avgMsg');

// ---------- 4. DCA plan ----------
function calcDca() {
  try {
    const r = dcaPlan({
      periodicAmount: num('dcaAmount'),
      periods: num('dcaPeriods'),
      annualGrowthPct: num('dcaGrowth') ?? 0,
      periodsPerYear: Number($('dcaFreq').value),
    });
    $('dcaResult').innerHTML = rowsHtml([
      [L('totalInvested'), fmt(r.totalInvested, { currency: true })],
      [L('projectedValue'), fmt(r.projectedValue, { currency: true })],
      [L('gain'), `${fmt(r.gain, { currency: true })} (${fmtPct(r.gainPct)})`,
        r.gain >= 0 ? 'pos' : 'neg'],
    ]);
    state.last.dca = {
      inputs: { amount: num('dcaAmount'), periods: num('dcaPeriods'), growth: num('dcaGrowth') },
      summary: `${L('projectedValue')}: ${fmt(r.projectedValue, { currency: true })}`,
      result: r,
    };
    showMsg('dcaMsg', '', true);
  } catch { showMsg('dcaMsg', L('errInvalid')); }
}
$('dcaCalc').addEventListener('click', calcDca);
wireSave('dcaSave', 'dca', 'dcaMsg');

// ---------- 5. Staking ----------
function calcStaking() {
  try {
    const r = staking({
      principal: num('stPrincipal'), apyPct: num('stApy'),
      durationMonths: num('stMonths'),
      compoundsPerYear: Number($('stCompounds').value),
    });
    $('stResult').innerHTML = rowsHtml([
      [L('finalAmount'), fmt(r.finalAmount, { currency: true })],
      [L('rewards'), fmt(r.rewards, { currency: true }), 'pos'],
      [L('effectiveRate'), fmtPct(r.effectiveAnnualRatePct)],
    ]);
    state.last.staking = {
      inputs: { principal: num('stPrincipal'), apy: num('stApy'), months: num('stMonths') },
      summary: `${L('finalAmount')}: ${fmt(r.finalAmount, { currency: true })}`,
      result: r,
    };
    showMsg('stMsg', '', true);
  } catch { showMsg('stMsg', L('errInvalid')); }
}
$('stCalc').addEventListener('click', calcStaking);
wireSave('stSave', 'staking', 'stMsg');

// ---------- 6. Percentage ----------
function calcPercent() {
  try {
    const start = num('pcStart');
    const end = num('pcEnd');
    const target = num('pcTarget');
    const rows = [];
    const result = {};
    if (end !== null) {
      const r = percentChange(start, end);
      result.change = r;
      rows.push([L('changePct'), fmtPct(r.changePct), r.changePct >= 0 ? 'pos' : 'neg']);
      rows.push([L('multiplier'), `×${fmt(r.multiplier, { maxFrac: 6 })}`]);
    }
    if (target !== null) {
      const r = priceForPercent(start, target);
      result.target = r;
      rows.push([`${L('priceNeeded')} (${fmtPct(target)})`, fmt(r.targetPrice, { currency: true })]);
    }
    if (rows.length === 0) throw new RangeError('missing');
    $('pcResult').innerHTML = rowsHtml(rows);
    state.last.percent = {
      inputs: { start, end, target },
      summary: rows.map(([a, b]) => `${a}: ${b}`).join(' · '),
      result,
    };
    showMsg('pcMsg', '', true);
  } catch { showMsg('pcMsg', L('errInvalid')); }
}
$('pcCalc').addEventListener('click', calcPercent);
wireSave('pcSave', 'percent', 'pcMsg');

// ---------- 7. Position size ----------
function calcPosition() {
  try {
    const r = positionSize({
      capital: num('psCapital'), riskPct: num('psRisk'),
      entry: num('psEntry'), stopLoss: num('psStop'),
      leverage: num('psLeverage') ?? 1, rMultiple: num('psR') ?? 2,
    });
    const rows = [
      [L('direction'), r.direction === 'long' ? L('long') : L('short')],
      [L('positionSize'), fmt(r.positionFiat, { currency: true })],
      [L('quantity'), fmt(r.quantity)],
      [L('maxLoss'), fmt(r.maxLoss, { currency: true }), 'neg'],
      [L('marginRequired'), fmt(r.marginRequired, { currency: true })],
      [L('takeProfit'), fmt(r.takeProfitPrice, { currency: true })],
      [L('potentialProfit'), fmt(r.potentialProfit, { currency: true }), 'pos'],
    ];
    if (r.liquidationPrice !== null) {
      rows.push([L('liquidation'), fmt(r.liquidationPrice, { currency: true })]);
    }
    $('psResult').innerHTML = rowsHtml(rows)
      + (r.liquidationPrice !== null ? `<p class="hint">${esc(L('liquidationNote'))}</p>` : '');
    state.last.position = {
      inputs: { capital: num('psCapital'), riskPct: num('psRisk'), entry: num('psEntry'), stopLoss: num('psStop') },
      summary: `${L('positionSize')}: ${fmt(r.positionFiat, { currency: true })}`,
      result: r,
    };
    showMsg('psMsg', '', true);
  } catch { showMsg('psMsg', L('errInvalid')); }
}
$('psCalc').addEventListener('click', calcPosition);
wireSave('psSave', 'position', 'psMsg');

// ---------- 8. Portfolio ----------
async function refreshPortfolio() {
  const holdings = await db.getHoldings();
  const query = $('pfSearch').value.trim().toUpperCase();
  const totals = portfolioTotals(holdings);
  let rows = totals.rows.filter((r) => !query || r.symbol.toUpperCase().includes(query));
  const sort = $('pfSort').value;
  rows = [...rows].sort((a, b) => sort === 'name'
    ? a.symbol.localeCompare(b.symbol)
    : sort === 'pl' ? b.profitLoss - a.profitLoss : b.value - a.value);
  $('pfTotals').innerHTML = holdings.length === 0 ? '' : rowsHtml([
    [L('totalCost'), fmt(totals.totalCost, { currency: true })],
    [L('currentValue'), fmt(totals.totalValue, { currency: true })],
    [L('profitLoss'),
      `${fmt(totals.totalProfitLoss, { currency: true })} (${fmtPct(totals.totalProfitLossPct)})`,
      totals.totalProfitLoss >= 0 ? 'pos' : 'neg'],
  ]);
  $('pfList').innerHTML = rows.length === 0
    ? `<p class="hint">${esc(L('emptyPortfolio'))}</p>`
    : rows.map((r) => `
      <article class="card">
        <h3>${esc(r.symbol)} — ${fmt(r.quantity)}</h3>
        ${rowsHtml([
          [L('buyPrice'), fmt(r.buyPrice, { currency: true })],
          [L('currentPrice'), fmt(r.currentPrice, { currency: true })],
          [L('cost'), fmt(r.cost, { currency: true })],
          [L('value'), fmt(r.value, { currency: true })],
          [L('profitLoss'), `${fmt(r.profitLoss, { currency: true })} (${fmtPct(r.profitLossPct)})`,
            r.profitLoss >= 0 ? 'pos' : 'neg'],
          [L('allocation'), fmtPct(r.allocationPct)],
        ])}
        <div class="actions">
          <button type="button" data-edit="${r.id}">${esc(L('edit'))}</button>
          <button type="button" class="danger" data-delete="${r.id}">${esc(L('delete'))}</button>
        </div>
      </article>`).join('');
  $('pfList').querySelectorAll('[data-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const h = holdings.find((x) => x.id === Number(btn.dataset.edit));
      if (!h) return;
      state.editingHoldingId = h.id;
      $('pfSymbol').value = h.symbol;
      $('pfQty').value = h.quantity;
      $('pfBuy').value = h.buyPrice;
      $('pfCurrent').value = h.currentPrice;
      $('pfAdd').textContent = L('updateHolding');
      $('pfCancel').hidden = false;
    });
  });
  $('pfList').querySelectorAll('[data-delete]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm(L('confirmDelete'))) return;
      await db.deleteHolding(Number(btn.dataset.delete));
      refreshPortfolio();
    });
  });
}
function resetHoldingForm() {
  state.editingHoldingId = null;
  $('pfSymbol').value = ''; $('pfQty').value = '';
  $('pfBuy').value = ''; $('pfCurrent').value = '';
  $('pfAdd').textContent = L('addHolding');
  $('pfCancel').hidden = true;
}
$('pfAdd').addEventListener('click', async () => {
  const holding = {
    symbol: $('pfSymbol').value.trim().toUpperCase(),
    quantity: num('pfQty'), buyPrice: num('pfBuy'), currentPrice: num('pfCurrent'),
  };
  try {
    if (!holding.symbol) throw new RangeError('symbol');
    portfolioTotals([holding]); // validates numeric fields
    if (state.editingHoldingId !== null) {
      await db.updateHolding({ ...holding, id: state.editingHoldingId });
    } else {
      await db.addHolding(holding);
    }
    resetHoldingForm();
    showMsg('pfMsg', L('saved'), true);
    refreshPortfolio();
  } catch { showMsg('pfMsg', L('errInvalid')); }
});
$('pfCancel').addEventListener('click', resetHoldingForm);
$('pfSearch').addEventListener('input', refreshPortfolio);
$('pfSort').addEventListener('change', refreshPortfolio);

// ---------- 9. History ----------
async function refreshHistory() {
  const items = await db.getHistory();
  $('histList').innerHTML = items.length === 0
    ? `<p class="hint">${esc(L('emptyHistory'))}</p>`
    : items.map((item) => `
      <article class="card">
        <h3>${esc(item.kind || '')} — ${esc(item.summary || '')}</h3>
        <p class="hint">${esc(new Date(item.createdAt || Date.now()).toLocaleString())}</p>
        <details><summary>${esc(L('details'))}</summary>
          <pre>${esc(JSON.stringify(item, null, 2))}</pre></details>
        <div class="actions">
          <button type="button" class="danger" data-hist-delete="${item.id}">${esc(L('delete'))}</button>
        </div>
      </article>`).join('');
  $('histList').querySelectorAll('[data-hist-delete]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm(L('confirmDelete'))) return;
      await db.deleteHistory(Number(btn.dataset.histDelete));
      refreshHistory();
    });
  });
}
$('histExport').addEventListener('click', async () => {
  const items = await db.getHistory();
  const json = JSON.stringify(items, null, 2);
  // Inside the Android app, blob downloads do not work in a WebView, so
  // save through the native bridge (writes to the Downloads folder).
  if (window.AndroidBridge?.saveTextFile) {
    const ok = window.AndroidBridge.saveTextFile(
      'calcul-crypto-history.json', 'application/json', json);
    showMsg('histMsg', L(ok ? 'exportOk' : 'importFail'), ok);
    return;
  }
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'calcul-crypto-history.json'; a.click();
  URL.revokeObjectURL(url);
});
$('histImport').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (!Array.isArray(parsed)) throw new Error('not array');
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || typeof item.kind !== 'string') {
        throw new Error('bad item');
      }
    }
    for (const item of parsed) {
      const { id, ...rest } = item;
      await db.addHistory({ createdAt: Date.now(), ...rest });
    }
    showMsg('histMsg', L('importOk'), true);
    refreshHistory();
  } catch { showMsg('histMsg', L('importFail')); }
});
$('histClear').addEventListener('click', async () => {
  if (!confirm(L('confirmClear'))) return;
  await db.clearHistory();
  refreshHistory();
});

// ---------- header controls ----------
$('langSelect').addEventListener('change', async () => {
  state.lang = $('langSelect').value;
  applyLanguage();
  await persistSettings();
});
$('currencySelect').addEventListener('change', async () => {
  state.currency = $('currencySelect').value;
  $('convFx').value = String(FX_DEFAULTS[state.currency]);
  await persistSettings();
});
$('themeBtn').addEventListener('click', async () => {
  state.theme = state.theme === 'dark' ? 'light' : 'dark';
  applyTheme();
  await persistSettings();
});

// ---------- init ----------
(async function init() {
  state.lang = await db.getSetting('lang', 'ar');
  state.theme = await db.getSetting('theme', 'dark');
  state.currency = await db.getSetting('currency', 'MAD');
  $('currencySelect').value = state.currency;
  $('convFx').value = String(FX_DEFAULTS[state.currency] ?? 1);
  applyTheme();
  addAvgRow(); addAvgRow();
  applyLanguage();
  if (await db.isUsingFallback()) {
    const banner = $('dbBanner');
    banner.textContent = L('dbFallback');
    banner.hidden = false;
  }
  // Service worker only on the real web: inside the Android app the assets
  // are already bundled offline, and a SW cache could serve stale files
  // after an app update.
  if ('serviceWorker' in navigator && !window.AndroidBridge
      && location.hostname !== 'appassets.androidplatform.net') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  initPlatform();
})();

// ================= v2.0.0 platform =================
const P = {
  markets: [], marketsAt: 0, marketsStale: false, marketsError: null,
  fx: null, fxAt: 0, fng: [], fngAt: 0,
  watchlist: [], alerts: [], transactions: [],
  detailCoin: null, detailDays: '7', chartPoints: [],
  editingAlertId: null, editingTxId: null, autoTimer: null, searchTimer: null,
  searchResults: null,
};
const locale = () => (state.lang === 'ar' ? 'ar-MA' : 'fr-FR');
const fxRate = (cur) => (cur === 'USD' ? 1 : (P.fx?.rates?.[cur] ?? null));
/** USD amount -> display currency using live FX (null if FX unknown). */
function disp(usd) {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return '—';
  const r = fxRate(state.currency);
  if (r === null) return formatPrice(usd, 'USD', locale());
  return formatPrice(usd * r, state.currency, locale());
}
const pctHtml = (v) => (v === null || v === undefined || !Number.isFinite(v)
  ? '—' : `<span class="${v >= 0 ? 'pos' : 'neg'}">${v >= 0 ? '+' : ''}${fmt(v, { maxFrac: 2 })}%</span>`);
const coinById = (id) => P.markets.find((c) => c.id === id) || null;
function priceMap() {
  const m = {};
  for (const c of P.markets) m[c.id] = { price: c.priceUsd, change24h: c.change24h };
  return m;
}
function coinLogo(c, size = 36) {
  if (c.image) {
    return `<img src="${esc(c.image)}" alt="" width="${size}" height="${size}" loading="lazy"
      onerror="this.outerHTML='<span class=coinAvatar>${esc((c.symbol || '?')[0])}</span>'">`;
  }
  return `<span class="coinAvatar">${esc((c.symbol || '?')[0])}</span>`;
}
function switchTab(name) {
  document.querySelectorAll('.tab').forEach((x) =>
    x.classList.toggle('active', x.dataset.tab === name));
  document.querySelectorAll('.panel').forEach((p) =>
    p.classList.toggle('active', p.id === `panel-${name}`));
  window.scrollTo({ top: 0 });
}

// ---------- data loading ----------
async function loadPlatformData({ force = false } = {}) {
  const jobs = [
    api.getMarkets({ force }).then((r) => {
      P.markets = r.data; P.marketsAt = r.at; P.marketsStale = r.stale;
      P.marketsError = r.error || null;
    }).catch((e) => { P.marketsError = e; }),
    api.getFx({ force }).then((r) => { P.fx = r.data; P.fxAt = r.at; }).catch(() => {}),
    api.getFearGreed({ force }).then((r) => { P.fng = r.data; P.fngAt = r.at; }).catch(() => {}),
  ];
  await Promise.all(jobs);
  await reloadLocal();
  renderPlatform();
  await runAlertCheck();
}
async function reloadLocal() {
  [P.watchlist, P.alerts, P.transactions] = await Promise.all([
    db.getWatchlist(), db.getAlerts(), db.getTransactions(),
  ]);
}
function renderPlatform() {
  renderMarket(); renderWatchlist(); renderAlerts(); renderTransactions();
  renderPortfolioV2(); renderInsights(); fillCoinSelects(); renderConverter2(false);
}
function setupAutoRefresh() {
  clearInterval(P.autoTimer);
  const mins = Number($('mktAuto').value);
  if (mins > 0) {
    P.autoTimer = setInterval(() => loadPlatformData({ force: true }), mins * 60 * 1000);
  }
}

// ---------- market ----------
function marketStatusText() {
  if (!P.markets.length) return L('noDataYet');
  const when = new Date(P.marketsAt).toLocaleTimeString(locale());
  let s = `${L('lastUpdate')}: ${when} · ${L('source')}: CoinGecko`;
  if (P.marketsError?.code === 'rateLimit') s += ` · ${L('rateLimit')}`;
  else if (P.marketsStale) s += ` · ${L('offlineData')}`;
  return s;
}
function coinRowHtml(c) {
  return `<button type="button" class="coinRow" data-coin="${esc(c.id)}">
    ${coinLogo(c)}
    <span class="coinMain"><b>${esc(c.name)} (${esc(c.symbol)})</b>
      <span>#${c.rank ?? '—'} · ${L('marketCap')} ${formatCompact(c.marketCap, 'USD', locale())}</span></span>
    <span class="coinNums"><b>${disp(c.priceUsd)}</b><span>${pctHtml(c.change24h)}</span></span>
  </button>`;
}
function renderMarket() {
  $('mktStatus').textContent = marketStatusText();
  const q = $('mktSearch').value.trim().toLowerCase();
  let list = P.markets;
  if (q) {
    list = P.markets.filter((c) =>
      c.name.toLowerCase().includes(q) || c.symbol.toLowerCase().includes(q));
    if (P.searchResults) {
      const known = new Set(list.map((c) => c.id));
      const extra = P.searchResults.filter((c) => !known.has(c.id))
        .map((c) => ({ ...c, priceUsd: null, change24h: null, marketCap: null }));
      list = [...list, ...extra];
    }
  }
  $('mktList').innerHTML = list.length
    ? list.map(coinRowHtml).join('')
    : `<p class="hint">${esc(L('noDataYet'))}</p>`;
  $('mktList').querySelectorAll('[data-coin]').forEach((el) =>
    el.addEventListener('click', () => openCoinDetail(el.dataset.coin)));
}
$('mktRefresh').addEventListener('click', () => loadPlatformData({ force: true }));
$('mktAuto').addEventListener('change', async () => {
  setupAutoRefresh();
  await db.setSetting('autoRefreshMin', Number($('mktAuto').value));
});
$('mktSearch').addEventListener('input', () => {
  renderMarket();
  clearTimeout(P.searchTimer);
  const q = $('mktSearch').value.trim();
  if (q.length < 2) { P.searchResults = null; return; }
  P.searchTimer = setTimeout(async () => {
    try {
      const r = await api.getSearch(q);
      P.searchResults = r.data;
      renderMarket();
    } catch { /* local filter results remain */ }
  }, 600);
});

// ---------- coin detail + chart ----------
async function openCoinDetail(id) {
  const known = coinById(id);
  P.detailCoin = known || { id, symbol: id.toUpperCase(), name: id, image: null };
  switchTab('market');
  $('coinDetail').hidden = false;
  $('mktList').hidden = true;
  renderCoinHead();
  await loadChart();
}
function renderCoinHead() {
  const c = P.detailCoin;
  const watched = P.watchlist.some((w) => w.coinId === c.id);
  $('coinHead').innerHTML = `<div class="coinRow">${coinLogo(c, 48)}
    <span class="coinMain"><b>${esc(c.name)} (${esc(c.symbol)})</b>
    <span>#${c.rank ?? '—'}</span></span>
    <span class="coinNums"><b>${disp(c.priceUsd)}</b><span>${pctHtml(c.change24h)}</span></span></div>`;
  $('coinWatch').textContent = watched ? L('removeFromWatchlist') : L('addToWatchlist');
  $('coinStats').innerHTML = rowsHtml([
    [L('price'), disp(c.priceUsd)],
    [L('change24h'), pctHtml(c.change24h)],
    [L('marketCap'), c.marketCap ? formatCompact(c.marketCap, 'USD', locale()) : '—'],
    [L('volume24h'), c.volume24h ? formatCompact(c.volume24h, 'USD', locale()) : '—'],
    [L('rank'), c.rank ?? '—'],
  ]);
}
async function loadChart() {
  $('chartReadout').textContent = L('chartLoading');
  document.querySelectorAll('#coinRanges button').forEach((b) =>
    b.classList.toggle('primary', b.dataset.days === String(P.detailDays)));
  try {
    const r = await api.getChart(P.detailCoin.id, P.detailDays);
    P.chartPoints = r.data;
    drawChart();
    const s = chartStats(P.chartPoints);
    $('coinStats').innerHTML += rowsHtml([
      [L('periodChange'), pctHtml(s.changePct)],
      [L('periodHigh'), disp(s.high)],
      [L('periodLow'), disp(s.low)],
    ]);
    $('chartReadout').textContent = r.stale ? L('staleData') : '';
  } catch {
    P.chartPoints = [];
    drawChart();
    $('chartReadout').textContent = L('chartFail');
  }
}
function drawChart(hoverIdx = -1) {
  const canvas = $('coinChart');
  const ctx = canvas.getContext('2d');
  const W = canvas.width; const H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const pts = P.chartPoints;
  if (!pts || pts.length < 2) return;
  const prices = pts.map((p) => p.price);
  const min = Math.min(...prices); const max = Math.max(...prices);
  const pad = (max - min) * 0.08 || max * 0.01 || 1;
  const x = (i) => (i / (pts.length - 1)) * (W - 20) + 10;
  const y = (v) => H - 16 - ((v - (min - pad)) / ((max + pad) - (min - pad))) * (H - 32);
  const up = prices[prices.length - 1] >= prices[0];
  ctx.strokeStyle = up ? '#17a673' : '#e05252';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  pts.forEach((p, i) => (i === 0 ? ctx.moveTo(x(i), y(p.price)) : ctx.lineTo(x(i), y(p.price))));
  ctx.stroke();
  ctx.lineTo(x(pts.length - 1), H - 8); ctx.lineTo(x(0), H - 8); ctx.closePath();
  ctx.fillStyle = up ? 'rgba(23,166,115,.15)' : 'rgba(224,82,82,.15)';
  ctx.fill();
  if (hoverIdx >= 0 && pts[hoverIdx]) {
    ctx.strokeStyle = '#c9a227'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(x(hoverIdx), 8); ctx.lineTo(x(hoverIdx), H - 8); ctx.stroke();
    ctx.fillStyle = '#c9a227';
    ctx.beginPath(); ctx.arc(x(hoverIdx), y(pts[hoverIdx].price), 5, 0, Math.PI * 2); ctx.fill();
  }
}
function chartHover(event) {
  const pts = P.chartPoints;
  if (!pts || pts.length < 2) return;
  const rect = $('coinChart').getBoundingClientRect();
  const clientX = event.touches ? event.touches[0].clientX : event.clientX;
  const ratio = (clientX - rect.left) / rect.width;
  const idx = Math.max(0, Math.min(pts.length - 1, Math.round(ratio * (pts.length - 1))));
  drawChart(idx);
  const p = pts[idx];
  $('chartReadout').textContent =
    `${new Date(p.t).toLocaleString(locale())} · ${disp(p.price)}`;
}
$('coinChart').addEventListener('mousemove', chartHover);
$('coinChart').addEventListener('touchmove', chartHover, { passive: true });
$('coinBack').addEventListener('click', () => {
  $('coinDetail').hidden = true;
  $('mktList').hidden = false;
});
document.querySelectorAll('#coinRanges button').forEach((b) =>
  b.addEventListener('click', () => { P.detailDays = b.dataset.days; loadChart(); }));
$('coinWatch').addEventListener('click', async () => {
  const c = P.detailCoin;
  const existing = P.watchlist.find((w) => w.coinId === c.id);
  if (existing) await db.deleteWatch(existing.id);
  else await db.addWatch({ coinId: c.id, symbol: c.symbol, name: c.name, image: c.image || null, addedAt: Date.now() });
  await reloadLocal(); renderWatchlist(); renderCoinHead();
});
$('coinAlert').addEventListener('click', () => {
  switchTab('alerts');
  fillCoinSelects();
  $('alCoin').value = P.detailCoin.id;
  if (P.detailCoin.priceUsd) $('alTarget').value = String(P.detailCoin.priceUsd);
});
$('coinAddPf').addEventListener('click', () => {
  switchTab('portfolio');
  fillCoinSelects();
  $('qaCoin').value = P.detailCoin.id;
  if (P.detailCoin.priceUsd) $('qaPrice').value = String(P.detailCoin.priceUsd);
});

// ---------- coin selects ----------
function fillCoinSelects() {
  const opts = P.markets.map((c) =>
    `<option value="${esc(c.id)}">${esc(c.symbol)} — ${esc(c.name)}</option>`).join('');
  for (const id of ['alCoin', 'txCoin', 'qaCoin', 'dcabCoin']) {
    const el = $(id);
    if (!el) continue;
    const prev = el.value;
    el.innerHTML = opts;
    if (prev && coinById(prev)) el.value = prev;
  }
  // Converter units: fiat + top coins
  const units = ['USD', 'EUR', 'MAD'].map((f) => `<option value="fiat:${f}">${f}</option>`)
    .concat(P.markets.slice(0, 20).map((c) =>
      `<option value="coin:${esc(c.id)}">${esc(c.symbol)}</option>`)).join('');
  for (const [id, def] of [['cv2From', 'coin:bitcoin'], ['cv2To', 'fiat:MAD']]) {
    const el = $(id);
    const prev = el.value || def;
    el.innerHTML = units;
    el.value = [...el.options].some((o) => o.value === prev) ? prev : def;
  }
}
const selectedCoin = (selectId) => coinById($(selectId).value);

// ---------- watchlist ----------
function renderWatchlist() {
  if (!P.watchlist.length) {
    $('watchList').innerHTML = `<p class="hint">${esc(L('emptyWatchlist'))}</p>`;
    return;
  }
  $('watchList').innerHTML = P.watchlist.map((w) => {
    const c = coinById(w.coinId) || { ...w, id: w.coinId, priceUsd: null, change24h: null, rank: null, marketCap: null };
    return `<div class="card">${coinRowHtml(c)}
      <div class="actions"><button type="button" class="danger" data-unwatch="${w.id}">${esc(L('removeFromWatchlist'))}</button></div></div>`;
  }).join('');
  $('watchList').querySelectorAll('[data-coin]').forEach((el) =>
    el.addEventListener('click', () => openCoinDetail(el.dataset.coin)));
  $('watchList').querySelectorAll('[data-unwatch]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      await db.deleteWatch(Number(btn.dataset.unwatch));
      await reloadLocal(); renderWatchlist();
    }));
}

// ---------- alerts ----------
function notificationsGranted() {
  if (window.AndroidBridge?.notificationPermissionGranted) {
    return window.AndroidBridge.notificationPermissionGranted();
  }
  return 'Notification' in window && Notification.permission === 'granted';
}
$('alNotify').addEventListener('click', async () => {
  if (window.AndroidBridge?.requestNotificationPermission) {
    window.AndroidBridge.requestNotificationPermission();
    setTimeout(renderAlerts, 800);
  } else if ('Notification' in window) {
    await Notification.requestPermission();
    renderAlerts();
  }
});
function fireNotification(title, body, alertId) {
  const banner = $('alertBanner');
  banner.textContent = `${title}: ${body}`;
  banner.hidden = false;
  setTimeout(() => { banner.hidden = true; }, 12000);
  try {
    if (window.AndroidBridge?.notifyPriceAlert) {
      window.AndroidBridge.notifyPriceAlert(title, body, alertId);
    } else if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(title, { body });
    }
  } catch { /* in-app banner already shown */ }
}
async function runAlertCheck() {
  if (!P.markets.length || !P.alerts.length) return;
  const firedIds = checkAlerts(P.alerts, priceMap());
  for (const id of firedIds) {
    const alert = P.alerts.find((a) => a.id === id);
    if (!alert) continue;
    const coin = coinById(alert.coinId);
    const price = coin ? coin.priceUsd : alert.target;
    const body = L('alertFiredBody')
      .replace('{symbol}', alert.symbol)
      .replace('{price}', formatPrice(price, 'USD', locale()))
      .replace('{target}', formatPrice(alert.target, 'USD', locale()));
    fireNotification(L('alertFiredTitle'), body, alert.id);
    await db.updateAlert({ ...alert, triggeredAt: Date.now(), active: false });
  }
  if (firedIds.length) { await reloadLocal(); renderAlerts(); }
}
function renderAlerts() {
  $('alNotify').textContent = notificationsGranted() ? L('notificationsOn') : L('enableNotifications');
  if (!P.alerts.length) {
    $('alertList').innerHTML = `<p class="hint">${esc(L('emptyAlerts'))}</p>`;
    return;
  }
  $('alertList').innerHTML = P.alerts.map((a) => {
    const coin = coinById(a.coinId);
    const status = a.triggeredAt ? L('alertTriggered') : (a.active ? L('alertActive') : L('alertPaused'));
    return `<article class="card"><h3>${esc(a.symbol)} ${a.direction === 'above' ? '≥' : '≤'} ${formatPrice(a.target, 'USD', locale())}</h3>
      <p class="hint">${esc(status)} · ${L('currentPrice')}: ${coin ? disp(coin.priceUsd) : '—'}</p>
      <div class="actions">
        <button type="button" data-al-edit="${a.id}">${esc(L('edit'))}</button>
        ${a.triggeredAt
          ? `<button type="button" data-al-reactivate="${a.id}">${esc(L('reactivate'))}</button>`
          : `<button type="button" data-al-toggle="${a.id}">${esc(a.active ? L('pause') : L('resume'))}</button>`}
        <button type="button" class="danger" data-al-del="${a.id}">${esc(L('delete'))}</button>
      </div></article>`;
  }).join('');
  const on = (attr, fn) => $('alertList').querySelectorAll(`[${attr}]`).forEach((b) =>
    b.addEventListener('click', () => fn(P.alerts.find((a) => a.id === Number(b.getAttribute(attr))))));
  on('data-al-del', async (a) => {
    if (!confirm(L('confirmDelete'))) return;
    await db.deleteAlert(a.id); await reloadLocal(); renderAlerts();
  });
  on('data-al-toggle', async (a) => {
    await db.updateAlert({ ...a, active: !a.active }); await reloadLocal(); renderAlerts();
  });
  on('data-al-reactivate', async (a) => {
    await db.updateAlert({ ...a, active: true, triggeredAt: null }); await reloadLocal(); renderAlerts();
  });
  on('data-al-edit', (a) => {
    P.editingAlertId = a.id;
    fillCoinSelects();
    $('alCoin').value = a.coinId;
    $('alDir').value = a.direction;
    $('alTarget').value = a.target;
    $('alAdd').textContent = L('updateHolding');
    $('alCancel').hidden = false;
  });
}
function resetAlertForm() {
  P.editingAlertId = null;
  $('alTarget').value = '';
  $('alAdd').textContent = L('addAlert');
  $('alCancel').hidden = true;
}
$('alCancel').addEventListener('click', resetAlertForm);
$('alAdd').addEventListener('click', async () => {
  const coin = selectedCoin('alCoin');
  const target = num('alTarget');
  try {
    if (!coin || target === null || !(target > 0)) throw new RangeError('alert');
    const alert = {
      coinId: coin.id, symbol: coin.symbol, target,
      direction: $('alDir').value, active: true, triggeredAt: null,
      createdAt: Date.now(),
    };
    if (P.editingAlertId !== null) await db.updateAlert({ ...alert, id: P.editingAlertId });
    else await db.addAlert(alert);
    resetAlertForm();
    showMsg('alMsg', L('saved'), true);
    await reloadLocal(); renderAlerts(); runAlertCheck();
  } catch { showMsg('alMsg', L('errInvalid')); }
});

// ---------- transactions ----------
function txSummary() {
  try { return summarizeTransactions(P.transactions, priceMap()); }
  catch { return null; }
}
function renderTransactions() {
  const s = txSummary();
  $('txSummary').innerHTML = s && P.transactions.length ? rowsHtml([
    [L('realizedPl'), disp(s.realizedPl), s.realizedPl >= 0 ? 'pos' : 'neg'],
    [L('unrealizedPl'), disp(s.unrealizedPl), s.unrealizedPl >= 0 ? 'pos' : 'neg'],
    [L('totalValue'), disp(s.totalValue)],
  ]) : '';
  if (!P.transactions.length) {
    $('txList').innerHTML = `<p class="hint">${esc(L('emptyTx'))}</p>`;
    return;
  }
  $('txList').innerHTML = [...P.transactions].reverse().map((tx) => `
    <article class="card">
      <h3>${tx.type === 'buy' ? '🟢' : '🔴'} ${esc(tx.symbol)} — ${fmt(tx.quantity)} @ ${formatPrice(tx.priceUsd, 'USD', locale())}</h3>
      <p class="hint">${esc(new Date(tx.datetime).toLocaleString(locale()))}
        ${tx.feeUsd ? `· ${L('txFee')}: ${formatPrice(tx.feeUsd, 'USD', locale())}` : ''}
        ${tx.note ? `· ${esc(tx.note)}` : ''}</p>
      <div class="actions">
        <button type="button" data-tx-edit="${tx.id}">${esc(L('edit'))}</button>
        <button type="button" class="danger" data-tx-del="${tx.id}">${esc(L('delete'))}</button>
      </div>
    </article>`).join('');
  $('txList').querySelectorAll('[data-tx-del]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm(L('confirmDelete'))) return;
      await db.deleteTransaction(Number(b.dataset.txDel));
      await reloadLocal(); renderPlatform();
    }));
  $('txList').querySelectorAll('[data-tx-edit]').forEach((b) =>
    b.addEventListener('click', () => {
      const tx = P.transactions.find((x) => x.id === Number(b.dataset.txEdit));
      if (!tx) return;
      P.editingTxId = tx.id;
      fillCoinSelects();
      $('txCoin').value = tx.coinId;
      $('txType').value = tx.type;
      $('txQty').value = tx.quantity;
      $('txPrice').value = tx.priceUsd;
      $('txFee').value = tx.feeUsd || 0;
      $('txNote').value = tx.note || '';
      $('txDate').value = new Date(tx.datetime - new Date().getTimezoneOffset() * 60000)
        .toISOString().slice(0, 16);
      $('txAdd').textContent = L('updateHolding');
      $('txCancel').hidden = false;
    }));
}
function resetTxForm() {
  P.editingTxId = null;
  $('txQty').value = ''; $('txPrice').value = ''; $('txNote').value = '';
  $('txAdd').textContent = L('addTx');
  $('txCancel').hidden = true;
}
$('txCancel').addEventListener('click', resetTxForm);
$('txAdd').addEventListener('click', async () => {
  const coin = selectedCoin('txCoin');
  const tx = {
    coinId: coin?.id, symbol: coin?.symbol,
    type: $('txType').value,
    quantity: num('txQty'), priceUsd: num('txPrice'),
    feeUsd: num('txFee') ?? 0,
    datetime: $('txDate').value ? new Date($('txDate').value).getTime() : Date.now(),
    note: $('txNote').value.trim(),
  };
  try {
    if (!coin || !(tx.quantity > 0) || !(tx.priceUsd > 0) || tx.feeUsd < 0) {
      throw new RangeError('tx');
    }
    // Validate against the whole ledger (oversell check) before saving.
    const candidate = P.editingTxId !== null
      ? P.transactions.map((x) => (x.id === P.editingTxId ? { ...tx, id: x.id } : x))
      : [...P.transactions, { ...tx, id: Number.MAX_SAFE_INTEGER }];
    summarizeTransactions(candidate, {});
    if (P.editingTxId !== null) await db.updateTransaction({ ...tx, id: P.editingTxId });
    else await db.addTransaction(tx);
    resetTxForm();
    showMsg('txMsg', L('saved'), true);
    await reloadLocal(); renderPlatform();
  } catch (e) {
    showMsg('txMsg', /OVERSELL|sell/i.test(String(e.message)) ? L('oversell') : L('errInvalid'));
  }
});

// ---------- portfolio v2 + insights ----------
const ALLOC_COLORS = ['#17a673', '#c9a227', '#3b82c4', '#8e6cc8', '#e67e22', '#e05252', '#4db6ac', '#90a4ae'];
function allocHtml(rows) {
  const withPct = allocation(rows.filter((r) => r.value > 0));
  if (!withPct.length) return `<p class="hint">—</p>`;
  const bar = withPct.map((r, i) =>
    `<div style="width:${r.pct}%;background:${ALLOC_COLORS[i % ALLOC_COLORS.length]}"></div>`).join('');
  const legend = withPct.map((r, i) =>
    `<span><i style="background:${ALLOC_COLORS[i % ALLOC_COLORS.length]}"></i>${esc(r.label)} ${fmt(r.pct, { maxFrac: 1 })}%</span>`).join('');
  return `<div class="allocBar">${bar}</div><div class="allocLegend">${legend}</div>`;
}
function statCards(cards) {
  return cards.map(([k, v, cls = '']) =>
    `<div class="statCard"><div class="k">${esc(k)}</div><div class="v ${cls}">${v}</div></div>`).join('');
}
async function combinedPortfolio() {
  const tx = txSummary();
  const legacyRows = await db.getHoldings();
  const bySymbol = {};
  for (const c of P.markets) bySymbol[c.symbol] = c.priceUsd;
  const legacy = legacyHoldingsSummary(legacyRows, bySymbol);
  const totalValue = (tx?.totalValue || 0) + (legacy?.totalValue || 0);
  const totalInvested = (tx?.totalInvested || 0) + (legacy?.totalCost ?? legacy?.totalInvested ?? 0);
  const unrealized = totalValue - totalInvested;
  return { tx, legacy, totalValue, totalInvested, unrealized,
    unrealizedPct: totalInvested > 0 ? (unrealized / totalInvested) * 100 : 0 };
}
async function renderPortfolioV2() {
  const { tx, totalValue, totalInvested, unrealized, unrealizedPct } = await combinedPortfolio();
  $('pfSummary').innerHTML = statCards([
    [L('totalValue'), disp(totalValue)],
    [L('investedCapital'), disp(totalInvested)],
    [L('unrealizedPl'), `${disp(unrealized)} (${fmt(unrealizedPct, { maxFrac: 2 })}%)`,
      unrealized >= 0 ? 'pos' : 'neg'],
    [L('realizedPl'), disp(tx?.realizedPl || 0), (tx?.realizedPl || 0) >= 0 ? 'pos' : 'neg'],
  ]);
  const rows = (tx?.holdings || []).filter((h) => h.quantity > 0)
    .map((h) => ({ label: h.symbol, value: h.value || 0 }));
  $('pfAlloc').innerHTML = allocHtml(rows);
  const holdings = (tx?.holdings || []).filter((h) => h.quantity > 0);
  $('pfTxHoldings').innerHTML = holdings.length ? holdings.map((h) => `
    <article class="card"><h3>${esc(h.symbol)} — ${fmt(h.quantity)}</h3>
    ${rowsHtml([
      [L('avgCost'), disp(h.avgCost)],
      [L('currentPrice'), h.currentPrice ? disp(h.currentPrice) : '—'],
      [L('value'), h.value !== null && h.value !== undefined ? disp(h.value) : '—'],
      [L('unrealizedPl'), h.unrealizedPl !== null && h.unrealizedPl !== undefined
        ? `${disp(h.unrealizedPl)} (${fmt(h.unrealizedPlPct, { maxFrac: 2 })}%)` : '—',
        (h.unrealizedPl || 0) >= 0 ? 'pos' : 'neg'],
      [L('allocation'), `${fmt(h.allocationPct || 0, { maxFrac: 1 })}%`],
    ])}</article>`).join('')
    : `<p class="hint">${esc(L('emptyTx'))}</p>`;
}
$('qaAdd').addEventListener('click', async () => {
  const coin = selectedCoin('qaCoin');
  const qty = num('qaQty');
  const price = num('qaPrice') ?? coin?.priceUsd;
  try {
    if (!coin || !(qty > 0) || !(price > 0)) throw new RangeError('qa');
    await db.addTransaction({
      coinId: coin.id, symbol: coin.symbol, type: 'buy',
      quantity: qty, priceUsd: price, feeUsd: 0,
      datetime: $('qaDate').value ? new Date($('qaDate').value).getTime() : Date.now(),
      note: '',
    });
    $('qaQty').value = '';
    showMsg('qaMsg', L('saved'), true);
    await reloadLocal(); renderPlatform();
  } catch { showMsg('qaMsg', L('errInvalid')); }
});

async function renderInsights() {
  const { tx, totalValue, totalInvested, unrealized, unrealizedPct } = await combinedPortfolio();
  const has = totalInvested > 0 || totalValue > 0;
  $('insightsCards').innerHTML = has ? statCards([
    [L('totalValue'), disp(totalValue)],
    [L('investedCapital'), disp(totalInvested)],
    [L('dailyPl'), disp(tx?.dailyPl || 0), (tx?.dailyPl || 0) >= 0 ? 'pos' : 'neg'],
    [L('unrealizedPl'), `${disp(unrealized)} (${fmt(unrealizedPct, { maxFrac: 2 })}%)`,
      unrealized >= 0 ? 'pos' : 'neg'],
    [L('bestHolding'), tx?.best ? `${esc(tx.best.symbol)} ${fmt(tx.best.unrealizedPlPct, { maxFrac: 1 })}%` : '—', 'pos'],
    [L('worstHolding'), tx?.worst ? `${esc(tx.worst.symbol)} ${fmt(tx.worst.unrealizedPlPct, { maxFrac: 1 })}%` : '—', 'neg'],
  ]) : `<p class="hint">${esc(L('emptyInsights'))}</p>`;
  $('insightsAlloc').innerHTML = allocHtml((tx?.holdings || [])
    .filter((h) => h.quantity > 0).map((h) => ({ label: h.symbol, value: h.value || 0 })));
  const btc = coinById('bitcoin'); const eth = coinById('ethereum');
  $('insightsMarket').innerHTML = (btc || eth) ? [btc, eth].filter(Boolean).map(coinRowHtml).join('')
    : `<p class="hint">${esc(L('noDataYet'))}</p>`;
  $('insightsMarket').querySelectorAll('[data-coin]').forEach((el) =>
    el.addEventListener('click', () => openCoinDetail(el.dataset.coin)));
  renderFearGreed();
}
function renderFearGreed() {
  const box = $('fngBox');
  if (!P.fng.length) { box.innerHTML = `<p class="hint">${esc(L('noDataYet'))}</p>`; return; }
  const cur = P.fng[0];
  const label = L(fearGreedLabelKey(cur.value));
  const hist = [...P.fng].reverse();
  const pts = hist.map((d, i) =>
    `${(i / Math.max(1, hist.length - 1)) * 300},${60 - (d.value / 100) * 55}`).join(' ');
  box.innerHTML = `<div class="fngValue">${cur.value} <span style="font-size:1.1rem">${esc(label)}</span></div>
    <div class="gauge"><div class="needle" style="left:${cur.value}%"></div></div>
    <p class="hint">${L('fearGreedHistory')} · ${L('source')}: alternative.me ·
      ${L('lastUpdate')}: ${new Date(cur.timestamp).toLocaleDateString(locale())}</p>
    <svg class="spark" viewBox="0 0 300 64" width="300" height="64" role="img">
      <polyline points="${pts}" fill="none" stroke="#c9a227" stroke-width="2"/></svg>`;
}

// ---------- converter v2 ----------
function unitUsdValue(unit) {
  const [kind, key] = unit.split(':');
  if (kind === 'fiat') {
    const rate = fxRate(key);
    return rate === null ? null : fiatUnitUsdValue(rate);
  }
  const coin = coinById(key);
  return coin ? coin.priceUsd : null;
}
function unitLabel(unit) {
  const [kind, key] = unit.split(':');
  return kind === 'fiat' ? key : (coinById(key)?.symbol || key.toUpperCase());
}
function renderConverter2(calculate = true) {
  if (!calculate) return;
  const amount = num('cv2Amount');
  const from = $('cv2From').value; const to = $('cv2To').value;
  try {
    const fromUsd = unitUsdValue(from); const toUsd = unitUsdValue(to);
    if (amount === null || amount < 0 || !fromUsd || !toUsd) throw new RangeError('cv2');
    const result = convertViaUsd(amount, fromUsd, toUsd);
    const rate = convertViaUsd(1, fromUsd, toUsd);
    $('cv2Result').innerHTML = rowsHtml([
      [L('youGet'), `${fmt(result, { maxFrac: 8 })} ${unitLabel(to)}`],
      [L('convRate'), `1 ${unitLabel(from)} = ${fmt(rate, { maxFrac: 8 })} ${unitLabel(to)}`],
      [L('source'), `CoinGecko + open.er-api.com · ${L('lastUpdate')}: ${
        P.marketsAt ? new Date(P.marketsAt).toLocaleTimeString(locale()) : '—'}`],
    ]);
    showMsg('cv2Msg', '', true);
  } catch {
    showMsg('cv2Msg', P.markets.length ? L('errInvalid') : L('noDataYet'));
  }
}
$('cv2Calc').addEventListener('click', () => renderConverter2(true));
$('cv2Swap').addEventListener('click', () => {
  const a = $('cv2From').value;
  $('cv2From').value = $('cv2To').value;
  $('cv2To').value = a;
  renderConverter2(true);
});

// ---------- DCA buys calculator ----------
function addDcabRow(price = '', qty = '', fee = '') {
  const row = document.createElement('div');
  row.className = 'avgRow dcabRow';
  row.innerHTML = `
    <label><span>${esc(L('buyPrice'))} (USD)</span>
      <input type="number" min="0" step="any" class="dcabPrice" value="${esc(price)}"></label>
    <label><span>${esc(L('quantityCoins'))}</span>
      <input type="number" min="0" step="any" class="dcabQty" value="${esc(qty)}"></label>
    <label><span>${esc(L('feeOptional'))}</span>
      <input type="number" min="0" step="any" class="dcabFee" value="${esc(fee)}"></label>
    <button type="button" class="dcabRemove">${esc(L('removeRow'))}</button>`;
  row.querySelector('.dcabRemove').addEventListener('click', () => {
    if (document.querySelectorAll('.dcabRow').length > 1) row.remove();
  });
  $('dcabRows').appendChild(row);
}
$('dcabAdd').addEventListener('click', () => addDcabRow());
$('dcabLive').addEventListener('click', () => {
  const coin = selectedCoin('dcabCoin');
  if (coin) $('dcabCurrent').value = String(coin.priceUsd);
});
$('dcabCalc').addEventListener('click', () => {
  try {
    const entries = [...document.querySelectorAll('.dcabRow')].map((row) => ({
      price: Number(row.querySelector('.dcabPrice').value),
      quantity: Number(row.querySelector('.dcabQty').value),
      fee: Number(row.querySelector('.dcabFee').value || 0),
    }));
    const r = dcaBuys(entries, num('dcabCurrent'));
    const rows = [
      [L('totalInvested'), disp(r.totalInvested)],
      [L('totalCoins'), fmt(r.totalQuantity)],
      [L('averagePrice'), disp(r.avgBuyPrice)],
      [L('breakEven'), disp(r.breakEvenPrice)],
    ];
    if (r.currentValue !== null && r.currentValue !== undefined) {
      rows.push([L('currentValue'), disp(r.currentValue)]);
      rows.push([L('unrealizedPl'),
        `${disp(r.unrealizedPl)} (${fmt(r.unrealizedPlPct, { maxFrac: 2 })}%)`,
        r.unrealizedPl >= 0 ? 'pos' : 'neg']);
    }
    $('dcabResult').innerHTML = rowsHtml(rows);
    state.last.dcaBuys = {
      inputs: { entries }, summary: `${L('averagePrice')}: ${disp(r.avgBuyPrice)}`, result: r,
    };
    showMsg('dcabMsg', '', true);
  } catch { showMsg('dcabMsg', L('errInvalid')); }
});
wireSave('dcabSave', 'dcaBuys', 'dcabMsg');

// ---------- export / import all ----------
$('exportAllBtn').addEventListener('click', async () => {
  const data = await db.exportAll();
  const json = JSON.stringify(data, null, 2);
  if (window.AndroidBridge?.saveTextFile) {
    const ok = window.AndroidBridge.saveTextFile(
      'calcul-crypto-backup.json', 'application/json', json);
    showMsg('histMsg', L(ok ? 'exportOk' : 'importAllFail'), ok);
    return;
  }
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'calcul-crypto-backup.json'; a.click();
  URL.revokeObjectURL(url);
  showMsg('histMsg', L('exportOk'), true);
});
$('importAllFile').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    const data = validateExportData(JSON.parse(await file.text()));
    await db.importAll(data);
    await reloadLocal();
    renderPlatform(); refreshPortfolio(); refreshHistory();
    showMsg('histMsg', L('importAllOk'), true);
  } catch { showMsg('histMsg', L('importAllFail')); }
});

// ---------- platform init (called from main init) ----------
async function initPlatform() {
  // Instant offline paint from cache, then live refresh.
  const cm = api.peekMarkets(); if (cm) { P.markets = cm.data; P.marketsAt = cm.at; P.marketsStale = true; }
  const cf = api.peekFx(); if (cf) { P.fx = cf.data; P.fxAt = cf.at; }
  const cg = api.peekFearGreed(); if (cg) { P.fng = cg.data; P.fngAt = cg.at; }
  await reloadLocal();
  const auto = await db.getSetting('autoRefreshMin', 5);
  $('mktAuto').value = String(auto);
  addDcabRow(); addDcabRow();
  renderPlatform();
  setupAutoRefresh();
  loadPlatformData();
}
