import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';

test('kline proxy defaults only an omitted limit and rejects malformed limits locally', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({
    retCode: 0, result: { symbol: 'ETHUSDT', category: 'spot', list: [] },
  }));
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

test('kline proxy rejects responses for a different market', async t => {
  const cases = [
    { symbol: 'BTCUSDT', category: 'spot' },
    { symbol: 'ETHUSDT', category: 'linear' },
  ];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.origin, 'https://api.bybit.com');
    assert.equal(options.redirect, 'error');
    return Response.json({ retCode: 0, result: { ...cases.shift(), list: [] } });
  });
  const request = new Request('https://worker.example/api/klines?symbol=ETHUSDT&interval=5');
  for (let i = 0; i < 2; i++) {
    const response = await worker.fetch(request, {});
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: 'Bybit returned invalid data' });
  }
  assert.equal(cases.length, 0);
});

test('scheduled scanner isolates failed markets and requires fresh, continuous closed candles', async t => {
  const interval = 900_000;
  const cutoff = 60 * interval + 300_000;
  const list = Array.from({ length: 60 }, (_, i) =>
    [(60 - i) * interval, 100, 101, 99, 100, 10].map(String));
  const cases = {
    ETHUSDT: [list[0], ...list],
    DOGEUSDT: list.slice(2),
    ADAUSDT: list.filter((_, i) => i !== 10),
  };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'error');
    assert.equal(url.searchParams.get('end'), String(60 * interval - 1));
    const symbol = url.searchParams.get('symbol');
    if (symbol === 'AVAXUSDT') return new Response(null, { status: 503 });
    return Response.json({ retCode: 0, result: {
      symbol: symbol === 'SOLUSDT' ? 'BTCUSDT' : symbol,
      category: symbol === 'XRPUSDT' ? 'linear' : 'spot',
      list: cases[symbol] ?? list,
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
  assert.equal(results.find(result => result.symbol === 'BTCUSDT').candle, 59 * interval);
  assert.equal(results.find(result => result.symbol === 'ETHUSDT').ok, false);
  for (const symbol of ['SOLUSDT', 'XRPUSDT']) {
    assert.deepEqual(results.find(result => result.symbol === symbol), { symbol, ok: false, error: 'Bybit data' });
  }
  for (const [symbol, error] of Object.entries({
    DOGEUSDT: 'Неактуальные свечи',
    ADAUSDT: 'Пропуски или неверные метки времени свечей',
    AVAXUSDT: 'HTTP 503',
  })) {
    assert.deepEqual(results.find(result => result.symbol === symbol), { symbol, ok: false, error });
  }
  assert.equal(results.find(result => result.symbol === 'LTCUSDT').ok, true);
});
