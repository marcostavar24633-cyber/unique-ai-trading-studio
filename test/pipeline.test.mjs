import { validateHistory } from '../trading/candles.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { advance, evaluate, walkForward, compareFixedStrategies } from '../trading/backtest.mjs';
import { createPaper, defaults } from '../trading/paper.mjs';
import { sizeLong } from '../trading/risk.mjs';

const settings = { ...defaults, risk: .01, fee: .005, slippage: .003 };
const signal = { risk: 5 };
const bars = Array.from({ length: 180 }, (_, i) => {
  const close = 200 + i + 10 * Math.sin(i / 5);
  return [i, close, close + 1, close - 1, close, 10];
});

test('sizing respects loss and exposure inclusive of costs', () => {
  const order = sizeLong(10000, 100, 5, settings);
  const netAtStop = order.qty * order.stop * (1 - settings.slippage) * (1 - settings.fee);
  assert.ok(Math.abs(order.cost - netAtStop - 100) < 1e-8);
  const exposure = sizeLong(10000, 100, 5, { ...settings, exposure: .05 });
  assert.ok(Math.abs(exposure.cost - 500) < 1e-8);
  assert.throws(() => createPaper({ ...settings, exposure: 2 }), RangeError);
});

test('a candle touching both levels exits at the stop with fees on both sides', () => {
  const engine = createPaper(settings);
  engine.step([1, 100, 120, 90, 110, 10], signal);
  const [trade] = engine.journal();
  assert.equal(trade.reason, 'Стоп');
  assert.ok(Math.abs(trade.pnl + 100) < 1e-8);
  assert.ok(engine.snapshot().fees > 0);
  assert.throws(() => engine.step([1, 100, 120, 90, 110, 10], signal), RangeError);
});

test('gap loss can exceed sizing budget and drawdown blocks new entries', () => {
  const engine = createPaper({ ...settings, drawdown: .009 });
  engine.step([1, 100, 101, 99, 100, 10], signal);
  engine.step([2, 80, 85, 75, 80, 10], null);
  engine.step([3, 100, 101, 99, 100, 10], signal);
  assert.equal(engine.journal()[0].reason, 'Стоп с гэпом');
  assert.ok(engine.journal()[0].pnl < -100);
  assert.equal(engine.snapshot().halted, true);
  assert.equal(engine.snapshot().position, null);
});

test('entry uses the next open and only earlier bars for the signal', () => {
  const rows = Array.from({ length: 52 }, (_, i) => [i, 100+i, 102+i, 99+i, 101+i, 10]);
  rows[50][4] += 1;
  rows[51] = [51, 153, 154, 152, 153, 10];
  const engine = createPaper(settings);
  advance(engine, rows, 50, 'base');
  assert.equal(engine.snapshot().position, null);
  advance(engine, rows, 51, 'base');
  assert.equal(engine.snapshot().position.entryTime, 51);
  assert.equal(engine.snapshot().position.entry, 153 * (1 + settings.slippage));
});

test('modifying the holdout cannot affect selection and stats on the training period', () => {
  const first = evaluate(bars, settings);
  const changed = bars.map((row, i) => i < first.split ? row :
    row.map((value, column) => column > 0 && column < 5 ? value * .8 : value));
  const second = evaluate(changed, settings);
  assert.ok(first.winner);
  assert.notDeepEqual(first.control, second.control);
  assert.deepEqual(first.training, second.training);
  assert.equal(first.winner, second.winner);
  assert.throws(() => validateHistory([bars[0], bars[0]]), RangeError);
  assert.throws(() => evaluate(bars.slice(0, 99), settings), RangeError);
});

test('restoring an open position preserves subsequent fills and drawdown state', () => {
  const first = createPaper(settings);
  first.step([1, 100, 101, 99, 100, 10], signal);
  const checkpoint = JSON.parse(JSON.stringify(first.save()));
  const restored = createPaper(settings, checkpoint);
  assert.deepEqual(restored.snapshot(), first.snapshot());
  assert.throws(() => restored.step([1, 100, 101, 99, 100, 10], signal), RangeError);
  for (const engine of [first, restored]) engine.step([2, 80, 85, 75, 80, 10], null);
  assert.deepEqual(restored.save(), first.save());
  assert.throws(() => createPaper(settings, { ...checkpoint, cash: -1 }), RangeError);
});

test('a session closed before its first candle can be restored', () => {
  const original = createPaper(settings);
  original.finish();
  assert.deepEqual(createPaper(settings, JSON.parse(JSON.stringify(original.save()))).snapshot(),
    original.snapshot());
});

test('walk-forward uses non-overlapping control windows and excludes future candles from selection', () => {
  const baseline = walkForward(bars, settings);
  assert.equal(baseline.length, 3);
  assert.equal(baseline[0].trainStart, 50);
  assert.equal(baseline[2].end, bars.length);
  for (const [index, window] of baseline.entries()) {
    if (index > 0) assert.equal(baseline[index - 1].end, window.start);
    const modified = bars.map((row, i) => i < window.start ? row :
      row.map((value, column) => column > 0 && column < 5 ? value * .8 : value));
    const rerun = walkForward(modified, settings);
    assert.deepEqual(rerun.slice(0, index), baseline.slice(0, index));
    assert.equal(rerun[index].winner, window.winner);
  }
  assert.throws(() => walkForward(bars.slice(0, 149), settings), RangeError);
});


test('NO TRADE blocks a known entry but still processes the candle', () => {
  const rows = Array.from({ length: 52 }, (_, i) => [i, 100+i, 102+i, 99+i, 101+i, 10]);
  rows[50][4] += 1;
  rows[51] = [51, 153, 154, 152, 153, 10];
  const blocked = createPaper(settings), control = createPaper(settings);
  assert.equal(advance(blocked, rows, 51, 'base', {allowEntry:false}), 'marketDataBlocked');
  assert.equal(advance(control, rows, 51, 'base'), 'entered');
  const halted = createPaper(settings);
  halted.setKillSwitch(true);
  assert.equal(advance(halted, rows, 51, 'base'), 'accountBlocked');
  assert.equal(advance(createPaper(settings), rows, 49, 'base'), 'noSignal');
  const rejected = createPaper(settings, undefined, {approveEntry: () => false});
  assert.equal(advance(rejected, rows, 51, 'base'), 'approvalRejected');
  assert.equal(advance(createPaper({...settings,slippage:.05}), rows, 51, 'base'), 'invalidOrder');
  assert.equal(blocked.snapshot().position, null);
  assert.equal(blocked.snapshot().trades, 0);
  assert.equal(blocked.save().lastTime, 51);
  assert.ok(control.snapshot().position);
});

test('NO TRADE still executes protective stop and target exits', () => {
  for (const exitKind of ['stop','target']) {
    const engine = createPaper(settings);
    engine.step([1, 100, 101, 99, 100, 10], signal);
    const pos = engine.snapshot().position;
    assert.ok(pos);
    const row = exitKind === 'stop' ? [2, 100, 101, pos.stop-1, pos.stop, 10] : [2, 100, pos.target+1, 99, pos.target, 10];
    advance(engine, [row], 0, 'base', {allowEntry:false});
    assert.equal(engine.snapshot().position, null);
    assert.equal(engine.journal().length, 1);
    assert.equal(engine.journal()[0].reason, exitKind === 'stop' ? 'Стоп' : 'Цель');
  }
});

test('fixed comparison evaluates eight strategies on identical independent windows', () => {
  const results = compareFixedStrategies(bars, settings);
  assert.equal(results.length, 8);
  assert.equal(new Set(results.map(r=>r.strategy)).size, 8);
  for (const result of results) {
    assert.deepEqual(result.windows.map(w=>[w.start,w.end]), [[102,128],[128,154],[154,180]]);
    for (const w of result.windows) {
      assert.ok(Number.isFinite(w.equity));
      assert.ok(w.metrics);
    }
  }
  const changed = bars.map((r,i)=>i<154?r:r.map((v,j)=>j>0&&j<5?v*.8:v));
  const rerun = compareFixedStrategies(changed, settings);
  assert.deepEqual(rerun.map(r=>r.windows.slice(0,2)),results.map(r=>r.windows.slice(0,2)));
  assert.throws(()=>compareFixedStrategies(bars.slice(0,149),settings),RangeError);
  let evaluated = 0;
  const filtered = compareFixedStrategies(bars, settings, { approveEntry() { evaluated++; return false; } });
  assert.ok(evaluated > 0);
  assert.deepEqual(filtered.map(r=>r.windows.map(w=>[w.start,w.end])), results.map(r=>r.windows.map(w=>[w.start,w.end])));
  assert.ok(filtered.every(r=>r.windows.every(w=>w.trades===0 && w.equity===settings.balance)));
});

test('15-minute Spot signals use closed groups and retain five-minute execution windows', () => {
  const candles = Array.from({ length: 240 }, (_, index) => {
    const open = 100 + 2 * index;
    return [index * 300_000, open, open + 1, open - 1, open + 0.5, 10];
  });
  const [base] = compareFixedStrategies(candles, settings, { signal15m: true, includeJournal: true });
  const [normal] = compareFixedStrategies(candles, settings);
  assert.deepEqual(base.windows.map(w => [w.start, w.end]), normal.windows.map(w => [w.start, w.end]));
  const journal = base.windows.flatMap(w => w.journal);
  assert.ok(journal.length > 0);
  assert.ok(journal.every(trade => trade.entryTime >= 50 * 900_000 && trade.entryTime % 900_000 === 0));
});
