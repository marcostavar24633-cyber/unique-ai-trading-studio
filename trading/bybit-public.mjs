const base = 'https://api.bybit.com/v5/market/';
export function createBybitPublic(request = fetch) {
  async function get(endpoint, category, symbol, params = {}) {
    if (!['spot', 'linear'].includes(category) || !/^[A-Z0-9]{2,30}$/.test(symbol)) throw new RangeError('Invalid market');
    const url = new URL(endpoint, base);
    url.search = new URLSearchParams({ ...params, category, symbol });
    const response = await request(url, { method: 'GET', credentials: 'omit', signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error('Bybit HTTP ' + response.status);
    const body = await response.json();
    if (body.retCode !== 0 || !body.result || typeof body.result !== 'object') throw new Error('Invalid Bybit response');
    return body.result;
  }
  return Object.freeze({
    orderbook: (category, symbol) => get('orderbook', category, symbol, { limit: '50' }),
    trades: (category, symbol) => get('recent-trade', category, symbol, { limit: '50' }),
    openInterest: (symbol) => get('open-interest', 'linear', symbol, { intervalTime: '5min', limit: '50' }),
    funding: (symbol) => get('funding/history', 'linear', symbol, { limit: '50' })
  });
}
