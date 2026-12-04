function csvCell(value) {
  if (typeof value !== 'string') return String(value);
  const text = /^[\t\r\n]|^\s*[=+\-@]/.test(value) ? "'" + value : value;
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

const iso = time => new Date(time).toISOString();
const csvRow = values => values.map(csvCell).join(',');

export function paperJournalCsv(symbol, journal) {
  const header = 'symbol,side,entry_time_utc,exit_time_utc,entry_price,exit_price,quantity,pnl_usdt,reason';
  const rows = journal.map(trade => csvRow([symbol, trade.side ?? 'long', iso(trade.entryTime), iso(trade.exitTime),
    trade.entry, trade.exitPrice, trade.qty, trade.pnl, trade.reason]));
  return [header, ...rows, ''].join('\r\n');
}

export function gridJournalCsv({ symbol, grid, journal }) {
  const header = csvRow([
    'symbol', 'side', 'entry_time_utc', 'exit_time_utc', 'entry_price', 'exit_price', 'quantity',
    'entry_fee_usdt', 'exit_fee_usdt', 'funding_paid_usdt', 'pnl_before_funding_usdt', 'pnl_usdt', 'reason',
  ]);
  const rows = journal.map(trade => {
    const exitFeeRate = trade.reason === 'grid' ? grid.makerFee : grid.takerFee;
    return csvRow([
      symbol, trade.side === 1 ? 'long' : 'short', iso(trade.entryTime), iso(trade.exitTime),
      trade.entry, trade.exit, trade.quantity, trade.entryFee, trade.exit * trade.quantity * exitFeeRate,
      trade.fundingPaid, trade.netBeforeFunding, trade.pnl, trade.reason,
    ]);
  });
  return [header, ...rows, ''].join('\r\n');
}
