import test from 'node:test';
import assert from 'node:assert/strict';
import { ema, rsi, technical, divergences } from '../trading/analytics.mjs';

test('EMA seed, RSI bounds and ATR on a rising series', () => {
  assert.deepEqual(ema([1, 2, 3, 4], 3), [2, 3]);
  assert.equal(rsi(Array(15).fill(10)), 50);
  assert.equal(rsi(Array.from({ length: 15 }, (_, i) => i)), 100);
  assert.equal(rsi(Array(14).fill(10)), null);
  const rows = Array.from({ length: 60 }, (_, i) => [i, 100+i, 102+i, 99+i, 101+i, 10]);
  assert.equal(technical(rows).atr, 3);
});

test('appending candles cannot change previously confirmed divergences', () => {
  const rows = Array.from({ length: 150 }, (_, i) => {
    const price = 100 + 10 * Math.sin(i / 3) + i / 10;
    return [i, price, price+1, price-1, price, 10];
  });
  assert.deepEqual(divergences(rows.slice(0, 100)).signals,
    divergences(rows).signals.filter(signal => signal.confirmed < 100));
});
