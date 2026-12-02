import test from 'node:test';
import assert from 'node:assert/strict';
import { structureEvents } from '../trading/structure-events.mjs';

function history(ranges) {
  return ranges.map(([low, high], time) => [time, low, high, low, high, 1]);
}

test('equal strict pivots become visible on the second following bar', () => {
  const rows = history([[5, 6], [4, 7], [3, 8], [4, 7], [5, 6], [4, 7], [3, 8], [4, 7], [5, 6]]);
  const full = structureEvents(rows);
  assert.deepEqual(full.levels, [
    { side: 'high', price: 8, firstTime: 2, secondTime: 6, confirmedAt: 8 },
    { side: 'low', price: 3, firstTime: 2, secondTime: 6, confirmedAt: 8 },
  ]);
  for (let n = 0; n < rows.length; n++) assert.deepEqual(structureEvents(rows.slice(0, n)).levels, []);
  const plateau = history([[4, 7], [4, 7], [3, 8], [3, 8], [4, 7], [3, 8], [4, 7], [4, 7]]);
  assert.deepEqual(structureEvents(plateau).levels, []);
});

test('equal pivot levels resolve on the first strict crossing after confirmation', () => {
  const rows = history([[5, 6], [4, 7], [3, 8], [4, 7], [5, 6], [4, 7], [3, 8], [4, 7], [5, 6], [3, 8]]);
  assert.ok(structureEvents(rows).levels.every(level => level.resolution === undefined));
  rows.push([10, 5, 9, 2, 7, 1]);
  assert.deepEqual(structureEvents(rows).levels.map(level => level.resolution), [
    { type: 'sweep', time: 10 }, { type: 'sweep', time: 10 },
  ]);
  rows.push([11, 5, 10, 3, 9, 1]);
  assert.deepEqual(structureEvents(rows).levels[0].resolution, { type: 'sweep', time: 10 });
  for (const [low, high, close, side] of [[5, 9, 8, 'high'], [2, 7, 2, 'low']]) {
    const crossed = [...rows.slice(0, 10), [10, 5, high, low, close, 1]];
    assert.deepEqual(structureEvents(crossed).levels.find(level => level.side === side).resolution,
      { type: 'break', time: 10 });
  }
});

for (const direction of ['bullish', 'bearish']) {
  test(direction + ' gap changes state only on later closed bars', () => {
    const ranges = [[10, 12], [11, 16], [15, 17], [14, 17], [13, 16], [12, 14], [10, 16]];
    const rows = history(direction === 'bullish' ? ranges : ranges.map(([lo, hi]) => [30 - hi, 30 - lo]));
    const full = structureEvents(rows);
    const gap = full.gaps.find(item => item.formedAt === 2);
    assert.deepEqual(gap, { direction, lower: direction === 'bullish' ? 12 : 15,
      upper: direction === 'bullish' ? 15 : 18, formedAt: 2, status: 'filled', touchedAt: 3, filledAt: 5 });
    assert.deepEqual(full.events.filter(event => event.formedAt === 2).map(event => [event.type, event.time]),
      [['gap-open', 2], ['gap-touch', 3], ['gap-fill', 5]]);
    for (let n = 0; n <= rows.length; n++) {
      const prefix = structureEvents(rows.slice(0, n));
      assert.deepEqual(prefix.events, full.events.filter(event => event.time < n));
      assert.equal(prefix.gaps.find(item => item.formedAt === 2)?.status,
        n < 3 ? undefined : n === 3 ? 'open' : n < 6 ? 'partial' : 'filled');
    }
  });
}

test('zero-width gaps and bars jumping over a gap do not count as touches', () => {
  assert.deepEqual(structureEvents(history([[10, 12], [11, 15], [12, 16]])).gaps, []);
  const rows = history([[10, 12], [11, 16], [15, 17], [8, 11], [11, 16]]);
  assert.equal(structureEvents(rows.slice(0, 4)).gaps[0].status, 'open');
  const gap = structureEvents(rows).gaps[0];
  assert.equal(gap.touchedAt, 4);
  assert.equal(gap.filledAt, 4);
});
