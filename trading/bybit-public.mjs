const base = 'https://api.bybit.com/v5/market/';
export function createBybitPublic(request = fetch) {
  async function get(endpoint, category, symbol, params = {}) {
    if (!['spot', 'linear'].includes(category) || !/^[A-Z0-9]{2,30}$/.test(symbol)) throw new RangeError('Invalid market');
    const url = new URL(endpoint, base);
    url.search = new URLSearchParams({ ...params, category, symbol });
    const response = await request(url, { method: 'GET', credentials: 'omit', signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error('Bybit HTTP ' + response.status);
    const body = await response.json();
    if (!body || typeof body !== 'object' || Array.isArray(body) || body.retCode !== 0 || !body.result || typeof body.result !== 'object' || Array.isArray(body.result)) throw new Error('Invalid Bybit response');
    return body.result;
  }
  async function openInterestHistory(symbol, {maxPages = 5} = {}) {
    if (!Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > 20) throw new RangeError('Invalid page limit');
    const rows = [], seen = new Set(), cursors = new Set();
    let cursor = '';
    for (let page = 0; page < maxPages; page++) {
      const result = await get('open-interest', 'linear', symbol, {intervalTime:'5min', limit:'50', ...(cursor ? {cursor} : {})});
      if (result.symbol !== symbol || !Array.isArray(result.list) || (result.category !== undefined && result.category !== 'linear')) throw new Error('Invalid Bybit open interest page');
      for (const row of result.list) {
        const timestamp = Number(row?.timestamp), value = Number(row?.openInterest);
        const validTimestamp = typeof row?.timestamp === 'string' && /^\d+$/.test(row.timestamp)
          && Number.isSafeInteger(timestamp) && timestamp > 0;
        const validValue = typeof row?.openInterest === 'string' && /^\d+(?:\.\d+)?$/.test(row.openInterest)
          && Number.isFinite(value) && value >= 0;
        if (!validTimestamp || !validValue || seen.has(timestamp) || (row.symbol !== undefined && row.symbol !== symbol)) {
          throw new Error('Invalid or duplicate open interest record');
        }
        seen.add(timestamp);
        rows.push({timestamp, openInterest:value});
      }
      cursor = result.nextPageCursor ?? '';
      if (typeof cursor !== 'string' || (cursor && (!result.list.length || cursors.has(cursor)))) throw new Error('Invalid Bybit pagination cursor');
      if (!cursor) break;
      cursors.add(cursor);
    }
    rows.sort((a,b)=>a.timestamp-b.timestamp);
    if (rows.some((row,index)=>index>0 && row.timestamp-rows[index-1].timestamp!==300000)) throw new Error('Gap in Bybit five-minute open interest history');
    return {category:'linear',symbol,rows,complete:!cursor,nextPageCursor:cursor};
  }
  return Object.freeze({
    openInterestHistory,
    orderbook: (category, symbol) => get('orderbook', category, symbol, { limit: '50' }),
    trades: (category, symbol) => get('recent-trade', category, symbol, { limit: '50' }),
    openInterest: (symbol) => get('open-interest', 'linear', symbol, { intervalTime: '5min', limit: '50' }),
    funding: (symbol) => get('funding/history', 'linear', symbol, { limit: '50' })
  });
}
