// Calcul-crypto — pure calculation functions (shared by browser UI and Node tests).
// All functions validate inputs and throw RangeError/TypeError on invalid values,
// so the UI can show an inline error instead of ever displaying NaN/Infinity.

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
function assertFeePct(name, value) {
  assertFinite(name, value);
  if (value < 0 || value >= 100) throw new RangeError(`${name} must be between 0 and less than 100`);
}
function assertResultFinite(obj) {
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'number' && !Number.isFinite(v)) throw new RangeError(`result ${k} is not finite`);
  }
  return obj;
}

/** Crypto amount -> fiat value at a given price per coin. */
export function cryptoToFiat(amount, price) {
  assertNonNegative('amount', amount);
  assertPositive('price', price);
  return amount * price;
}

/** Fiat amount -> crypto amount at a given price per coin. */
export function fiatToCrypto(amount, price) {
  assertNonNegative('amount', amount);
  assertPositive('price', price);
  return amount / price;
}

/**
 * Profit / loss for a trade.
 * Provide either `quantity` (coins) or `invested` (fiat spent on coins, before buy fee).
 */
export function profitLoss({ buyPrice, sellPrice, quantity = null, invested = null, buyFeePct = 0, sellFeePct = 0 }) {
  assertPositive('buyPrice', buyPrice);
  assertPositive('sellPrice', sellPrice);
  assertFeePct('buyFeePct', buyFeePct);
  assertFeePct('sellFeePct', sellFeePct);
  let qty = quantity;
  if (qty === null || qty === undefined) {
    assertPositive('invested', invested);
    qty = invested / buyPrice;
  }
  assertPositive('quantity', qty);
  const cost = qty * buyPrice;
  const buyFee = cost * (buyFeePct / 100);
  const totalCost = cost + buyFee;
  const grossProceeds = qty * sellPrice;
  const sellFee = grossProceeds * (sellFeePct / 100);
  const netProceeds = grossProceeds - sellFee;
  const grossProfit = grossProceeds - cost;
  const netProfit = netProceeds - totalCost;
  const roiPct = (netProfit / totalCost) * 100;
  const breakEvenPrice = totalCost / (qty * (1 - sellFeePct / 100));
  return assertResultFinite({
    quantity: qty, cost, buyFee, totalCost, grossProceeds, sellFee, netProceeds,
    grossProfit, totalFees: buyFee + sellFee, netProfit, roiPct, breakEvenPrice,
  });
}

/**
 * Average buy price from a list of purchases.
 * Each entry: { price, invested } where invested is fiat spent in that buy.
 */
export function averageBuy(entries, currentPrice = null) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new RangeError('entries must contain at least one buy');
  }
  let totalInvested = 0;
  let totalCoins = 0;
  for (const [i, e] of entries.entries()) {
    assertPositive(`entries[${i}].price`, e?.price);
    assertPositive(`entries[${i}].invested`, e?.invested);
    totalInvested += e.invested;
    totalCoins += e.invested / e.price;
  }
  const averagePrice = totalInvested / totalCoins;
  const out = { totalInvested, totalCoins, averagePrice, currentValue: null, profitLoss: null, profitLossPct: null };
  if (currentPrice !== null && currentPrice !== undefined) {
    assertPositive('currentPrice', currentPrice);
    out.currentValue = totalCoins * currentPrice;
    out.profitLoss = out.currentValue - totalInvested;
    out.profitLossPct = (out.profitLoss / totalInvested) * 100;
  }
  return assertResultFinite(out);
}

/**
 * DCA plan scenario (NOT a prediction): periodic buys with an assumed annual growth rate.
 * Contributions are assumed at the end of each period.
 */
export function dcaPlan({ periodicAmount, periods, annualGrowthPct = 0, periodsPerYear = 12 }) {
  assertPositive('periodicAmount', periodicAmount);
  assertFinite('periods', periods);
  if (!Number.isInteger(periods) || periods < 1 || periods > 1200) {
    throw new RangeError('periods must be an integer between 1 and 1200');
  }
  assertFinite('annualGrowthPct', annualGrowthPct);
  if (annualGrowthPct <= -100) throw new RangeError('annualGrowthPct must be greater than -100');
  assertPositive('periodsPerYear', periodsPerYear);
  const totalInvested = periodicAmount * periods;
  const r = Math.pow(1 + annualGrowthPct / 100, 1 / periodsPerYear) - 1;
  const projectedValue = r === 0
    ? totalInvested
    : periodicAmount * ((Math.pow(1 + r, periods) - 1) / r);
  const gain = projectedValue - totalInvested;
  return assertResultFinite({
    totalInvested, projectedValue, gain,
    gainPct: totalInvested === 0 ? 0 : (gain / totalInvested) * 100,
    periodRatePct: r * 100,
  });
}

/** Staking / APY with compounding. Duration is given in months. */
export function staking({ principal, apyPct, durationMonths, compoundsPerYear = 12 }) {
  assertPositive('principal', principal);
  assertFinite('apyPct', apyPct);
  if (apyPct < 0) throw new RangeError('apyPct must be 0 or greater');
  assertPositive('durationMonths', durationMonths);
  assertFinite('compoundsPerYear', compoundsPerYear);
  if (![1, 4, 12, 52, 365].includes(compoundsPerYear)) {
    throw new RangeError('compoundsPerYear must be one of 1, 4, 12, 52, 365');
  }
  const years = durationMonths / 12;
  const finalAmount = principal * Math.pow(1 + (apyPct / 100) / compoundsPerYear, compoundsPerYear * years);
  const rewards = finalAmount - principal;
  const effectiveAnnualRatePct = (Math.pow(1 + (apyPct / 100) / compoundsPerYear, compoundsPerYear) - 1) * 100;
  return assertResultFinite({ finalAmount, rewards, effectiveAnnualRatePct, years });
}

/** Percentage change and multiplier between two prices. */
export function percentChange(startPrice, endPrice) {
  assertPositive('startPrice', startPrice);
  assertPositive('endPrice', endPrice);
  return assertResultFinite({
    changePct: ((endPrice - startPrice) / startPrice) * 100,
    multiplier: endPrice / startPrice,
    difference: endPrice - startPrice,
  });
}

/** Price needed to reach a target percentage change from a start price. */
export function priceForPercent(startPrice, targetPct) {
  assertPositive('startPrice', startPrice);
  assertFinite('targetPct', targetPct);
  if (targetPct <= -100) throw new RangeError('targetPct must be greater than -100');
  return assertResultFinite({ targetPrice: startPrice * (1 + targetPct / 100) });
}

/**
 * Position size from risk management inputs.
 * Direction is inferred: stop below entry = long, stop above entry = short.
 * Liquidation price is a rough approximation (ignores maintenance margin and fees).
 */
export function positionSize({ capital, riskPct, entry, stopLoss, leverage = 1, rMultiple = 2 }) {
  assertPositive('capital', capital);
  assertFinite('riskPct', riskPct);
  if (riskPct <= 0 || riskPct > 100) throw new RangeError('riskPct must be between 0 (exclusive) and 100');
  assertPositive('entry', entry);
  assertPositive('stopLoss', stopLoss);
  if (entry === stopLoss) throw new RangeError('stopLoss must differ from entry');
  assertFinite('leverage', leverage);
  if (leverage < 1 || leverage > 125) throw new RangeError('leverage must be between 1 and 125');
  assertPositive('rMultiple', rMultiple);
  const direction = stopLoss < entry ? 'long' : 'short';
  const sign = direction === 'long' ? 1 : -1;
  const riskAmount = capital * (riskPct / 100);
  const distance = Math.abs(entry - stopLoss);
  const quantity = riskAmount / distance;
  const positionFiat = quantity * entry;
  const marginRequired = positionFiat / leverage;
  const takeProfitPrice = entry + sign * distance * rMultiple;
  if (takeProfitPrice <= 0) throw new RangeError('takeProfitPrice would not be positive; reduce rMultiple');
  const liquidationPrice = leverage > 1
    ? (direction === 'long' ? entry * (1 - 1 / leverage) : entry * (1 + 1 / leverage))
    : null;
  return assertResultFinite({
    direction, riskAmount, maxLoss: riskAmount, distance, distancePct: (distance / entry) * 100,
    quantity, positionFiat, marginRequired, takeProfitPrice,
    potentialProfit: riskAmount * rMultiple,
    liquidationPrice,
  });
}

/** Portfolio totals from holdings: { symbol, quantity, buyPrice, currentPrice }. */
export function portfolioTotals(holdings) {
  if (!Array.isArray(holdings)) throw new TypeError('holdings must be an array');
  let totalCost = 0;
  let totalValue = 0;
  const rows = holdings.map((h, i) => {
    assertPositive(`holdings[${i}].quantity`, h?.quantity);
    assertNonNegative(`holdings[${i}].buyPrice`, h?.buyPrice);
    assertNonNegative(`holdings[${i}].currentPrice`, h?.currentPrice);
    const cost = h.quantity * h.buyPrice;
    const value = h.quantity * h.currentPrice;
    totalCost += cost;
    totalValue += value;
    return { ...h, cost, value, profitLoss: value - cost,
      profitLossPct: cost === 0 ? 0 : ((value - cost) / cost) * 100 };
  });
  for (const r of rows) r.allocationPct = totalValue === 0 ? 0 : (r.value / totalValue) * 100;
  return assertResultFinite({
    rows, totalCost, totalValue,
    totalProfitLoss: totalValue - totalCost,
    totalProfitLossPct: totalCost === 0 ? 0 : ((totalValue - totalCost) / totalCost) * 100,
  });
}
