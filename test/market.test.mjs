import test from 'node:test';
import assert from 'node:assert/strict';
import { createMarketClient } from '../trading/market.mjs';

test('a Worker upstream 403 switches public candle requests to Bybit with pagination preserved', async () => {
  const calls = [];
  const candles = createMarketClient(async (url, options) => {
    calls.push(url);
    assert.equal(options.credentials, 'omit');
    return calls.length === 1
      ? Response.json({ upstreamStatus: 403 }, { status: 502 })
      : Response.json({ retCode: 0, result: { list: [] } });
  });
  const params = { symbol: 'BTCUSDT', interval: '15', end: '1796137200000', limit: '1000' };
  const result = await candles(params);
  await candles(params);
  assert.match(result.source, /напрямую/);
  assert.deepEqual(calls.map(url => url.pathname), ['/api/klines', '/v5/market/kline', '/v5/market/kline']);
  assert.deepEqual(Object.fromEntries(calls[1].searchParams), { ...params, category: 'spot' });
});

test('other upstream failures stay visible without additional API requests', async () => {
  let calls = 0;
  const candles = createMarketClient(async () => {
    calls++;
    return Response.json({ upstreamStatus: 429 }, { status: 502 });
  });
  await assert.rejects(candles({}), /HTTP 502/);
  assert.equal(calls, 1);
});

test('candle client rejects responses attributed to another symbol or category', async () => {
  for (const identity of [{ symbol: 'ETHUSDT', category: 'spot' }, { symbol: 'BTCUSDT', category: 'linear' }]) {
    const candles = createMarketClient(async () => Response.json({ retCode: 0, result: { list: [], ...identity } }));
    await assert.rejects(candles({ symbol: 'BTCUSDT' }), /некорректный ответ/);
  }
});

test('Bybit normalization reverses validated candles and rejects malformed or duplicate rows', async () => {
  const { normalizeBybitCandles } = await import('../trading/candles.mjs');
  const candle = ['2', '10', '12', '9', '11', '0', '0'];
  assert.deepEqual(normalizeBybitCandles([candle, ['1', ...candle.slice(1)]]),
    [[1, 10, 12, 9, 11, 0], [2, 10, 12, 9, 11, 0]]);
  assert.throws(() => normalizeBybitCandles([candle, candle]), RangeError);
  assert.throws(() => normalizeBybitCandles([['2', '10', '8', '9', '11', '0']]), RangeError);
  assert.throws(() => normalizeBybitCandles([['2', '10', '12', '9', '11', '']]), RangeError);
});

test('the snapshot cutoff includes exact closes and excludes an open candle', async () => {
  const { closedAt } = await import('../trading/candles.mjs');
  const rows = [[0], [60_000], [120_000]];
  assert.deepEqual(closedAt(rows, 60_000, 119_999), [[0]]);
  assert.deepEqual(closedAt(rows, 60_000, 120_000), [[0], [60_000]]);
});

test('primary source is retried after cooldown and restored on success', async () => {
  let time = 0;
  const calls = [];
  const candles = createMarketClient(async url => {
    calls.push(url.pathname);
    return calls.length === 1
      ? Response.json({ upstreamStatus: 403 }, { status: 502 })
      : Response.json({ retCode: 0, result: { list: [] } });
  }, { now: () => time, recoveryMs: 60000 });
  await candles({});
  time = 59999;
  await candles({});
  time = 60000;
  const result = await candles({});
  await candles({});
  assert.match(result.source, /Cloudflare/);
  assert.deepEqual(calls, ['/api/klines', '/v5/market/kline', '/v5/market/kline', '/api/klines', '/api/klines']);
});

test('snapshot rejects stale, missing, duplicate and insufficient closed candles', async () => {
  const { validateSnapshot } = await import('../trading/candles.mjs');
  const rows = Array.from({length: 50}, (_, i) => [i * 60000, 10, 12, 9, 11, 1]);
  const cutoff = 50 * 60000;
  assert.equal(validateSnapshot(rows, 60000, cutoff), rows);
  assert.throws(() => validateSnapshot(rows, 60000, cutoff + 60000), /Неактуальные/);
  assert.throws(() => validateSnapshot(rows.slice(1), 60000, cutoff), /Недостаточно/);
  assert.throws(() => validateSnapshot(rows.filter((_, i) => i !== 20), 60000, cutoff, 49), /Пропуски/);
  assert.throws(() => validateSnapshot([...rows.slice(0, 49), rows[48]], 60000, cutoff), RangeError);
});

test('a Worker blocked by browser CORS or an unavailable route falls back to Bybit Spot', async () => {
  for (const status of [null, 403, 404]) {
    const calls = [];
    const candles = createMarketClient(async url => {
      calls.push(url.pathname);
      if (url.pathname === '/api/klines') {
        if (status === null) throw new TypeError('Failed to fetch');
        return Response.json({ error: 'Worker unavailable' }, {status});
      }
      return Response.json({retCode:0,result:{list:[['1','10','12','9','11','1']]}});
    });
    const first = await candles({symbol:'BTCUSDT',interval:'15'});
    await candles({symbol:'BTCUSDT',interval:'15'});
    assert.match(first.source, /напрямую/);
    assert.equal(first.list.length, 1);
    assert.deepEqual(calls, ['/api/klines','/v5/market/kline','/v5/market/kline']);
  }
});
