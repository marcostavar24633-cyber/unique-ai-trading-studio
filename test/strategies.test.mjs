import test from 'node:test';
import assert from 'node:assert/strict';
import { setupTrade } from '../trading/strategies.mjs';

test('breakout requires a closed candle above the prior range', () => {
  const rows = Array.from({ length: 60 }, (_, i) => [i, 100+i, 102+i, 99+i, 101+i, 10]);
  assert.equal(setupTrade(rows), null);
  rows.at(-1)[4] += 1;
  const signal = setupTrade(rows);
  assert.equal(signal.price, 161);
  assert.equal(signal.target, signal.price + 2 * signal.risk);
  assert.equal(setupTrade(rows.slice(0, 49)), null);
});

test('pullback waits for the price to cross back above EMA 20', () => {
  const rows = Array.from({ length: 60 }, (_, i) => [i, 100+i, 102+i, 99+i, 101+i, 10]);
  assert.equal(setupTrade(rows, 'pullback'), null);
  rows[58] = [58, 158, 160, 143, 145, 10];
  assert.ok(setupTrade(rows, 'pullback'));
});
