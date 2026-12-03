// The journal holds realized P/L after all simulated execution costs.
export function tradeMetrics(journal) {
  let profit = 0, loss = 0, winners = 0, losers = 0;
  let streak = 0, longestLossStreak = 0;
  for (const { pnl } of journal) {
    if (!Number.isFinite(pnl)) throw new RangeError('Некорректный результат сделки');
    if (pnl < 0) {
      loss -= pnl;
      losers++;
      longestLossStreak = Math.max(longestLossStreak, ++streak);
    } else {
      streak = 0;
      if (pnl > 0) {
        winners++;
        profit += pnl;
      }
    }
  }
  const netProfit = profit - loss;
  return { netProfit, winRate: journal.length ? winners / journal.length : null,
    expectancy: journal.length ? netProfit / journal.length : null,
    averageWin: winners ? profit / winners : null, averageLoss: losers ? -loss / losers : null,
    profitFactor: loss ? profit / loss : null, longestLossStreak };
}
export function executionComponents({qty, entry, exitPrice, side}, {fee, slippage}) {
  const direction = side === 'short' ? -1 : 1;
  const rawEntry = entry / (1 + direction * slippage);
  const rawExit = exitPrice / (1 - direction * slippage);
  return {
    grossPnl: direction * qty * (rawExit - rawEntry),
    fees: qty * (entry + exitPrice) * fee,
    slippage: qty * (rawEntry + rawExit) * slippage,
  };
}

export function realizedExecutionCosts(journal, config) {
  const totals = {grossPnl:0, fees:0, slippage:0, grossPositiveNetNonPositive:0};
  for (const trade of journal) {
    const components = executionComponents(trade, config);
    totals.grossPnl += components.grossPnl;
    totals.fees += components.fees;
    totals.slippage += components.slippage;
    if (components.grossPnl > 0 && trade.pnl <= 0) totals.grossPositiveNetNonPositive++;
  }
  return totals;
}
