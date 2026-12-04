import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkedPlan } from '../trading/futures-grid-market.mjs';
import { advanceFuturesGrid, planFuturesGrid, replayFuturesGrid, sameFuturesGrid } from '../trading/futures-grid.mjs';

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

test('overlapping batches restored after restart match an uninterrupted funding run', () => {
  const grid = planFuturesGrid(config, instrument);
  const start = 28200000;
  const bars = [[103, 104, 102, 103], [103, 106, 99, 102], [102, 106, 101, 105], [105, 106, 104, 105]];
  const funding = [{ time: 28800000, rate: 0.001, symbol, markPrice: 102 }];
  const first = advanceFuturesGrid(grid, history(bars.slice(0, 2), { start }));
  const saved = JSON.parse(JSON.stringify(first));
  const tail = history(bars.slice(1), { start: start + 300000, funding });
  const result = advanceFuturesGrid(grid, tail, saved);
  assert.deepEqual(result, advanceFuturesGrid(grid, history(bars, { start, funding })));
  assert.deepEqual(advanceFuturesGrid(grid, tail, result), result);
  const gap = history(bars.slice(2), { start: start + 600000, funding });
  assert.throws(() => advanceFuturesGrid(grid, gap, saved), /Пропуск/);
  const revised = structuredClone(tail);
  revised.rows[0][5]++;
  assert.throws(() => advanceFuturesGrid(grid, revised, saved), /расхождение/);
});

test('a live catch-up closes existing lots but cannot enter on missed candles', () => {
  const grid = planFuturesGrid(config, instrument);
  const bars = [[103, 104, 102, 103], [103, 106, 99, 102], [102, 106, 94, 105]];
  const first = advanceFuturesGrid(grid, history(bars.slice(0, 2)));
  const result = advanceFuturesGrid(grid, history(bars.slice(1), { start: 600000 }), first, { entryFrom: 1200000 });
  assert.equal(result.report.entries, 1);
  assert.equal(result.report.cycles, 1);
  assert.equal(result.report.openPositions.length, 0);
});

test('cross-margin wallet collateral supports the position without enlarging the grid budget', () => {
  const bars = [[103, 104, 102, 103], [103, 104, 99, 101], [101, 108, 99, 106]];
  const marks = [...bars.slice(0, 2), [101, 108, 1, 106]];
  const example = history(bars, { marks });
  const base = replayFuturesGrid({ ...config, leverage: 10 }, instrument, example);
  const cross = replayFuturesGrid({ ...config, leverage: 10, walletBalance: 200 }, instrument, example);
  assert.equal(base.grid.qty, cross.grid.qty);
  assert.equal(base.grid.budget, cross.grid.budget);
  assert.equal(base.stopped, 'liquidation_model');
  assert.equal(cross.stopped, 'stop_loss');
  assert.equal(cross.grid.marginMode, 'cross');
  assert.equal(cross.accountPnl, cross.equity - 200);
  assert.throws(() => planFuturesGrid({ ...config, walletBalance: 49 }, instrument), /Некорректные параметры/);
});

test('trailing replaces the far band on a confirmed break and preserves existing exits', () => {
  const trailing = { direction: 'both', min: 85, max: 115 };
  const grid = planFuturesGrid({ ...config, direction: 'short', walletBalance: 100, trailing }, instrument);
  const bars = [[93, 94, 92, 93], [93, 96, 92, 95], [95, 116, 94, 115], [115, 116, 89, 90]];
  const first = advanceFuturesGrid(grid, history(bars.slice(0, 3)));
  assert.deepEqual(first.report.levels, [95, 100, 105, 110, 115]);
  assert.deepEqual(first.report.shifts[0], { time: 900000, direction: 'up', removed: [90, 95], added: [110, 115] });
  assert(first.report.openPositions.some(lot => lot.entry === 95 && lot.target === 90));
  const result = advanceFuturesGrid(grid, history(bars.slice(2), { start: 900000 }), JSON.parse(JSON.stringify(first)));
  assert.deepEqual(result.report.levels, [90, 95, 100, 105, 110]);
  assert.deepEqual(result.report.shifts[1], { time: 1200000, direction: 'down', removed: [110, 115], added: [90, 95] });
  assert(result.report.journal.some(lot => lot.entry === 95 && lot.exit === 90 && lot.reason === 'grid'));
  assert.deepEqual(result, advanceFuturesGrid(grid, history(bars)));
});

test('strong break freezes grid orders, retains the boundary across restart and resumes on a later bar', () => {
  const grid = planFuturesGrid({ ...config, trailing: { direction: 'both', min: 80, max: 125 } }, instrument);
  const bars = [[103, 104, 102, 103], [103, 104, 99, 102], [102, 121, 99, 118],
    [118, 119, 108, 113], [113, 114, 105, 110], [110, 111, 104, 108]];
  const first = advanceFuturesGrid(grid, history(bars.slice(0, 3)));
  assert.deepEqual(first.report.breakoutPause, { direction: 'up', level: 110, pausedAt: 900000 });
  assert.equal(first.report.entries, 1);
  assert.equal(first.report.cycles, 0);
  assert.equal(first.report.shifts.length, 0);
  const restored = advanceFuturesGrid(grid, history(bars.slice(2, 5), { start: 900000 }), JSON.parse(JSON.stringify(first)));
  assert.equal(restored.report.breakoutPause, null);
  assert.equal(restored.report.cycles, 0);
  assert.equal(restored.report.pauseEvents[1].resumedAt, 1500000);
  const next = advanceFuturesGrid(grid, history(bars.slice(4), { start: 1500000 }), restored);
  assert.equal(next.report.cycles, 1);
  assert.equal(next.report.entries, 2);
});

test('downward breakout pauses at the lower level and still permits protective liquidation', () => {
  const grid = planFuturesGrid({ ...config, leverage: 10, trailing: { direction: 'both', min: 75, max: 120 } }, instrument);
  const bars = [[103, 104, 102, 103], [103, 104, 99, 102], [102, 104, 79, 84], [84, 105, 75, 96]];
  const marks = [...bars.slice(0, 3), [84, 105, 1, 96]];
  const paused = advanceFuturesGrid(grid, history(bars.slice(0, 3)));
  assert.deepEqual(paused.report.breakoutPause, { direction: 'down', level: 90, pausedAt: 900000 });
  assert.equal(paused.report.entries, 1);
  const stopped = advanceFuturesGrid(grid, history(bars.slice(2), { start: 900000, marks: marks.slice(2) }), paused);
  assert.equal(stopped.report.stopped, 'liquidation_model');
  assert.equal(stopped.report.openPositions.length, 0);
  assert.equal(stopped.report.cycles, 0);
});

test('exposure cap blocks additional entries while existing grid exits remain available', () => {
  const bars = [[108, 108, 107, 108], [108, 108, 91, 94], [94, 111, 94, 108]];
  const output = replayFuturesGrid({ ...config, maxOpenNotional: 35 }, instrument, history(bars));
  assert.equal(output.entries, 1);
  assert.equal(output.cycles, 1);
  assert.ok(output.exposureBlocks > 0);
  assert.ok(output.maxEntryExposure <= 35);
});

test('impulse pause uses closed data, persists across restart and permits existing exits', () => {
  const grid = planFuturesGrid({ ...config, impulsePause: { range: 0.06, calmBars: 2 } }, instrument);
  const bars = [[103, 104, 102, 103], [103, 107, 99, 104], [104, 106, 101, 105],
    [105, 107, 102, 106], [106, 107, 104, 106]];
  const first = advanceFuturesGrid(grid, history(bars.slice(0, 2)));
  assert.equal(first.report.entries, 1);
  assert.equal(first.report.impulseBarsRemaining, 2);
  const result = advanceFuturesGrid(grid, history(bars.slice(1), { start: 600000 }), JSON.parse(JSON.stringify(first)));
  assert.deepEqual(result, advanceFuturesGrid(grid, history(bars)));
  assert.equal(result.report.impulseCount, 1);
  assert.equal(result.report.impulseBarsRemaining, 0);
  assert.equal(result.report.journal[0].reason, 'grid');
  assert.equal(result.report.journal[0].exitTime, 900000);
  assert.equal(result.report.entries, 2);
});

test('missing liquidity admission blocks fresh entries but keeps exits working', () => {
  const grid = planFuturesGrid({ ...config, liquidityCheck: true }, instrument);
  const bars = [[103, 104, 102, 103], [103, 104, 99, 102], [102, 106, 94, 105]];
  const output = advanceFuturesGrid(grid, history(bars), null, { entryAdmitted: time => time === 600000 });
  assert.equal(output.report.entries, 1);
  assert.equal(output.report.liquidityBlockedBars, 1);
  assert.equal(output.report.cycles, 1);
});

test('limit execution can require a price penetration margin in either direction', () => {
  const long = [[103, 104, 102, 103], [103, 105, 99.95, 102], [102, 105.05, 99, 104], [104, 106, 101, 105]];
  const base = replayFuturesGrid(config, instrument, history(long));
  const result = replayFuturesGrid({ ...config, fillThroughBps: 10 }, instrument, history(long));
  assert.equal(base.journal[0].entryTime, 600000);
  assert.equal(base.journal[0].exitTime, 900000);
  assert.equal(result.journal[0].entryTime, 900000);
  assert.equal(result.journal[0].exitTime, 1200000);
  assert.equal(result.journal[0].entry, 100);
  assert.equal(result.journal[0].exit, 105);

  const short = [[97, 98, 96, 97], [97, 100.05, 94, 98], [98, 101, 94.95, 96], [96, 99, 94, 95]];
  const output = replayFuturesGrid({ ...config, direction: 'short', fillThroughBps: 10 }, instrument, history(short));
  assert.equal(output.journal[0].entryTime, 900000);
  assert.equal(output.journal[0].exitTime, 1200000);
  assert.equal(output.journal[0].entry, 100);
  assert.equal(output.journal[0].exit, 95);
});

test('a bounded replay can close residual lots at the last trade close with fees and slippage', () => {
  const snapshot = history([[103, 104, 102, 103], [103, 104, 99, 102]]);
  const open = replayFuturesGrid(config, instrument, snapshot);
  const closed = replayFuturesGrid(config, instrument, snapshot, { closeAtEnd: true });
  assert.equal(open.openPositions.length, 1);
  assert.equal(closed.openPositions.length, 0);
  assert.equal(closed.journal[0].reason, 'window_close');
  assert.equal(closed.journal[0].exitTime, snapshot.end);
  assert.equal(closed.journal[0].exit, 102 * (1 - closed.grid.slippage));
  assert(closed.accountPnl < open.accountPnl);
  assert.equal(closed.gridPnl, 0);
});

test('a carried account peak closes a position before refilling the grid', () => {
  const snapshot = history([[103, 104, 102, 103], [103, 104, 99, 102],
    [102, 104, 94, 100], [100, 107, 99, 106]]);
  const plain = replayFuturesGrid(config, instrument, snapshot);
  const stopped = replayFuturesGrid(config, instrument, snapshot, {
    accountGuard: { peak: 54.5, limit: 0.1 },
  });
  assert.equal(plain.stopped, null);
  assert.equal(stopped.stopped, 'account_drawdown');
  assert.equal(stopped.stoppedAt, snapshot.rows[2][0]);
  assert.equal(stopped.entries, 1);
  assert.equal(stopped.openPositions.length, 0);
  assert.equal(stopped.journal[0].reason, 'account_drawdown');
  assert.equal(stopped.journal[0].exit, 94 * (1 - stopped.grid.slippage));
});

test('replay can report intrabar equity extremes without changing fills', () => {
  const snapshot = history([[103, 104, 102, 103], [103, 104, 99, 102]]);
  const plain = replayFuturesGrid(config, instrument, snapshot);
  const { minEquity, peakEquity, ...report } = replayFuturesGrid(config, instrument, snapshot,
    { trackEquityExtremes: true });
  const lot = plain.openPositions[0];
  assert.deepEqual(report, plain);
  assert.equal(minEquity, plain.cash + plain.grid.qty * (99 - lot.entry));
  assert.equal(peakEquity, plain.equity);
  assert(minEquity < plain.grid.walletBalance);
});

test('grid comparison accepts legacy defaults but rejects reordered levels', () => {
  const grid = planFuturesGrid(config, instrument);
  const legacy = { ...grid };
  for (const key of ['breakoutPauseSteps', 'maxOpenNotional', 'impulsePause', 'liquidityCheck', 'fillThroughBps']) {
    delete legacy[key];
  }
  assert(sameFuturesGrid(legacy, grid));
  assert(!sameFuturesGrid({ ...grid, levels: [...grid.levels].reverse() }, grid));
});

test('paper-step requires liquidity admission for entries and still closes saved positions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'grid-paper-step-'));
  try {
    const cli = fileURLToPath(new URL('../scripts/futures-grid.mjs', import.meta.url));
    const configPath = join(dir, 'config.json');
    const snapshotPath = join(dir, 'snapshot.json');
    const statePath = join(dir, 'state.json');
    const options = { ...config, liquidityCheck: true, impulsePause: { range: 0.1, calmBars: 2 } };
    const bars = [[103, 104, 102, 103], [103, 104, 99, 102], [102, 106, 94, 105]];
    const snapshot = { instrument, history: history(bars),
      risk: { symbol, isLowestRisk: 1, maintenanceMargin: '0.05', maxLeverage: '10', riskLimitValue: '10000' } };
    writeFileSync(configPath, JSON.stringify(options));
    const args = [cli, 'paper-step', configPath, snapshotPath, statePath];
    const step = () => JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8' }));

    writeFileSync(snapshotPath, JSON.stringify({ ...snapshot, history: { ...snapshot.history, symbol: 'OTHERUSDT' } }));
    const wrongSymbol = spawnSync(process.execPath, [cli, 'plan', configPath, snapshotPath], { encoding: 'utf8' });
    assert.equal(wrongSymbol.status, 1);
    assert.match(wrongSymbol.stderr, /другому инструменту/);

    writeFileSync(snapshotPath, JSON.stringify(snapshot));
    const initial = step();
    assert.equal(initial.entries, 0);
    assert.equal(initial.liquidityBlockedBars, 2);

    const { grid } = checkedPlan(options, snapshot);
    const state = advanceFuturesGrid(grid, history(bars.slice(0, 2)), null, { entryAdmitted: () => true });
    const sha256 = createHash('sha256').update(JSON.stringify(state)).digest('hex');
    writeFileSync(statePath, JSON.stringify({ version: 1, state, sha256 }));
    writeFileSync(configPath, JSON.stringify({ ...options, impulsePause: { calmBars: 2, range: 0.1 } }));
    const auditArgs = [cli, 'paper-status', statePath, '--audit'];
    const audit = () => JSON.parse(execFileSync(process.execPath, auditArgs, { encoding: 'utf8' }));
    const openAudit = audit();
    assert.equal(openAudit.ok, true);
    assert.equal(openAudit.openPositions, 1);
    assert.equal(openAudit.totals.margin, state.report.margin);
    assert(Math.abs(openAudit.totals.unrealizedPnl - state.report.unrealizedPnl) < 1e-8);
    const resumed = step();
    assert.equal(resumed.entries, 1);
    assert.equal(resumed.liquidityBlockedBars, 1);
    assert.equal(resumed.cycles, 1);
    assert.equal(resumed.openPositions.length, 0);
    assert.deepEqual(step(), resumed);
    const closedAudit = audit();
    assert.equal(closedAudit.ok, true);
    assert.equal(closedAudit.closedTrades, 1);
    assert.equal(closedAudit.openPositions, 0);
    const savedBeforeExport = readFileSync(statePath);
    const csv = execFileSync(process.execPath, [cli, 'paper-status', statePath, '--trades-csv'], { encoding: 'utf8' });
    const [header, row, end] = csv.split('\r\n');
    const trade = resumed.journal[0];
    const fields = Object.fromEntries(header.split(',').map((name, i) => [name, row.split(',')[i]]));
    assert.equal(end, '');
    assert.equal(fields.symbol, symbol);
    assert.equal(fields.side, 'long');
    assert.equal(fields.exit_time_utc, new Date(trade.exitTime).toISOString());
    assert.equal(Number(fields.pnl_usdt), trade.pnl);
    assert.equal(Number(fields.entry_fee_usdt), trade.entryFee);
    assert.equal(Number(fields.exit_fee_usdt), trade.exit * trade.quantity * resumed.grid.makerFee);
    assert.equal(Number(fields.funding_paid_usdt), trade.fundingPaid);
    assert.equal(fields.reason, 'grid');
    assert.deepEqual(readFileSync(statePath), savedBeforeExport);
    const status = (now, ...flags) => JSON.parse(execFileSync(process.execPath, [
      '--import', 'data:text/javascript,Date.now=()=>'+now, cli, 'paper-status', statePath, ...flags,
    ], { encoding: 'utf8' }));
    assert.deepEqual(status(1_215_000), resumed);
    const current = status(1_215_000, '--summary');
    assert.equal(current.state, 'current');
    assert.equal(current.cursor, 900_000);
    assert.equal(current.expectedCursor, 900_000);
    assert.equal(current.pendingCandles, 0);
    assert.equal(current.liquidityBlockedBars, 1);
    assert.equal(current.openPositions, 0);
    assert.equal(status(1_514_999, '--summary').pendingCandles, 0);
    const behind = status(1_515_000, '--summary');
    assert.equal(behind.state, 'behind');
    assert.equal(behind.pendingCandles, 1);

    const saved = readFileSync(statePath);
    writeFileSync(configPath, JSON.stringify({ ...options, impulsePause: { calmBars: 3, range: 0.1 } }));
    const changed = spawnSync(process.execPath, args, { encoding: 'utf8' });
    assert.equal(changed.status, 1);
    assert.match(changed.stderr, /Параметры сетки или интервал изменились/);
    assert.deepEqual(readFileSync(statePath), saved);

    const edited = JSON.parse(saved);
    edited.state.report.cash += 1;
    edited.sha256 = createHash('sha256').update(JSON.stringify(edited.state)).digest('hex');
    writeFileSync(statePath, JSON.stringify(edited));
    const mismatch = spawnSync(process.execPath, auditArgs, { encoding: 'utf8' });
    assert.equal(mismatch.status, 1);
    assert.deepEqual(JSON.parse(mismatch.stdout).mismatches.map(row => row.field), ['cash']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
