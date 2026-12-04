import test from 'node:test';
import assert from 'node:assert/strict';
import { planFuturesGrid, replayFuturesGrid } from '../trading/futures-grid.mjs';

const symbol = 'TESTUSDT';
const instrument = { symbol, status: 'Trading', contractType: 'LinearPerpetual', quoteCoin: 'USDT',
  priceFilter: { tickSize: '0.1', minPrice: '0.1', maxPrice: '1000' },
  lotSizeFilter: { qtyStep: '0.01', minOrderQty: '0.01', minNotionalValue: '5', maxOrderQty: '10000' },
  leverageFilter: { minLeverage: '1', maxLeverage: '10', leverageStep: '0.01' } };
const config = { lower: 90, upper: 110, steps: 4, balance: 50, leverage: 3,
  spacing: 'arithmetic', direction: 'long', maintenanceRate: 0.05, stopLoss: 0.5 };
function history(bars, { start = 300000, marks = bars, funding = [] } = {}) {
  const rows = bars.map((bar, i) => [start + i * 300000, ...bar, 100]);
  return { source: 'Bybit Linear', symbol, interval: '5m', start, end: start + rows.length * 300000,
    fundingIntervalMinutes: 480, rows, markPriceRows: marks.map((bar, i) => [rows[i][0], ...bar]), fundingEvents: funding };
}

test('grid honors tick, quantity, fee and minimum notional constraints', () => {
  const grid = planFuturesGrid(config, instrument);
  assert.deepEqual(grid.levels, [90, 95, 100, 105, 110]);
  assert(grid.qty * 110 * grid.marginRate * 4 <= grid.budget);
  assert.throws(() => planFuturesGrid({ ...config, balance: 1 }, instrument), /минимум/);
  assert.throws(() => planFuturesGrid({ ...config, lower: 100, upper: 100.3 }, instrument), /Шаг цены/);
  assert.throws(() => planFuturesGrid({ ...config, makerFee: 0.03 }, instrument), /комиссию/);
  const geometric = planFuturesGrid({ ...config, spacing: 'geometric' }, instrument);
  assert.notDeepEqual(geometric.levels, grid.levels);
});

test('open levels wait until the next candle to close, and debit funding once', () => {
  const start = 28200000;
  const rows = [[103, 104, 102, 103], [103, 106, 99, 102], [102, 106, 101, 105]];
  const funding = [{ time: 28800000, rate: 0.001, symbol, markPrice: 102 }];
  const output = replayFuturesGrid(config, instrument, history(rows, { start, funding }));
  assert.equal(output.entries, 1);
  assert.equal(output.cycles, 1);
  assert.equal(output.journal[0].entryTime, 28500000);
  assert.equal(output.journal[0].exitTime, 28800000);
  assert.equal(output.fundingPaid, output.grid.qty * 102 * 0.001);
  assert(Math.abs(output.accountPnl - (output.gridPnl - output.fundingPaid)) < 1e-10);
});

test('Mark Price has priority over favorable fills in an ambiguous liquidation bar', () => {
  const bars = [[103, 104, 102, 103], [103, 104, 99, 101], [101, 108, 99, 106]];
  const marks = [...bars.slice(0, 2), [101, 108, 1, 106]];
  const output = replayFuturesGrid({ ...config, leverage: 10 }, instrument, history(bars, { marks }));
  assert.equal(output.stopped, 'liquidation_model');
  assert.equal(output.cycles, 0);
  assert.equal(output.openPositions.length, 0);
  assert.equal(output.journal[0].reason, 'liquidation_model');
});

test('short and Neutral remain one-way and new entries pause outside the corridor', () => {
  const bars = [[97, 98, 96, 97], [97, 101, 94, 98], [98, 99, 94, 96]];
  for (const direction of ['short', 'neutral']) {
    const output = replayFuturesGrid({ ...config, direction }, instrument, history(bars));
    assert.equal(output.entries, 1);
    assert.equal(output.cycles, 1);
    assert.equal(output.journal[0].side, -1);
  }
  const gap = history([[103, 104, 102, 103], [89, 106, 88, 102]]);
  assert.equal(replayFuturesGrid(config, instrument, gap).entries, 0);
});
