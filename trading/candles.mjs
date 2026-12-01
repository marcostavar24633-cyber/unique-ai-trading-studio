export function validateHistory(rows) {
  let previous = -1;
  for (const row of rows) {
    const [time, open, high, low, close, volume] = row;
    if (row.length !== 6 || !row.every(Number.isFinite) || !Number.isSafeInteger(time) ||
      time <= previous || low <= 0 || volume < 0 ||
      low > Math.min(open, close) || high < Math.max(open, close)) {
      throw new RangeError('Некорректные или неупорядоченные свечи');
    }
    previous = time;
  }
}

// Bybit returns newest-first rows and includes turnover after base volume.
export function normalizeBybitCandles(list) {
  const rows = list.map(raw => {
    if (!Array.isArray(raw) || raw.length < 6) throw new RangeError('Неполная свеча Bybit');
    return raw.slice(0, 6).map(value =>
      typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN);
  });
  rows.reverse();
  validateHistory(rows);
  return rows;
}

export function closedAt(rows, duration, cutoff) {
  return rows.filter(([time]) => time + duration <= cutoff);
}
