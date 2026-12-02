import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDirectionModel } from '../trading/direction-research.mjs';

const duration = 60_000;
const options = { duration, cutoff: 100 * duration, trainBars: 75 };
const history = Array.from({ length: 100 }, (_, i) => {
  const close = 100 + Math.sin(i / 2);
  return [i * duration, 100, Math.max(100, close), Math.min(100, close), close, 1];
});

test('holdout candles cannot influence the fit or their own entry scores', () => {
  const baseline = evaluateDirectionModel(history, options);
  const changed = structuredClone(history);
  changed[75] = [75 * duration, 100, 120, 99, 120, 1];
  const result = evaluateDirectionModel(changed, options);
  for (const field of ['means', 'scales', 'weights']) assert.deepEqual(result[field], baseline[field]);
  assert.equal(result.control[0].score, baseline.control[0].score);
  assert.notEqual(result.control[0].netReturn, baseline.control[0].netReturn);
  assert.equal(result.controlStart, 75 * duration);
});

test('benchmark includes fees and slippage for every one-bar round trip', () => {
  const flat = history.map(([time]) => [time, 100, 100, 100, 100, 1]);
  const result = evaluateDirectionModel(flat, options);
  const factor = (1 - 0.0005) * (1 - 0.001) / ((1 + 0.0005) * (1 + 0.001));
  assert.equal(result.baseline.closedTrades, 25);
  assert.ok(Math.abs(result.baseline.returnFraction - (factor ** 25 - 1)) < 1e-12);
  assert.deepEqual(result.model, { closedTrades: 0, returnFraction: 0 });
  assert.deepEqual(result.cash, result.model);
  assert.deepEqual(result.selection, { frequency: 0, profitableFraction: null, returnVsCash: 0 });
  assert.throws(() => evaluateDirectionModel(history.slice(0, -1), options), RangeError);
});

test('selection diagnostics count only trades taken by the model', () => {
  const rising = history.map(([time]) => [time, 100, 102, 100, 102, 1]);
  const result = evaluateDirectionModel(rising, options);
  assert.equal(result.model.closedTrades, 25);
  assert.deepEqual(result.selection, { frequency: 1, profitableFraction: 1, returnVsCash: result.model.returnFraction });
});

test('control blocks reuse one fit and cover the final partial block exactly once', () => {
  const baseline = evaluateDirectionModel(history, options);
  const result = evaluateDirectionModel(history, { ...options, controlBlockBars: 10 });
  assert.deepEqual(result.weights, baseline.weights);
  assert.deepEqual(result.control, baseline.control);
  assert.deepEqual(result.blocks.map(({ start, end, bars }) => [start / duration, end / duration, bars]),
    [[75, 85, 10], [85, 95, 10], [95, 100, 5]]);
  assert.equal(result.blocks.reduce((sum, block) => sum + block.model.closedTrades, 0), result.model.closedTrades);
  const compounded = result.blocks.reduce((value, block) => value * (1 + block.baseline.returnFraction), 1);
  assert.ok(Math.abs(compounded - 1 - result.baseline.returnFraction) < 1e-12);
  assert.throws(() => evaluateDirectionModel(history, { ...options, controlBlockBars: 0 }), RangeError);
});

test('later control selects a score suffix without retraining or changing its features', () => {
  const original = evaluateDirectionModel(history, options);
  const later = evaluateDirectionModel(history, { ...options, controlFrom: 80 });
  assert.deepEqual(later.weights, original.weights);
  assert.deepEqual(later.control, original.control.slice(5));
  for (const controlFrom of [74, 81]) assert.throws(() => evaluateDirectionModel(history, { ...options, controlFrom }), RangeError);
});
