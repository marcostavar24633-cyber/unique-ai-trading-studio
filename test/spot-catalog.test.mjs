import assert from 'node:assert/strict';
import test from 'node:test';
import { listSpotMarkets } from '../trading/spot-catalog.mjs';
import { createMarketClient } from '../trading/market.mjs';

test('Spot catalog retains single-letter coins and different quote currencies', async () => {
  const markets = await listSpotMarkets(async url => {
    assert.equal(new URL(url).searchParams.get('category'), 'spot');
    return Response.json({ retCode: 0, result: { category: 'spot', list: [
      { symbol: 'WUSDT', baseCoin: 'W', quoteCoin: 'USDT', status: 'Trading' },
      { symbol: 'BTCUSDC', baseCoin: 'BTC', quoteCoin: 'USDC', status: 'Trading' },
      { symbol: 'OLDUSDT', baseCoin: 'OLD', quoteCoin: 'USDT', status: 'Closed' },
    ] } });
  });
  assert.deepEqual([...markets.keys()], ['WUSDT', 'BTCUSDC']);
  assert.equal(markets.get('BTCUSDC').quoteCoin, 'USDC');
});

test('new Spot pairs use the direct endpoint without changing the route of benchmark pairs', async () => {
  const hosts = [];
  const candles = createMarketClient(async url => {
    hosts.push(url.hostname);
    return Response.json({ retCode: 0, result: { list: [] } });
  }, { useWorker: symbol => symbol === 'BTCUSDT' });
  await candles({ symbol: 'WUSDT' });
  await candles({ symbol: 'BTCUSDT' });
  assert.equal(hosts[0], 'api.bybit.com');
  assert.match(hosts[1], /\.workers\.dev$/);
});
