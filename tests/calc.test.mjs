import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cryptoToFiat, fiatToCrypto, profitLoss, averageBuy, dcaPlan, staking,
  percentChange, priceForPercent, positionSize, portfolioTotals,
} from '../js/calc.js';

const close = (actual, expected, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= eps * Math.max(1, Math.abs(expected)),
    `expected ${actual} ≈ ${expected}`);

// --- converter ---
test('cryptoToFiat converts amount at price', () => {
  assert.equal(cryptoToFiat(0.5, 100000), 50000);
  assert.equal(cryptoToFiat(0, 100000), 0);
});
test('fiatToCrypto is the inverse', () => {
  close(fiatToCrypto(50000, 100000), 0.5);
  close(fiatToCrypto(cryptoToFiat(1.23456789, 43210), 43210), 1.23456789);
});
test('converter rejects negative amount and non-positive price', () => {
  assert.throws(() => cryptoToFiat(-1, 100), RangeError);
  assert.throws(() => cryptoToFiat(1, 0), RangeError);
  assert.throws(() => fiatToCrypto(100, -5), RangeError);
  assert.throws(() => fiatToCrypto(NaN, 100), TypeError);
  assert.throws(() => fiatToCrypto(100, Infinity), TypeError);
});

// --- profit / loss ---
test('profitLoss without fees', () => {
  const r = profitLoss({ buyPrice: 100, sellPrice: 150, quantity: 2 });
  assert.equal(r.cost, 200);
  assert.equal(r.grossProfit, 100);
  assert.equal(r.netProfit, 100);
  assert.equal(r.roiPct, 50);
  assert.equal(r.breakEvenPrice, 100);
});
test('profitLoss with buy and sell fees', () => {
  const r = profitLoss({ buyPrice: 100, sellPrice: 110, quantity: 10, buyFeePct: 1, sellFeePct: 1 });
  assert.equal(r.cost, 1000);
  assert.equal(r.buyFee, 10);
  assert.equal(r.totalCost, 1010);
  assert.equal(r.grossProceeds, 1100);
  assert.equal(r.sellFee, 11);
  assert.equal(r.netProceeds, 1089);
  assert.equal(r.netProfit, 79);
  close(r.roiPct, (79 / 1010) * 100);
  // Selling exactly at break-even must yield zero net profit.
  const atBreakEven = profitLoss({
    buyPrice: 100, sellPrice: r.breakEvenPrice, quantity: 10, buyFeePct: 1, sellFeePct: 1,
  });
  close(atBreakEven.netProfit, 0, 1e-9);
});
test('profitLoss from invested amount derives quantity', () => {
  const r = profitLoss({ buyPrice: 200, sellPrice: 100, invested: 1000 });
  assert.equal(r.quantity, 5);
  assert.equal(r.netProfit, -500);
  assert.equal(r.roiPct, -50);
});
test('profitLoss rejects invalid inputs', () => {
  assert.throws(() => profitLoss({ buyPrice: 0, sellPrice: 1, quantity: 1 }), RangeError);
  assert.throws(() => profitLoss({ buyPrice: 1, sellPrice: 1 }), TypeError); // no qty/invested
  assert.throws(() => profitLoss({ buyPrice: 1, sellPrice: 1, quantity: -1 }), RangeError);
  assert.throws(() => profitLoss({ buyPrice: 1, sellPrice: 1, quantity: 1, buyFeePct: 100 }), RangeError);
  assert.throws(() => profitLoss({ buyPrice: 1, sellPrice: 1, quantity: 1, sellFeePct: -0.1 }), RangeError);
});

// --- average buy ---
test('averageBuy computes weighted average price', () => {
  const r = averageBuy([
    { price: 100, invested: 1000 }, // 10 coins
    { price: 50, invested: 1000 },  // 20 coins
  ], 80);
  assert.equal(r.totalInvested, 2000);
  assert.equal(r.totalCoins, 30);
  close(r.averagePrice, 2000 / 30);
  assert.equal(r.currentValue, 2400);
  assert.equal(r.profitLoss, 400);
  close(r.profitLossPct, 20);
});
test('averageBuy single entry and no current price', () => {
  const r = averageBuy([{ price: 250, invested: 500 }]);
  assert.equal(r.averagePrice, 250);
  assert.equal(r.currentValue, null);
});
test('averageBuy rejects empty/invalid entries', () => {
  assert.throws(() => averageBuy([]), RangeError);
  assert.throws(() => averageBuy([{ price: 0, invested: 100 }]), RangeError);
  assert.throws(() => averageBuy([{ price: 100, invested: -1 }]), RangeError);
  assert.throws(() => averageBuy([{ price: 100, invested: 100 }], 0), RangeError);
});

// --- DCA plan ---
test('dcaPlan with zero growth equals total invested', () => {
  const r = dcaPlan({ periodicAmount: 500, periods: 24, annualGrowthPct: 0, periodsPerYear: 12 });
  assert.equal(r.totalInvested, 12000);
  assert.equal(r.projectedValue, 12000);
  assert.equal(r.gain, 0);
});
test('dcaPlan with growth exceeds invested and matches annuity formula', () => {
  const r = dcaPlan({ periodicAmount: 100, periods: 12, annualGrowthPct: 12, periodsPerYear: 12 });
  const monthly = Math.pow(1.12, 1 / 12) - 1;
  close(r.projectedValue, 100 * ((Math.pow(1 + monthly, 12) - 1) / monthly));
  assert.ok(r.gain > 0);
});
test('dcaPlan with negative growth loses value', () => {
  const r = dcaPlan({ periodicAmount: 100, periods: 12, annualGrowthPct: -20, periodsPerYear: 12 });
  assert.ok(r.projectedValue < r.totalInvested);
});
test('dcaPlan rejects invalid inputs', () => {
  assert.throws(() => dcaPlan({ periodicAmount: 0, periods: 12 }), RangeError);
  assert.throws(() => dcaPlan({ periodicAmount: 100, periods: 0 }), RangeError);
  assert.throws(() => dcaPlan({ periodicAmount: 100, periods: 2.5 }), RangeError);
  assert.throws(() => dcaPlan({ periodicAmount: 100, periods: 12, annualGrowthPct: -100 }), RangeError);
});

// --- staking ---
test('staking monthly compounding for one year', () => {
  const r = staking({ principal: 1000, apyPct: 12, durationMonths: 12, compoundsPerYear: 12 });
  close(r.finalAmount, 1000 * Math.pow(1.01, 12));
  close(r.rewards, r.finalAmount - 1000);
  close(r.effectiveAnnualRatePct, (Math.pow(1.01, 12) - 1) * 100);
});
test('staking zero APY returns principal', () => {
  const r = staking({ principal: 500, apyPct: 0, durationMonths: 6, compoundsPerYear: 365 });
  assert.equal(r.finalAmount, 500);
  assert.equal(r.rewards, 0);
});
test('staking daily compounding beats yearly at same nominal rate', () => {
  const daily = staking({ principal: 1000, apyPct: 10, durationMonths: 12, compoundsPerYear: 365 });
  const yearly = staking({ principal: 1000, apyPct: 10, durationMonths: 12, compoundsPerYear: 1 });
  assert.ok(daily.finalAmount > yearly.finalAmount);
  close(yearly.finalAmount, 1100);
});
test('staking rejects invalid inputs', () => {
  assert.throws(() => staking({ principal: -1, apyPct: 5, durationMonths: 12 }), RangeError);
  assert.throws(() => staking({ principal: 100, apyPct: -5, durationMonths: 12 }), RangeError);
  assert.throws(() => staking({ principal: 100, apyPct: 5, durationMonths: 0 }), RangeError);
  assert.throws(() => staking({ principal: 100, apyPct: 5, durationMonths: 12, compoundsPerYear: 7 }), RangeError);
});

// --- percentage ---
test('percentChange up and down', () => {
  assert.deepEqual(percentChange(100, 150), { changePct: 50, multiplier: 1.5, difference: 50 });
  const down = percentChange(200, 50);
  assert.equal(down.changePct, -75);
  assert.equal(down.multiplier, 0.25);
});
test('priceForPercent is inverse of percentChange', () => {
  assert.equal(priceForPercent(100, 50).targetPrice, 150);
  assert.equal(priceForPercent(100, -50).targetPrice, 50);
  const p = priceForPercent(80, 25).targetPrice;
  close(percentChange(80, p).changePct, 25);
});
test('percentage functions reject invalid inputs', () => {
  assert.throws(() => percentChange(0, 100), RangeError);
  assert.throws(() => priceForPercent(100, -100), RangeError);
  assert.throws(() => priceForPercent(-1, 10), RangeError);
});

// --- position size ---
test('positionSize long without leverage', () => {
  const r = positionSize({ capital: 10000, riskPct: 1, entry: 100, stopLoss: 90, rMultiple: 2 });
  assert.equal(r.direction, 'long');
  assert.equal(r.riskAmount, 100);
  assert.equal(r.maxLoss, 100);
  assert.equal(r.quantity, 10);
  assert.equal(r.positionFiat, 1000);
  assert.equal(r.marginRequired, 1000);
  assert.equal(r.takeProfitPrice, 120);
  assert.equal(r.potentialProfit, 200);
  assert.equal(r.liquidationPrice, null);
});
test('positionSize short with leverage estimates liquidation', () => {
  const r = positionSize({ capital: 5000, riskPct: 2, entry: 200, stopLoss: 210, leverage: 5, rMultiple: 3 });
  assert.equal(r.direction, 'short');
  assert.equal(r.riskAmount, 100);
  assert.equal(r.quantity, 10);
  assert.equal(r.positionFiat, 2000);
  assert.equal(r.marginRequired, 400);
  assert.equal(r.takeProfitPrice, 170);
  close(r.liquidationPrice, 240);
});
test('positionSize long liquidation approximation', () => {
  const r = positionSize({ capital: 1000, riskPct: 1, entry: 100, stopLoss: 95, leverage: 10 });
  close(r.liquidationPrice, 90);
});
test('positionSize rejects invalid inputs', () => {
  assert.throws(() => positionSize({ capital: 0, riskPct: 1, entry: 100, stopLoss: 90 }), RangeError);
  assert.throws(() => positionSize({ capital: 1000, riskPct: 0, entry: 100, stopLoss: 90 }), RangeError);
  assert.throws(() => positionSize({ capital: 1000, riskPct: 101, entry: 100, stopLoss: 90 }), RangeError);
  assert.throws(() => positionSize({ capital: 1000, riskPct: 1, entry: 100, stopLoss: 100 }), RangeError);
  assert.throws(() => positionSize({ capital: 1000, riskPct: 1, entry: 100, stopLoss: 90, leverage: 0.5 }), RangeError);
});

// --- portfolio ---
test('portfolioTotals computes cost, value, P/L and allocation', () => {
  const r = portfolioTotals([
    { symbol: 'BTC', quantity: 0.5, buyPrice: 60000, currentPrice: 80000 },
    { symbol: 'ETH', quantity: 2, buyPrice: 3000, currentPrice: 2500 },
  ]);
  assert.equal(r.totalCost, 36000);
  assert.equal(r.totalValue, 45000);
  assert.equal(r.totalProfitLoss, 9000);
  close(r.totalProfitLossPct, 25);
  close(r.rows[0].allocationPct, (40000 / 45000) * 100);
  close(r.rows[0].allocationPct + r.rows[1].allocationPct, 100);
  assert.equal(r.rows[1].profitLoss, -1000);
});
test('portfolioTotals handles empty portfolio', () => {
  const r = portfolioTotals([]);
  assert.equal(r.totalCost, 0);
  assert.equal(r.totalValue, 0);
  assert.equal(r.totalProfitLossPct, 0);
});
test('portfolioTotals rejects invalid holdings', () => {
  assert.throws(() => portfolioTotals([{ symbol: 'BTC', quantity: 0, buyPrice: 1, currentPrice: 1 }]), RangeError);
  assert.throws(() => portfolioTotals([{ symbol: 'BTC', quantity: 1, buyPrice: -1, currentPrice: 1 }]), RangeError);
  assert.throws(() => portfolioTotals('nope'), TypeError);
});

// --- no NaN/Infinity ever escapes ---
test('results are always finite for extreme-but-valid inputs', () => {
  const results = [
    profitLoss({ buyPrice: 0.00000001, sellPrice: 1000000, quantity: 1000000, buyFeePct: 99, sellFeePct: 99 }),
    dcaPlan({ periodicAmount: 1, periods: 1200, annualGrowthPct: 50, periodsPerYear: 52 }),
    staking({ principal: 1, apyPct: 100, durationMonths: 120, compoundsPerYear: 365 }),
    positionSize({ capital: 100, riskPct: 100, entry: 100000, stopLoss: 99999, leverage: 125 }),
  ];
  for (const r of results) {
    for (const v of Object.values(r)) {
      if (typeof v === 'number') assert.ok(Number.isFinite(v), `non-finite value in ${JSON.stringify(r)}`);
    }
  }
});
