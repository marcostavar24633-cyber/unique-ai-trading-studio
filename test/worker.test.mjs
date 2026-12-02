import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';

test('kline proxy defaults only an omitted limit and rejects malformed limits locally', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ retCode: 0, result: { list: [] } }));
  const base = 'https://worker.example/api/klines?symbol=ETHUSDT&interval=5';
  for (const limit of ['', '0', 'NaN', '1e2', '1.5', '1001']) {
    const response = await worker.fetch(new Request(base + '&limit=' + limit), {});
    assert.equal(response.status, 400, limit);
  }
  assert.equal(fetch.mock.callCount(), 0);
  for (const suffix of ['', '&limit=1000']) {
    assert.equal((await worker.fetch(new Request(base + suffix), {})).status, 200);
  }
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0].searchParams.get('limit')), ['100', '1000']);
});

test('scheduled scanner rejects duplicated candles and excludes the open bar', async t => {
  const interval = 900_000;
  const cutoff = 60 * interval;
  const list = Array.from({ length: 60 }, (_, i) =>
    [(60 - i) * interval, 100, 101, 99, 100, 10].map(String));
  t.mock.method(globalThis, 'fetch', async url => {
    const symbol = url.searchParams.get('symbol');
    return Response.json({ retCode: 0, result: {
      list: symbol === 'ETHUSDT' ? [list[0], ...list] : list,
    } });
  });
  const output = t.mock.method(console, 'log', () => {});
  let completed;
  await worker.scheduled({ scheduledTime: cutoff }, {}, {
    waitUntil(promise) { completed = promise; },
  });
  await completed;
  const [{ arguments: [record] }] = output.mock.calls;
  const { results } = JSON.parse(record);
  assert.equal(results.length, 10);
  assert.equal(results.find(result => result.symbol === 'BTCUSDT').candle, cutoff - interval);
  assert.equal(results.find(result => result.symbol === 'ETHUSDT').ok, false);
});
