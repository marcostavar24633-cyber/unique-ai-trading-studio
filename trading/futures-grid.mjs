import { validateLinearReplay } from './history-download.mjs';

const tolerance = 1e-8;

function units(value, step) {
  const count = value / step;
  if (!Number.isSafeInteger(Math.round(count))) throw new RangeError('Точность инструмента превышена.');
  return count;
}

function readFilters(instrument) {
  if (instrument?.status !== 'Trading' || instrument.contractType !== 'LinearPerpetual' ||
      instrument.quoteCoin !== 'USDT') throw new RangeError('Требуется активный бессрочный контракт USDT Linear.');
  const fields = {
    tick: instrument.priceFilter?.tickSize, step: instrument.lotSizeFilter?.qtyStep,
    minQty: instrument.lotSizeFilter?.minOrderQty, minNotional: instrument.lotSizeFilter?.minNotionalValue,
    maxQty: instrument.lotSizeFilter?.maxOrderQty, minPrice: instrument.priceFilter?.minPrice,
    maxPrice: instrument.priceFilter?.maxPrice, minLeverage: instrument.leverageFilter?.minLeverage,
    maxLeverage: instrument.leverageFilter?.maxLeverage, leverageStep: instrument.leverageFilter?.leverageStep,
  };
  const filters = Object.fromEntries(Object.entries(fields).map(([field, value]) => [field, Number(value)]));
  if (Object.values(filters).some(value => !Number.isFinite(value) || value <= 0)) {
    throw new RangeError('Отсутствуют действующие фильтры инструмента.');
  }
  return filters;
}

export function planFuturesGrid(config, instrument) {
  const { lower, upper, steps, balance, leverage, direction, spacing,
    reserve = 0.2, makerFee = 0.0002, takerFee = 0.00055, slippage = 0.001,
    maintenanceRate, stopLoss = 0.2, takeProfit = null } = config ?? {};
  const f = readFilters(instrument);
  if (![lower, upper, balance, leverage, reserve, makerFee, takerFee, slippage, maintenanceRate, stopLoss].every(Number.isFinite) ||
      !['long', 'short', 'neutral'].includes(direction) || !['arithmetic', 'geometric'].includes(spacing) ||
      lower < f.minPrice || upper > f.maxPrice || upper <= lower || balance <= 0 ||
      !Number.isInteger(steps) || steps < 2 || steps > 400 ||
      leverage < f.minLeverage || leverage > f.maxLeverage ||
      Math.abs(units(leverage - f.minLeverage, f.leverageStep) - Math.round(units(leverage - f.minLeverage, f.leverageStep))) > tolerance ||
      [reserve, makerFee, takerFee, slippage, maintenanceRate].some(rate => rate < 0 || rate >= 1) ||
      maintenanceRate <= 0 || maintenanceRate + takerFee >= 1 / leverage ||
      stopLoss <= 0 || stopLoss >= 1 || (takeProfit !== null && (!Number.isFinite(takeProfit) || takeProfit <= 0))) {
    throw new RangeError('Некорректные параметры сетки, маржи или риска.');
  }
  const first = Math.ceil(units(lower, f.tick) - tolerance);
  const last = Math.floor(units(upper, f.tick) + tolerance);
  if (last - first < steps) throw new RangeError('Шаг цены биржи слишком крупный для заданной сетки.');
  const levels = Array.from({ length: steps + 1 }, (_, index) => {
    const fraction = index / steps;
    const raw = spacing === 'geometric' ? first * (last / first) ** fraction : first + (last - first) * fraction;
    return Number((Math.round(raw) * f.tick).toPrecision(15));
  });
  const budget = balance * (1 - reserve);
  const marginRate = 1 / leverage + makerFee + takerFee;
  const rawQty = budget / (steps * levels.at(-1) * marginRate);
  const qty = Number((Math.floor(units(Math.min(rawQty, f.maxQty), f.step) + tolerance) * f.step).toPrecision(15));
  if (qty < f.minQty || qty * levels[0] + tolerance < f.minNotional) {
    throw new RangeError(`Биржевой минимум заявки ${f.minNotional} USDT: на нижнем уровне получается ${(qty * levels[0]).toFixed(4)} USDT. Уменьшите число шагов или измените бюджет.`);
  }
  const bands = levels.slice(1).map((high, index) => {
    const low = levels[index];
    if (high <= low) throw new RangeError('После округления цены некоторые уровни совпали.');
    const netCycle = qty * (high - low - makerFee * (high + low));
    if (netCycle <= 0) throw new RangeError('Шаг сетки не покрывает комиссию двух лимитных исполнений.');
    return { low, high, netCycle };
  });
  return { symbol: instrument.symbol, balance, leverage, direction, spacing, levels, bands, qty, budget,
    makerFee, takerFee, slippage, maintenanceRate, stopLoss, takeProfit, marginRate };
}

export function replayFuturesGrid(config, instrument, history) {
  const grid = planFuturesGrid(config, instrument);
  const { symbol, rows, fundingEvents, archive } = validateLinearReplay(history);
  if (symbol !== grid.symbol) throw new RangeError('История относится к другому инструменту.');
  const positions = new Map(), journal = [];
  const funding = new Map(fundingEvents.map(event => [event.time, event]));
  let cash = grid.balance, fees = 0, fundingPaid = 0, gridPnl = 0, margin = 0;
  let peak = cash, maxDrawdown = 0, maxMargin = 0, stopped = null, stoppedAt = null, entries = 0;
  const equity = mark => cash + [...positions.values()].reduce((total, lot) =>
    total + lot.side * grid.qty * (mark - lot.entry), 0);
  const updateDrawdown = mark => {
    const value = equity(mark);
    peak = Math.max(peak, value);
    maxDrawdown = Math.max(maxDrawdown, 1 - value / peak);
  };
  function close(index, price, time, reason) {
    const lot = positions.get(index);
    const fee = price * grid.qty * (reason === 'grid' ? grid.makerFee : grid.takerFee);
    const gross = lot.side * grid.qty * (price - lot.entry);
    cash += gross - fee;
    fees += fee;
    margin -= lot.margin;
    const netBeforeFunding = gross - fee - lot.entryFee;
    if (reason === 'grid') gridPnl += netBeforeFunding;
    journal.push({ ...lot, quantity: grid.qty, exit: price, exitTime: time, reason, netBeforeFunding, pnl: netBeforeFunding - lot.fundingPaid });
    positions.delete(index);
  }
  function stop(reason, time, tradePrice) {
    stopped = reason;
    stoppedAt = time;
    for (const [index, lot] of positions) close(index, tradePrice * (1 - lot.side * grid.slippage), time, reason);
  }
  function adverseRisk(time, tradeHigh, tradeLow, markHigh, markLow) {
    if (!positions.size) return;
    const side = positions.values().next().value.side;
    const adverseMark = side === 1 ? markLow : markHigh;
    const adversePrice = side === 1 ? tradeLow : tradeHigh;
    const value = equity(adverseMark);
    const maintenance = positions.size * grid.qty * adverseMark * (grid.maintenanceRate + grid.takerFee);
    updateDrawdown(adverseMark);
    if (value <= maintenance) stop('liquidation_model', time, adversePrice);
    else if (value <= grid.balance * (1 - grid.stopLoss)) stop('stop_loss', time, adversePrice);
  }

  for (let i = 1; i < rows.length && !stopped; i++) {
    const [time, open, high, low, last] = rows[i];
    const [, markOpen, markHigh, markLow, markClose] = archive.markPriceRows[i];
    const previous = rows[i - 1][4];
    const payment = funding.get(time);
    if (payment) for (const lot of positions.values()) {
      const amount = lot.side * grid.qty * payment.markPrice * payment.rate;
      lot.fundingPaid += amount;
      fundingPaid += amount;
      cash -= amount;
    }
    adverseRisk(time, high, low, markHigh, markLow);
    if (stopped) break;

    // Active orders are derived from the previous close. A side is selected before observing this bar.
    const activeSide = positions.values().next().value?.side;
    const side = grid.direction === 'long' ? 1 : grid.direction === 'short' ? -1 :
      activeSide ?? (previous >= (grid.levels[0] + grid.levels.at(-1)) / 2 ? 1 : -1);
    const alreadyOpen = new Set(positions.keys());
    if (previous >= grid.levels[0] && previous <= grid.levels.at(-1) &&
        open >= grid.levels[0] && open <= grid.levels.at(-1)) {
      for (let n = 0; n < grid.bands.length; n++) {
        const index = side === 1 ? grid.bands.length - 1 - n : n;
        const { low: bottom, high: top } = grid.bands[index];
        const [entry, target] = side === 1 ? [bottom, top] : [top, bottom];
        if (alreadyOpen.has(index) || (side === 1 ? !(previous > entry && low < entry) : !(previous < entry && high > entry))) continue;
        const required = grid.qty * entry * grid.marginRate;
        if (margin + required > Math.min(grid.budget, equity(markOpen)) + tolerance) break;
        const entryFee = entry * grid.qty * grid.makerFee;
        cash -= entryFee;
        fees += entryFee;
        margin += required;
        maxMargin = Math.max(maxMargin, margin);
        entries++;
        positions.set(index, { index, side, entry, target, entryTime: time, entryFee, margin: required, fundingPaid: 0 });
      }
    }
    adverseRisk(time, high, low, markHigh, markLow);
    if (stopped) break;
    for (const index of alreadyOpen) {
      const { side, target } = positions.get(index);
      if (side === 1 ? high > target : low < target) close(index, target, time, 'grid');
    }
    updateDrawdown(markClose);
    if (grid.takeProfit !== null && equity(markClose) >= grid.balance * (1 + grid.takeProfit)) stop('take_profit', time, last);
  }
  const lastMark = archive.markPriceRows.at(-1)[4];
  if (stopped) updateDrawdown(lastMark);
  const finalEquity = equity(lastMark);
  return { mode: 'historical-paper', symbol, interval: history.interval, from: history.start, to: history.end,
    grid, stopped, stoppedAt, entries, cycles: journal.filter(trade => trade.reason === 'grid').length, journal,
    openPositions: [...positions.values()], cash, equity: finalEquity, unrealizedPnl: finalEquity - cash,
    accountPnl: finalEquity - grid.balance, gridPnl, fees, fundingPaid, maxDrawdown, maxMargin };
}
