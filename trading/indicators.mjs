import { ema, rsiSeries, technical } from './analytics.mjs';

function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function bollingerBands(closes) {
  if (closes.length < 20) return null;
  const window = closes.slice(-20);
  const middle = mean(window);
  const deviation = Math.sqrt(mean(window.map(close => (close - middle) ** 2)));
  return { lower: middle - 2 * deviation, middle, upper: middle + 2 * deviation };
}

function stochasticRsi(closes) {
  const values = rsiSeries(closes).slice(14);
  if (values.length < 14) return null;

  const raw = [];
  for (let i = 13; i < values.length; i++) {
    const window = values.slice(i - 13, i + 1);
    const low = Math.min(...window);
    const high = Math.max(...window);
    raw.push(high === low ? 0 : (100 * (values[i] - low)) / (high - low));
  }
  const smoothed = [];
  for (let i = 2; i < raw.length; i++) {
    smoothed.push(mean(raw.slice(i - 2, i + 1)));
  }
  return {
    raw: raw.at(-1),
    k: smoothed.at(-1) ?? null,
    d: smoothed.length >= 3 ? mean(smoothed.slice(-3)) : null,
  };
}

function volumeIndicators(rows, anchorTime) {
  let weightedPrice = 0;
  let volume = 0;
  let obv = rows.length ? 0 : null;
  for (let i = 0; i < rows.length; i++) {
    const [time, , high, low, close, candleVolume] = rows[i];
    if (time >= anchorTime) {
      weightedPrice += ((high + low + close) / 3) * candleVolume;
      volume += candleVolume;
    }
    if (i > 0) obv += Math.sign(close - rows[i - 1][4]) * candleVolume;
  }
  return { anchoredVwap: volume > 0 ? weightedPrice / volume : null, obv };
}

function supertrend10(rows) {
  const period = 10;
  const multiplier = 3;
  if (rows.length < period) return null;

  let atr = 0;
  let upper;
  let lower;
  let direction = 'bearish';
  for (let i = 0; i < rows.length; i++) {
    const [, , high, low, close] = rows[i];
    const previousClose = rows[i - 1]?.[4];
    const range = i === 0
      ? high - low
      : Math.max(high - low, Math.abs(high - previousClose), Math.abs(low - previousClose));
    atr = i < period ? atr + range / period : (atr * (period - 1) + range) / period;
    if (i < period - 1) continue;

    const midpoint = (high + low) / 2;
    const basicUpper = midpoint + multiplier * atr;
    const basicLower = midpoint - multiplier * atr;
    if (upper === undefined || basicUpper < upper || previousClose > upper) upper = basicUpper;
    if (lower === undefined || basicLower > lower || previousClose < lower) lower = basicLower;
    if (i === period - 1) continue;

    if (direction === 'bearish' && close > upper) direction = 'bullish';
    else if (direction === 'bullish' && close < lower) direction = 'bearish';
  }
  return { value: direction === 'bullish' ? lower : upper, direction };
}

function rangeMidpoint(rows, period, end) {
  if (end < period) return null;

  let high = -Infinity;
  let low = Infinity;
  for (let i = end - period; i < end; i++) {
    high = Math.max(high, rows[i][2]);
    low = Math.min(low, rows[i][3]);
  }
  return (high + low) / 2;
}

function ichimokuCloud(rows) {
  const end = rows.length;
  const displacement = 26;
  if (end < 9) return null;

  // Today's cloud was computed 26 candles ago. Today's Chikou is plotted at that same past candle.
  const cloudEnd = end - displacement;
  const cloudTenkan = rangeMidpoint(rows, 9, cloudEnd);
  const cloudKijun = rangeMidpoint(rows, 26, cloudEnd);
  return {
    tenkan: rangeMidpoint(rows, 9, end),
    kijun: rangeMidpoint(rows, 26, end),
    spanA: cloudKijun === null ? null : (cloudTenkan + cloudKijun) / 2,
    spanB: rangeMidpoint(rows, 52, cloudEnd),
    chikou: cloudEnd > 0 ? { time: rows[cloudEnd - 1][0], value: rows[end - 1][4] } : null,
  };
}

function kdj9(rows) {
  if (rows.length < 9) return null;
  let k = 50;
  let d = 50;
  for (let i = 8; i < rows.length; i++) {
    const window = rows.slice(i - 8, i + 1);
    const low = Math.min(...window.map(row => row[3]));
    const high = Math.max(...window.map(row => row[2]));
    const raw = high === low ? 50 : 100 * (rows[i][4] - low) / (high - low);
    k = (2 * k + raw) / 3;
    d = (2 * d + k) / 3;
  }
  return { k, d, j: 3 * k - 2 * d };
}

export function extendedIndicators(rows, anchorTime = rows[0]?.[0]) {
  const closes = rows.map(row => row[4]);
  const bollinger20 = bollingerBands(closes);
  const {m, signal} = technical(rows);
  return {
    ema9: ema(closes, 9).at(-1) ?? null,
    ema100: ema(closes, 100).at(-1) ?? null,
    ema200: ema(closes, 200).at(-1) ?? null,
    sma20: bollinger20?.middle ?? null,
    bollinger20,
    macd: Number.isFinite(m) ? { line: m, signal: signal ?? null,
      histogram: Number.isFinite(signal) ? m - signal : null } : null,
    kdj: kdj9(rows),
    rsi6: rsiSeries(closes, 6).at(-1) ?? null,
    rsi12: rsiSeries(closes, 12).at(-1) ?? null,
    rsi24: rsiSeries(closes, 24).at(-1) ?? null,
    stochRsi14: stochasticRsi(closes),
    ...volumeIndicators(rows, anchorTime),
    supertrend: supertrend10(rows),
    ichimoku: ichimokuCloud(rows),
  };
}
