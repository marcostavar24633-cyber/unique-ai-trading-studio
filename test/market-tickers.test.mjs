import assert from 'node:assert/strict';
import test from 'node:test';
import { listMarketTickers, turnoverInUsdt } from '../trading/market-tickers.mjs';

test('daily tickers retain negative change and distinguish missing data from zero', async () => {
  const ticks = await listMarketTickers('linear', async url => {
    assert.equal(url.searchParams.get('category'), 'linear');
    return Response.json({ retCode: 0, result: { category: 'linear', list: [
      { symbol: 'BTCUSDT', lastPrice: '100', turnover24h: '0', price24hPcnt: '-0.03' },
      { symbol: 'ETHUSDT', lastPrice: '10', turnover24h: '', price24hPcnt: '' },
    ] } });
  });
  assert.deepEqual(ticks.get('BTCUSDT'), { last: 100, turnover: 0, change: -0.03 });
  assert.deepEqual(ticks.get('ETHUSDT'), { last: 10, turnover: null, change: null });
});

test('spot turnover uses direct or inverse USDT conversion', () => {
  const spot = new Map([['BTCUSDT', { last: 100 }], ['USDTEUR', { last: 0.8 }]]);
  assert.equal(turnoverInUsdt('BTC', 2, spot), 200);
  assert.equal(turnoverInUsdt('EUR', 80, spot), 100);
  assert.equal(turnoverInUsdt('USDT', 0, spot), 0);
  assert.equal(turnoverInUsdt('PLN', 100, spot), null);
});
