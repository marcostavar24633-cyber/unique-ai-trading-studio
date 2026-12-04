import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectGridLiquidity } from '../trading/futures-grid-liquidity.mjs';

const now = 1_800_000_000_000;
const symbol = 'SOLUSDT';

function snapshot({ ask = '100.02', size = '5', turnover24h = '30000000', age = 0 } = {}) {
  const request = async url => url.pathname.endsWith('/orderbook')
    ? Response.json({ retCode: 0, result: { s: symbol, ts: now - age, b: [['100', size]], a: [[ask, size]] } })
    : Response.json({ retCode: 0, time: now, result: { category: 'linear', list: [{ symbol, turnover24h }] } });
  return inspectGridLiquidity(symbol, 12, { request, now: () => now });
}

test('live liquidity checks turnover, spread and near-mid depth on both sides', async () => {
  const sample = await snapshot();
  assert.equal(sample.allowed, true);
  assert.equal(sample.requiredDepth, 100);
  assert.equal((await snapshot({ size: '0.5' })).allowed, false);
  assert.equal((await snapshot({ ask: '100.2' })).allowed, false);
  assert.equal((await snapshot({ turnover24h: '19999999' })).allowed, false);
  await assert.rejects(snapshot({ age: 16000 }), /свежий снимок/);
});
