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
    walletBalance = balance, maintenanceRate, stopLoss = 0.2, takeProfit = null, trailing = null, maxNotional = null, breakoutPauseSteps = 2, maxOpenNotional = null, impulsePause = null, liquidityCheck = false, fillThroughBps = 0 } = config ?? {};
  const f = readFilters(instrument);
  if (![lower, upper, balance, walletBalance, leverage, reserve, makerFee, takerFee, slippage, maintenanceRate, stopLoss].every(Number.isFinite) ||
      !['long', 'short', 'neutral'].includes(direction) || !['arithmetic', 'geometric'].includes(spacing) ||
      lower < f.minPrice || upper > f.maxPrice || upper <= lower || balance <= 0 || walletBalance < balance ||
      !Number.isInteger(steps) || steps < 2 || steps > 400 ||
      leverage < f.minLeverage || leverage > f.maxLeverage ||
      Math.abs(units(leverage - f.minLeverage, f.leverageStep) - Math.round(units(leverage - f.minLeverage, f.leverageStep))) > tolerance ||
      [reserve, makerFee, takerFee, slippage, maintenanceRate].some(rate => rate < 0 || rate >= 1) ||
      maintenanceRate <= 0 || maintenanceRate + takerFee >= 1 / leverage ||
      stopLoss <= 0 || stopLoss >= 1 || (takeProfit !== null && (!Number.isFinite(takeProfit) || takeProfit <= 0))) {
    throw new RangeError('Некорректные параметры сетки, маржи или риска.');
  }
  if (!Number.isInteger(breakoutPauseSteps) || breakoutPauseSteps < 1 || breakoutPauseSteps > 400) {
    throw new RangeError('Порог сильного пробоя должен быть от 1 до 400 шагов сетки.');
  }
  if (!Number.isFinite(fillThroughBps) || fillThroughBps < 0 || fillThroughBps >= 10000) {
    throw new RangeError('Запас прохождения лимитной цены должен быть от 0 до 10 000 б.п.');
  }
  if (typeof liquidityCheck !== 'boolean') throw new RangeError('Проверка ликвидности принимает true или false.');
  if (maxOpenNotional !== null && (!Number.isFinite(maxOpenNotional) || maxOpenNotional <= 0)) {
    throw new RangeError('Лимит открытого номинала должен быть больше нуля.');
  }
  if (impulsePause !== null && (!Number.isFinite(impulsePause?.range) ||
      impulsePause.range <= 0 || impulsePause.range >= 1 ||
      !Number.isInteger(impulsePause.calmBars) || impulsePause.calmBars < 1 || impulsePause.calmBars > 100)) {
    throw new RangeError('Укажите порог импульса и число спокойных свечей.');
  }
  if (maxNotional !== null && (!Number.isFinite(maxNotional) || maxNotional <= 0)) throw new RangeError('Некорректный лимит номинала.');
  if (trailing !== null && (!['up', 'down', 'both'].includes(trailing?.direction) ||
      !Number.isFinite(trailing.min) || !Number.isFinite(trailing.max) ||
      trailing.min < f.minPrice || trailing.min > lower || trailing.max > f.maxPrice || trailing.max < upper)) {
    throw new RangeError('Укажите направление и допустимые границы скользящей сетки.');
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
  return { symbol: instrument.symbol, marginMode: 'cross', balance, walletBalance, leverage, direction, spacing, levels, bands, qty, budget,
    makerFee, takerFee, slippage, maintenanceRate, stopLoss, takeProfit, marginRate,
    trailing, tick: f.tick, minNotional: f.minNotional, maxNotional, breakoutPauseSteps, maxOpenNotional, impulsePause, liquidityCheck, fillThroughBps };
}

export function replayFuturesGrid(config, instrument, history, { closeAtEnd = false, trackEquityExtremes = false, accountGuard } = {}) {
  const grid = planFuturesGrid(config, instrument);
  const { report } = advanceFuturesGrid(grid, history, null, { closeAtEnd, trackEquityExtremes, accountGuard });
  return { ...report, mode: 'historical-paper', to: history.end };
}

export function sameFuturesGrid(previous, current) {
  const defaults = {
    breakoutPauseSteps: 2, maxOpenNotional: null, impulsePause: null,
    liquidityCheck: false, fillThroughBps: 0,
  };
  const orderedJson = grid => JSON.stringify({ ...defaults, ...grid }, (_key, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  return orderedJson(previous) === orderedJson(current);
}

export function advanceFuturesGrid(grid, history, checkpoint = null, { seedOnly = false, entryFrom = 0, entryAdmitted = () => true, closeAtEnd = false, trackEquityExtremes = false, accountGuard } = {}) {
  if (accountGuard && (!Number.isFinite(accountGuard.peak) || accountGuard.peak < grid.walletBalance ||
      !Number.isFinite(accountGuard.limit) || accountGuard.limit <= 0 || accountGuard.limit >= 1)) {
    throw new RangeError('Некорректный пик или лимит просадки счёта.');
  }
  const { symbol, rows, duration, fundingEvents, archive } = validateLinearReplay(history);
  if (symbol !== grid.symbol) throw new RangeError('История относится к другому инструменту.');
  if (checkpoint && (checkpoint.interval !== history.interval ||
      !sameFuturesGrid(checkpoint.grid, grid))) {
    throw new RangeError('Параметры сетки или интервал изменились.');
  }
  const cursor = checkpoint?.cursor;
  let startIndex = seedOnly && !checkpoint ? rows.length : 1;
  if (checkpoint) {
    const overlap = (cursor - history.start) / duration;
    if (!Number.isInteger(overlap) || overlap < 0 || overlap >= rows.length ||
        JSON.stringify(rows[overlap]) !== JSON.stringify(checkpoint.lastTrade) ||
        JSON.stringify(archive.markPriceRows[overlap]) !== JSON.stringify(checkpoint.lastMark)) {
      throw new RangeError('Пропуск или расхождение с последней сохранённой свечой.');
    }
    startIndex = overlap + 1;
  }
  const saved = checkpoint?.report;
  const positions = new Map((saved?.openPositions ?? []).map(lot => [lot.entry, { ...lot }]));
  let levels = [...(saved?.levels ?? grid.levels)];
  const shifts = [...(saved?.shifts ?? [])];
  let breakoutPause = saved?.breakoutPause ?? null;
  let impulseBarsRemaining = saved?.impulseBarsRemaining ?? 0;
  let impulseCount = saved?.impulseCount ?? 0, exposureBlocks = saved?.exposureBlocks ?? 0;
  let maxEntryExposure = saved?.maxEntryExposure ?? 0;
  let liquidityBlockedBars = saved?.liquidityBlockedBars ?? 0;
  const pauseEvents = [...(saved?.pauseEvents ?? [])];
  const step = (grid.levels.at(-1) - grid.levels[0]) / (levels.length - 1);
  const ratio = (grid.levels.at(-1) / grid.levels[0]) ** (1 / (levels.length - 1));
  const geometric = grid.spacing === 'geometric';
  const fillThrough = (grid.fillThroughBps ?? 0) / 10000;
  const clearsBuy = (low, limit) => low < limit * (1 - fillThrough);
  const clearsSell = (high, limit) => high > limit * (1 + fillThrough);
  const tickPrice = raw => Number((Math.round(raw / grid.tick) * grid.tick).toPrecision(15));
  const journal = [...(saved?.journal ?? [])];
  const funding = new Map(fundingEvents.map(event => [event.time, event]));
  let cash = saved?.cash ?? grid.walletBalance, fees = saved?.fees ?? 0;
  let fundingPaid = saved?.fundingPaid ?? 0, gridPnl = saved?.gridPnl ?? 0;
  let margin = saved?.margin ?? 0;
  let peak = checkpoint?.peak ?? cash, maxDrawdown = saved?.maxDrawdown ?? 0;
  let minEquity = cash;
  let maxMargin = saved?.maxMargin ?? 0, stopped = saved?.stopped ?? null;
  let stoppedAt = saved?.stoppedAt ?? null, entries = saved?.entries ?? 0;
  let lastIndex = startIndex - 1;
  const equity = mark => cash + [...positions.values()].reduce((total, lot) =>
    total + lot.side * grid.qty * (mark - lot.entry), 0);
  const updateDrawdown = mark => {
    const value = equity(mark);
    peak = Math.max(peak, value);
    if (trackEquityExtremes) minEquity = Math.min(minEquity, value);
    maxDrawdown = Math.max(maxDrawdown, 1 - value / peak);
    return value;
  };
  const accountBreached = value => accountGuard &&
    1 - value / Math.max(accountGuard.peak, peak) >= accountGuard.limit;
  function close(key, price, time, reason) {
    const lot = positions.get(key);
    const fee = price * grid.qty * (reason === 'grid' ? grid.makerFee : grid.takerFee);
    const gross = lot.side * grid.qty * (price - lot.entry);
    cash += gross - fee;
    fees += fee;
    margin -= lot.margin;
    const netBeforeFunding = gross - fee - lot.entryFee;
    if (reason === 'grid') gridPnl += netBeforeFunding;
    journal.push({ ...lot, quantity: grid.qty, exit: price, exitTime: time, reason, netBeforeFunding, pnl: netBeforeFunding - lot.fundingPaid });
    positions.delete(key);
  }
  function stop(reason, time, tradePrice) {
    stopped = reason;
    stoppedAt = time;
    for (const [key, lot] of positions) close(key, tradePrice * (1 - lot.side * grid.slippage), time, reason);
  }
  function adverseRisk(time, tradeHigh, tradeLow, markHigh, markLow) {
    if (!positions.size) return;
    const side = positions.values().next().value.side;
    const adverseMark = side === 1 ? markLow : markHigh;
    const adversePrice = side === 1 ? tradeLow : tradeHigh;
    const maintenance = positions.size * grid.qty * adverseMark * (grid.maintenanceRate + grid.takerFee);
    const value = updateDrawdown(adverseMark);
    if (value <= maintenance) stop('liquidation_model', time, adversePrice);
    else if (accountBreached(value)) stop('account_drawdown', time, adversePrice);
    else if (value <= grid.walletBalance - grid.balance * grid.stopLoss) stop('stop_loss', time, adversePrice);
  }

  function shift(time, price) {
    if (!grid.trailing) return;
    const { direction, min, max } = grid.trailing;
    const low = levels[0], high = levels.at(-1);
    const nextHigh = tickPrice(geometric ? high * ratio : high + step);
    const nextLow = tickPrice(geometric ? low / ratio : low - step);
    const up = direction !== 'down' && nextHigh > high && nextHigh <= max && price >= nextHigh;
    const down = direction !== 'up' && nextLow < low && nextLow >= min && price <= nextLow;
    if (!up && !down) return;
    const [entryLow, entryHigh] = up ? [high, nextHigh] : [nextLow, low];
    if (grid.qty * entryLow + tolerance < grid.minNotional ||
        entryHigh - entryLow <= grid.makerFee * (entryHigh + entryLow)) return;
    shifts.push({ time, direction: up ? 'up' : 'down',
      removed: up ? [low, levels[1]] : [levels.at(-2), high], added: [entryLow, entryHigh] });
    levels = up ? [...levels.slice(1), nextHigh] : [nextLow, ...levels.slice(0, -1)];
  }

  function pauseForBreakout(time, high, low, closePrice) {
    const bottom = levels[0], top = levels.at(-1);
    if (breakoutPause) {
      if (closePrice >= bottom && closePrice <= top) {
        pauseEvents.push({ ...breakoutPause, event: 'resumed', resumedAt: time });
        breakoutPause = null;
      }
      return true;
    }
    const distance = grid.breakoutPauseSteps ?? 2;
    const upperTrigger = tickPrice(geometric ? top * ratio ** distance : top + step * distance);
    const lowerTrigger = tickPrice(geometric ? bottom / ratio ** distance : bottom - step * distance);
    const up = high >= upperTrigger, down = low <= lowerTrigger;
    if (!up && !down) return false;
    const direction = up && down ? 'both' : up ? 'up' : 'down';
    breakoutPause = { direction, level: direction === 'both' ? null : up ? top : bottom, pausedAt: time };
    pauseEvents.push({ ...breakoutPause, event: 'paused' });
    return true;
  }

  function observeImpulse([, open, high, low], previous = open) {
    if (!grid.impulsePause) return;
    if ((Math.max(high, previous) - Math.min(low, previous)) / previous >= grid.impulsePause.range) {
      impulseCount++;
      impulseBarsRemaining = grid.impulsePause.calmBars;
    } else {
      impulseBarsRemaining = Math.max(0, impulseBarsRemaining - 1);
    }
  }
  if (!checkpoint) observeImpulse(rows[startIndex - 1], rows[startIndex - 2]?.[4]);

  for (let i = startIndex; i < rows.length && !stopped; i++) {
    lastIndex = i;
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
    if (!stopped && !positions.size && accountBreached(cash)) stop('account_drawdown', time, open);
    if (stopped) break;

    // Active orders are derived from the previous close. A side is selected before observing this bar.
    const activeSide = positions.values().next().value?.side;
    const side = grid.direction === 'long' ? 1 : grid.direction === 'short' ? -1 :
      activeSide ?? (previous >= (levels[0] + levels.at(-1)) / 2 ? 1 : -1);
    const alreadyOpen = new Set(positions.keys());
    const entriesPaused = pauseForBreakout(time, high, low, last);
    const eligibleTime = time >= entryFrom;
    const admitted = eligibleTime && entryAdmitted(time);
    if (eligibleTime && !admitted) liquidityBlockedBars++;
    if (!entriesPaused && impulseBarsRemaining === 0 && admitted && previous >= levels[0] && previous <= levels.at(-1) &&
        open >= levels[0] && open <= levels.at(-1)) {
      let notional = [...positions.values()].reduce((total, lot) => total + lot.entry * grid.qty, 0);
      let exposure = Math.max(notional, positions.size * grid.qty * markOpen);
      for (let n = 0; n < levels.length - 1; n++) {
        const index = side === 1 ? levels.length - 2 - n : n;
        const [bottom, top] = [levels[index], levels[index + 1]];
        const [entry, target] = side === 1 ? [bottom, top] : [top, bottom];
        if (alreadyOpen.has(entry) || (side === 1 ? !(previous > entry && clearsBuy(low, entry)) : !(previous < entry && clearsSell(high, entry)))) continue;
        const required = grid.qty * entry * grid.marginRate;
        if (margin + required > Math.min(grid.budget, equity(markOpen)) + tolerance ||
            (grid.maxNotional !== null && notional + grid.qty * entry > grid.maxNotional)) break;
        const nextExposure = exposure + grid.qty * Math.max(entry, markOpen);
        if (grid.maxOpenNotional != null && nextExposure > grid.maxOpenNotional + tolerance) {
          exposureBlocks++;
          continue;
        }
        exposure = nextExposure;
        maxEntryExposure = Math.max(maxEntryExposure, exposure);
        notional += grid.qty * entry;
        const entryFee = entry * grid.qty * grid.makerFee;
        cash -= entryFee;
        fees += entryFee;
        margin += required;
        maxMargin = Math.max(maxMargin, margin);
        entries++;
        positions.set(entry, { index, side, entry, target, entryTime: time, entryFee, margin: required, fundingPaid: 0 });
      }
    }
    adverseRisk(time, high, low, markHigh, markLow);
    if (stopped) break;
    if (!entriesPaused) for (const key of alreadyOpen) {
      const { side, target } = positions.get(key);
      if (side === 1 ? clearsSell(high, target) : clearsBuy(low, target)) close(key, target, time, 'grid');
    }
    const closeEquity = updateDrawdown(markClose);
    if (accountBreached(closeEquity)) stop('account_drawdown', time, last);
    else if (grid.takeProfit !== null && closeEquity >= grid.walletBalance + grid.balance * grid.takeProfit) stop('take_profit', time, last);
    const impulseWasPaused = impulseBarsRemaining > 0;
    observeImpulse(rows[i], previous);
    if (!stopped && !entriesPaused && !impulseWasPaused && impulseBarsRemaining === 0 && admitted) shift(time, last);
  }
  const lastTrade = rows[lastIndex], lastMark = archive.markPriceRows[lastIndex];
  if (!stopped && closeAtEnd && positions.size) stop('window_close', history.end, lastTrade[4]);
  if (stopped) updateDrawdown(lastMark[4]);
  const finalEquity = equity(lastMark[4]);
  const report = { mode: 'forward-paper', symbol, interval: history.interval,
    from: saved?.from ?? (seedOnly ? lastTrade[0] + duration : history.start), to: lastTrade[0] + duration,
    grid, levels, shifts, breakoutPause, pauseEvents, impulseBarsRemaining, impulseCount, exposureBlocks, maxEntryExposure, liquidityBlockedBars, stopped, stoppedAt, entries, cycles: journal.filter(trade => trade.reason === 'grid').length, journal,
    openPositions: [...positions.values()], cash, equity: finalEquity, unrealizedPnl: finalEquity - cash,
    accountPnl: finalEquity - grid.walletBalance, gridPnl, fees, fundingPaid, maxDrawdown, maxMargin, margin,
    ...(trackEquityExtremes ? { minEquity, peakEquity: peak } : {}) };
  return { grid, interval: history.interval, cursor: lastTrade[0], lastTrade, lastMark, peak, report };
}
