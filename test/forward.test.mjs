import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceForward, createForward, nextForwardTime } from '../trading/forward.mjs';

const duration = 900000;
const startBar = 400;
const startedAt = startBar * duration + 1234;
const config = { fee: 0, slippage: 0 };
const init = () => createForward({ symbol: 'ETHUSDT', strategy: 'base', startedAt, config });
const rows = Array.from({ length: 420 }, (_, i) =>
  [i * duration, 100 + i, 101.5 + i, 99 + i, 101 + i, 10]);

test('ignores the startup candle and the incomplete candle at the request cutoff', () => {
  const state = init();
  assert.equal(nextForwardTime(state), 401 * duration);
  assert.deepEqual(advanceForward(state, [], 402 * duration - 1), state);
  const saved = advanceForward(state, rows, 402 * duration);
  assert.equal(saved.checkpoint.position.entryTime, 401 * duration);
  assert.equal(saved.lastTime, saved.checkpoint.lastTime);
  assert.equal(saved.symbol, 'ETHUSDT');
  assert.equal(state.checkpoint.lastTime, -1);
  const changedFuture = rows.map(row => row[0] < 402 * duration ? row : [row[0], 10, 10, 10, 10, 0]);
  assert.deepEqual(advanceForward(state, changedFuture, 402 * duration), saved);
  assert.equal(nextForwardTime(createForward({ startedAt: 400 * duration })), 401 * duration);
});

test('restart, duplicate polling and catch-up reproduce the uninterrupted checkpoint', () => {
  const partial = advanceForward(init(), rows, 405 * duration);
  const restarted = JSON.parse(JSON.stringify(partial));
  assert.deepEqual(advanceForward(restarted, [], 405 * duration + 1), partial);
  const incremental = advanceForward(restarted, rows.slice(105), 415 * duration + 1);
  assert.deepEqual(incremental, advanceForward(init(), rows, 415 * duration + 1));
  assert.ok(incremental.checkpoint.journal.length > 0);
});

test('missing lookback, a missing trade bar, a duplicate or an inconsistent record cannot advance', () => {
  const previous = advanceForward(init(), rows, 405 * duration);
  const snapshot = structuredClone(previous);
  const run = bars => advanceForward(previous, bars, 410 * duration);
  assert.throws(() => run(rows.slice(106)), /непрерывная/);
  assert.throws(() => run(rows.filter(([time]) => time !== 407 * duration)), /непрерывная/);
  assert.throws(() => run([...rows.slice(0, 407), rows[406], ...rows.slice(407)]), RangeError);
  assert.throws(() => advanceForward({ ...previous, lastTime: previous.lastTime - duration }, rows, 410 * duration), RangeError);
  assert.deepEqual(previous, snapshot);
});
