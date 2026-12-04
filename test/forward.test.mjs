import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceForward, createForward, nextForwardTime } from '../trading/forward.mjs';

const duration = 300000;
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


test('unobserved catch-up bars cannot create positions, including after restart', () => {
  const denied = {entryAllowed: () => false};
  const first = advanceForward(init(), rows, 405 * duration, denied);
  assert.equal(first.checkpoint.position, null);
  assert.equal(first.checkpoint.journal.length, 0);
  assert.equal(first.lastTime, 404 * duration);
  const restored = JSON.parse(JSON.stringify(first));
  const recoveredAt = 410 * duration;
  const resumed = advanceForward(restored, rows, 412 * duration, {entryAllowed: time => time >= recoveredAt});
  assert.equal(resumed.lastTime, 411 * duration);
  const entries = [...resumed.checkpoint.journal, resumed.checkpoint.position].filter(Boolean);
  assert.ok(entries.length > 0);
  assert.ok(entries.every(position => position.entryTime >= recoveredAt));
});

test('catch-up with entries blocked still closes an existing position at its stop', () => {
  const initial = advanceForward(init(), rows, 402 * duration);
  const position = initial.checkpoint.position;
  assert.ok(position);
  const gapPrice = position.stop * 0.9;
  const history = rows.map((row,i) => i === 402 ? [row[0],gapPrice,gapPrice,gapPrice,gapPrice,10] : row);
  const recovered = advanceForward(JSON.parse(JSON.stringify(initial)), history, 410 * duration, {entryAllowed: () => false});
  assert.equal(recovered.checkpoint.position, null);
  assert.equal(recovered.checkpoint.journal.length, 1);
  assert.equal(recovered.checkpoint.journal[0].reason, 'Стоп с гэпом');
  assert.equal(recovered.checkpoint.journal[0].exitTime, 402 * duration);
  assert.equal(recovered.lastTime, 409 * duration);
});

test('forward restore rejects duplicate, overlapping and off-grid trade records', () => {
  const saved = advanceForward(init(), rows, 419 * duration);
  assert.ok(saved.checkpoint.journal.length >= 2);
  assert.ok(saved.checkpoint.position);
  const restore = state => advanceForward(state, [], state.startedAt);
  assert.deepEqual(restore(JSON.parse(JSON.stringify(saved))), saved);

  const corruptJournal = [
    journal => journal.push({ ...journal[0] }),
    journal => journal.reverse(),
    journal => { journal[1].entryTime = journal[0].exitTime; },
    journal => { journal[0].entryTime -= duration; },
    journal => { journal[0].exitTime -= 1; },
  ];
  for (const corrupt of corruptJournal) {
    const modified = structuredClone(saved);
    corrupt(modified.checkpoint.journal);
    modified.checkpoint.wins = modified.checkpoint.journal.filter(trade => trade.pnl > 0).length;
    const before = structuredClone(modified);
    assert.throws(() => restore(modified), /Журнал содержит/);
    assert.deepEqual(modified, before);
  }
  for (const time of [saved.checkpoint.journal.at(-1).exitTime, saved.checkpoint.position.entryTime - 1]) {
    const modified = structuredClone(saved);
    modified.checkpoint.position.entryTime = time;
    assert.throws(() => restore(modified), /Время открытой позиции/);
  }
});

test('forward restore accepts a trade that opens and closes on the same candle', () => {
  const candles = rows.map(([time, open, high, low, close, volume], i) =>
    i === 401 ? [time, open, high, 1, close, volume] : [time, open, high, low, close, volume]);
  const saved = advanceForward(init(), candles, 402 * duration);
  const [trade] = saved.checkpoint.journal;
  assert.equal(trade.entryTime, trade.exitTime);
  assert.deepEqual(advanceForward(saved, [], saved.startedAt), saved);
});
