import { createBybitPublic } from './bybit-public.mjs';
import { normalizeBybit } from './bybit-normalize.mjs';

export const gridLiquidity = Object.freeze({ minTurnover: 20_000_000, maxSpreadBps: 10,
  minDepth: 100, depthMultiple: 5, maxAgeMs: 15_000, maxLeadMs: 45_000 });

export function gridLiquidityInWindow(sample, barOpen) {
  return [sample.sampledAt, sample.bookTimestamp, sample.tickerTimestamp].every(time =>
    Number.isSafeInteger(time) && time < barOpen && time >= barOpen - gridLiquidity.maxLeadMs);
}

export async function inspectGridLiquidity(symbol, orderNotional, {
  request = fetch, now = Date.now, signal,
} = {}) {
  const requestPublic = (url, options) => request(url, {
    ...options, signal: signal ? AbortSignal.any([options.signal, signal]) : options.signal,
    redirect: 'error',
  });
  const api = createBybitPublic(requestPublic);
  const url = new URL('https://api.bybit.com/v5/market/tickers');
  url.search = new URLSearchParams({ category: 'linear', symbol });
  const [bookResult, ticker] = await Promise.all([
    api.orderbook('linear', symbol),
    requestPublic(url, { credentials: 'omit', signal: AbortSignal.timeout(12000) }).then(response => {
      if (!response.ok) throw Error('Bybit ticker HTTP ' + response.status);
      return response.json();
    }),
  ]);
  const book = normalizeBybit('orderbook', bookResult, 'linear', symbol);
  const row = ticker.result?.list?.[0];
  const turnover = Number(row?.turnover24h);
  const sampledAt = now();
  const validTime = time => Number.isSafeInteger(time) && time > 0 &&
    sampledAt - time <= gridLiquidity.maxAgeMs && time - sampledAt <= 2000;
  if (ticker.retCode !== 0 || ticker.result?.category !== 'linear' || !Array.isArray(ticker.result.list) || ticker.result.list.length !== 1 ||
      row?.symbol !== symbol || !validTime(book.timestamp) || !validTime(ticker.time) ||
      !Number.isFinite(turnover) || turnover <= 0) throw Error('Недоступен свежий снимок ликвидности.');
  const mid = (book.asks[0].price + book.bids[0].price) / 2;
  const spreadBps = 10000 * (book.asks[0].price - book.bids[0].price) / mid;
  const depth = levels => levels.reduce((total, { price, size }) =>
    total + (Math.abs(price / mid - 1) <= gridLiquidity.maxSpreadBps / 10000 ? price * size : 0), 0);
  const bidDepth = depth(book.bids), askDepth = depth(book.asks);
  const requiredDepth = Math.max(gridLiquidity.minDepth, gridLiquidity.depthMultiple * orderNotional);
  const allowed = Number.isFinite(bidDepth + askDepth + requiredDepth) && turnover >= gridLiquidity.minTurnover &&
    spreadBps <= gridLiquidity.maxSpreadBps && Math.min(bidDepth, askDepth) >= requiredDepth;
  return { allowed, sampledAt, bookTimestamp: book.timestamp, tickerTimestamp: ticker.time,
    turnover, spreadBps, bidDepth, askDepth, requiredDepth };
}
