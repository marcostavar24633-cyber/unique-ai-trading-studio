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
  assert.throws(() => evaluateDirectionModel(history.slice(0, -1), options), RangeError);
});
