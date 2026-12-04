import test from 'node:test';
import assert from 'node:assert/strict';
import { extendedIndicators } from '../trading/indicators.mjs';
import { technical } from '../trading/analytics.mjs';

function candles(prices) {
  return prices.map((price, i) => [i, price, price + 1, price - 1, price, 2]);
}

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} ≠ ${expected}`);
}

test('MACD aligns EMA seeds and warms up its signal after nine MACD values', () => {
  const flat = candles(Array(33).fill(100));
  assert.equal(extendedIndicators(flat.slice(0, 25)).macd, null);
  assert.deepEqual(extendedIndicators(flat.slice(0, 26)).macd, { line: 0, signal: null, histogram: null });
  assert.equal(technical(flat).signal, undefined);
  const rows = candles([...Array(33).fill(100), 110]);
  const expectedLine = 10 * (2 / 13 - 2 / 27);
  const result = extendedIndicators(rows).macd;
  near(result.line, expectedLine);
  near(result.signal, expectedLine / 9);
  near(result.histogram, expectedLine * 8 / 9);
  assert.equal(technical(rows).m, result.line);
  assert.equal(technical(rows).signal, result.signal);
});

test('KDJ starts at the ninth candle and recomputes from its smoothing seed', () => {
  const rows = candles(Array.from({ length: 10 }, (_, index) => 100 + index));
  assert.equal(extendedIndicators(rows.slice(0, 8)).kdj, null);
  const first = extendedIndicators(rows.slice(0, 9)).kdj;
  near(first.k, 190 / 3);
  near(first.d, 490 / 9);
  near(first.j, 730 / 9);
  const second = extendedIndicators(rows).kdj;
  near(second.k, 650 / 9);
  near(second.d, 1630 / 27);
  near(second.j, 2590 / 27);
});

test('RSI periods warm up independently and handle flat and directional markets', () => {
  for (const [period, field] of [[6, 'rsi6'], [12, 'rsi12'], [24, 'rsi24']]) {
    assert.equal(extendedIndicators(candles(Array(period).fill(100)))[field], null);
    assert.equal(extendedIndicators(candles(Array(period + 1).fill(100)))[field], 50);
    assert.equal(extendedIndicators(candles(Array.from({ length: period + 1 }, (_, index) => 100 + index)))[field], 100);
    assert.equal(extendedIndicators(candles(Array.from({ length: period + 1 }, (_, index) => 100 - index)))[field], 0);
  }
});

test('moving averages, population Bollinger deviation and OBV on a linear series', () => {
  const rows = candles(Array.from({ length: 220 }, (_, i) => i + 1));
  const result = extendedIndicators(rows);
  assert.equal(result.ema9, 216);
  assert.equal(result.ema100, 170.5);
  assert.equal(result.ema200, 120.5);
  assert.equal(result.sma20, 210.5);
  assert.equal(result.bollinger20.middle, 210.5);
  near(result.bollinger20.lower, 210.5 - Math.sqrt(133));
  near(result.bollinger20.upper, 210.5 + Math.sqrt(133));
  assert.equal(result.obv, 438);
});

test('anchored VWAP weights typical prices and OBV handles flat and falling closes', () => {
  const rows = [
    [10, 10, 11, 9, 10, 100],
    [20, 11, 16, 11, 12, 2],
    [30, 12, 13, 11, 12, 10],
    [40, 12, 14, 8, 11, 4],
  ];
  near(extendedIndicators(rows, 20).anchoredVwap, 190 / 16);
  near(extendedIndicators(rows, 21).anchoredVwap, 164 / 14);
  near(extendedIndicators(rows).anchoredVwap, 1190 / 116);
  assert.equal(extendedIndicators(rows, 20).obv, -2);
  assert.equal(extendedIndicators(rows, 41).anchoredVwap, null);
  assert.equal(extendedIndicators([[0, 10, 11, 9, 10, 0]]).anchoredVwap, null);
});

test('Stochastic RSI uses 14 RSI observations and two 3-period smoothings', () => {
  const rows = candles(Array.from({ length: 32 }, (_, i) => 100 + Math.cos(i / 2) * 10));
  assert.equal(extendedIndicators(rows.slice(0, 27)).stochRsi14, null);
  const first = extendedIndicators(rows.slice(0, 28)).stochRsi14;
  near(first.raw, 79.28351760540221);
  assert.equal(first.k, null);
  assert.equal(first.d, null);
  const warmed = extendedIndicators(rows).stochRsi14;
  near(warmed.raw, 17.982568300332506);
  near(warmed.k, 27.34708506550253);
  near(warmed.d, 42.34386151290753);
  assert.deepEqual(extendedIndicators(candles(Array(32).fill(10))).stochRsi14, { raw: 0, k: 0, d: 0 });
});

test('Supertrend follows a rising market and reverses after a price gap', () => {
  const rows = candles(Array.from({ length: 20 }, (_, i) => i + 101));
  assert.equal(extendedIndicators(rows.slice(0, 9)).supertrend, null);
  near(extendedIndicators(rows.slice(0, 10)).supertrend.value, 116);
  assert.equal(extendedIndicators(rows.slice(0, 10)).supertrend.direction, 'bearish');
  assert.deepEqual(extendedIndicators(rows).supertrend, { value: 114, direction: 'bullish' });
  assert.equal(extendedIndicators([...rows, [20, 90, 91, 89, 90, 2]]).supertrend.direction, 'bearish');
});

test('Ichimoku cloud uses the range ending 26 candles before the latest candle', () => {
  const rows = candles(Array.from({ length: 78 }, (_, i) => i + 1));
  assert.equal(extendedIndicators(rows.slice(0, 8)).ichimoku, null);
  assert.equal(extendedIndicators(rows.slice(0, 51)).ichimoku.spanA, null);
  assert.equal(extendedIndicators(rows.slice(0, 77)).ichimoku.spanB, null);
  assert.deepEqual(extendedIndicators(rows).ichimoku, {
    tenkan: 74,
    kijun: 65.5,
    spanA: 43.75,
    spanB: 26.5,
    chikou: { time: 51, value: 78 },
  });
});

test('empty input leaves every indicator unavailable', () => {
  assert.ok(Object.values(extendedIndicators([])).every(value => value === null));
});
