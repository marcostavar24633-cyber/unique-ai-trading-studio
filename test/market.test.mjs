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
