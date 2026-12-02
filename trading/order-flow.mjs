import { createBybitPublic } from './bybit-public.mjs';
import { normalizeBybit } from './bybit-normalize.mjs';
function positive(value) {
  const number = typeof value === 'string' && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(number) || number <= 0) throw new RangeError('Некорректное значение Bybit');
  return number;
}

export function summarizeBook(book, symbol) {
  if (book?.s !== symbol || !Number.isSafeInteger(book.ts) || book.ts <= 0 ||
    !book.b?.length || !book.a?.length) throw new RangeError('Стакан недоступен');
  const bids = book.b.map(([price, size]) => [positive(price), positive(size)]);
  const asks = book.a.map(([price, size]) => [positive(price), positive(size)]);
  const bid = bids[0][0], ask = asks[0][0];
  if (bid >= ask || bids.some(([price], i) => i > 0 && price >= bids[i - 1][0]) ||
    asks.some(([price], i) => i > 0 && price <= asks[i - 1][0])) {
    throw new RangeError('Нарушена структура стакана Bybit');
  }
  const depth = levels => levels.reduce((total, [, size]) => total + size, 0);
  const bidDepth = depth(bids), askDepth = depth(asks);
  if(!Number.isFinite(bidDepth+askDepth)) throw new RangeError('Переполнение объёма стакана');
  return { bid, ask, spreadBps: 10000 * ((ask - bid) / (ask / 2 + bid / 2)),
    bidDepth, askDepth, imbalance: (bidDepth - askDepth) / (bidDepth + askDepth),
    bidLevels: bids.length, askLevels: asks.length, time: book.ts };
}

export function summarizeTrades(trades, symbol) {
  if (!Array.isArray(trades) || !trades.length) throw new RangeError('Сделки недоступны');
  const ids = new Set();
  let buy = 0, sell = 0, from = Infinity, to = 0;
  for (const trade of trades) {
    if (trade.symbol !== symbol || !trade.execId || ids.has(trade.execId) ||
      !['Buy', 'Sell'].includes(trade.side)) throw new RangeError('Некорректная лента Bybit');
    const size = positive(trade.size), time = positive(trade.time);
    if (!Number.isSafeInteger(time)) throw new RangeError('Некорректное время сделки Bybit');
    ids.add(trade.execId);
    if (trade.side === 'Buy') buy += size;
    else sell += size;
    from = Math.min(from, time);
    to = Math.max(to, time);
  }
  if(!Number.isFinite(buy+sell)) throw new RangeError('Переполнение объёма сделок');
  return { buy, sell, delta: buy - sell, count: trades.length, from, to };
}

export function getOrderFlow(symbol, request = fetch, category = 'spot', {now = Date.now, maxBookAgeMs = 15000, maxTradeAgeMs = 120000, maxFutureSkewMs = 5000} = {}) {
  if (typeof now !== 'function' || ![maxBookAgeMs,maxTradeAgeMs,maxFutureSkewMs].every(n=>Number.isFinite(n)&&n>0)) throw new RangeError('Invalid freshness configuration');
  const fresh = (timestamp, maxAge) => {
    const age = now() - timestamp;
    if (!Number.isFinite(age) || age > maxAge || age < -maxFutureSkewMs) throw new RangeError('Данные Bybit устарели или имеют неверное время');
  };
  const api = createBybitPublic(request);
  return Promise.allSettled([
    api.orderbook(category, symbol).then(raw => {
      const b = normalizeBybit('orderbook', raw, category, symbol);
      fresh(b.timestamp,maxBookAgeMs);
      return summarizeBook({s:symbol,ts:b.timestamp,b:b.bids.map(x=>[String(x.price),String(x.size)]),a:b.asks.map(x=>[String(x.price),String(x.size)])},symbol);
    }),
    api.trades(category, symbol).then(raw => {
      const t = normalizeBybit('trades',raw,category,symbol);
      if (!t.rows.length) throw new RangeError('Сделки недоступны');
      fresh(t.rows.at(-1).timestamp,maxTradeAgeMs);
      return summarizeTrades(t.rows.map(x=>({symbol,execId:x.id,time:String(x.timestamp),side:x.side,size:String(x.size)})),symbol);
    })
  ]);
}
