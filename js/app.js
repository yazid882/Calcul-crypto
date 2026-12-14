// Calcul-crypto — UI logic. Every control on the page is wired here.
import {
  cryptoToFiat, fiatToCrypto, profitLoss, averageBuy, dcaPlan, staking,
  percentChange, priceForPercent, positionSize, portfolioTotals,
} from './calc.js';
import * as db from './db.js';
import { t } from './i18n.js';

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
})();
