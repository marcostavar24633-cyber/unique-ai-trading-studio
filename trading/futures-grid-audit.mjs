export function auditGridCheckpoint({ lastMark, report }) {
  const { grid, journal, openPositions } = report;
  const sum = (rows, amount) => rows.reduce((total, row) => total + amount(row), 0);
  const mark = lastMark[4];
  const exitFee = trade => trade.exit * trade.quantity * (trade.reason === 'grid' ? grid.makerFee : grid.takerFee);
  const realized = sum(journal, trade => trade.pnl);
  const openFees = sum(openPositions, lot => lot.entryFee);
  const openFunding = sum(openPositions, lot => lot.fundingPaid);
  const cash = grid.walletBalance + realized - openFees - openFunding;
  const unrealized = sum(openPositions, lot => lot.side * grid.qty * (mark - lot.entry));
  const equity = cash + unrealized;
  const gridTrades = journal.filter(trade => trade.reason === 'grid');
  const expected = {
    entries: journal.length + openPositions.length,
    cycles: gridTrades.length,
    cash,
    unrealizedPnl: unrealized,
    equity,
    accountPnl: equity - grid.walletBalance,
    gridPnl: sum(gridTrades, trade => trade.netBeforeFunding),
    fees: openFees + sum(journal, trade => trade.entryFee + exitFee(trade)),
    fundingPaid: openFunding + sum(journal, trade => trade.fundingPaid),
    margin: sum(openPositions, lot => lot.margin),
  };
  const mismatches = [];
  function compare(field, saved, calculated, exact = false) {
    const tolerance = exact ? 0 : Math.max(1e-8, Math.abs(calculated) * 1e-10);
    if (!Number.isFinite(saved) || !Number.isFinite(calculated) || Math.abs(saved - calculated) > tolerance) {
      mismatches.push({ field, saved, calculated });
    }
  }
  for (const [field, calculated] of Object.entries(expected)) {
    compare(field, report[field], calculated, field === 'entries' || field === 'cycles');
  }
  journal.forEach((trade, index) => {
    const gross = trade.side * trade.quantity * (trade.exit - trade.entry);
    const beforeFunding = gross - exitFee(trade) - trade.entryFee;
    compare('journal[' + index + '].netBeforeFunding', trade.netBeforeFunding, beforeFunding);
    compare('journal[' + index + '].pnl', trade.pnl, beforeFunding - trade.fundingPaid);
  });
  return { symbol: report.symbol, cursor: lastMark[0], ok: mismatches.length === 0,
    closedTrades: journal.length, openPositions: openPositions.length, mark, realizedPnl: realized,
    totals: expected, mismatches };
}
