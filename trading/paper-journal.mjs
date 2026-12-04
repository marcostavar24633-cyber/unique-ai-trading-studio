function csvCell(value) {
  if (typeof value !== 'string') return String(value);
  const text = /^[\t\r\n]|^\s*[=+\-@]/.test(value) ? "'" + value : value;
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export function paperJournalCsv(symbol, journal) {
  const iso = time => new Date(time).toISOString();
  const header = 'symbol,side,entry_time_utc,exit_time_utc,entry_price,exit_price,quantity,pnl_usdt,reason';
  const rows = journal.map(trade => [symbol, trade.side ?? 'long', iso(trade.entryTime), iso(trade.exitTime),
    trade.entry, trade.exitPrice, trade.qty, trade.pnl, trade.reason].map(csvCell).join(','));
  return [header, ...rows, ''].join('\r\n');
}
