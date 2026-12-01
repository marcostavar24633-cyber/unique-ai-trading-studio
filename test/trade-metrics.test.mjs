import test from 'node:test';
import assert from 'node:assert/strict';
import { tradeMetrics } from '../trading/trade-metrics.mjs';
import { createPaper } from '../trading/paper.mjs';

const metrics = values => tradeMetrics(values.map(pnl => ({ pnl })));

test('net metrics and streaks include breakeven trades in the denominator', () => {
  assert.deepEqual(metrics([10, -2, -3, 0, -1, 8]), {
    netProfit: 12, winRate: 2 / 6, expectancy: 2, averageWin: 9,
    averageLoss: -2, profitFactor: 3, longestLossStreak: 2,
  });
});

test('missing samples and zero denominators produce explicit nulls', () => {
  assert.equal(metrics([]).winRate, null);
  assert.equal(metrics([]).expectancy, null);
  assert.equal(metrics([5]).profitFactor, null);
  assert.equal(metrics([-2]).profitFactor, 0);
  assert.equal(metrics([0]).winRate, 0);
});

test('net P/L reconciles with the closed virtual account after costs', () => {
  const account = createPaper();
  account.step([1, 100, 101, 99, 100, 10], { risk: 5 });
  account.finish();
  const stats = tradeMetrics(account.journal());
  assert.ok(account.snapshot().fees > 0);
  assert.ok(Math.abs(stats.netProfit - (account.snapshot().equity - 10000)) < 1e-8);
});
