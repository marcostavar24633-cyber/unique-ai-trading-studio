const workerUrl = 'https://unique-ai-trading-studio.marcostavar24633.workers.dev/api/klines';
const bybitUrl = 'https://api.bybit.com/v5/market/kline';

export function createMarketClient(request = fetch, { now = Date.now, recoveryMs = 60000, useWorker = () => true } = {}) {
  let useDirect = false;
  let retryWorkerAt = 0;

  async function get(endpoint, params, timeout) {
    const url = new URL(endpoint);
    url.search = new URLSearchParams(params);
    const response = await request(url, { signal: AbortSignal.timeout(timeout), credentials: 'omit' });
    const data = await response.json().catch(() => null);
    return { response, data };
  }

  return async function candles({ category = 'spot', ...params }, timeout = 12000) {
    if (!['spot', 'linear'].includes(category)) throw new RangeError('Неподдерживаемый рынок Bybit');
    let source = category === 'linear' ? 'Bybit Linear напрямую' : 'Bybit Spot напрямую';
    let result;
    const directOnly = category === 'linear' || !useWorker(params.symbol);
    if (!directOnly && (!useDirect || now() >= retryWorkerAt)) {
      try {
        result = await get(workerUrl, params, timeout);
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
      }
      const status = result?.response.status;
      if (!result || status === 403 || status === 404 ||
          (status === 502 && result.data?.upstreamStatus === 403)) {
        useDirect = true;
        retryWorkerAt = now() + recoveryMs;
      } else {
        useDirect = false;
        source = 'Bybit Spot через Cloudflare Workers';
      }
    }
    if (directOnly || useDirect) result = await get(bybitUrl, { ...params, category }, timeout);
    const { response, data } = result;
    if (!response.ok) throw new Error(`${source}: HTTP ${response.status}`);
    const market = data?.result;
    if (data?.retCode !== 0 || !Array.isArray(market?.list) ||
        ((category === 'linear' || market.category !== undefined) && market.category !== category) ||
        (params.symbol !== undefined && market.symbol !== undefined && market.symbol !== params.symbol)) {
      throw new Error(`${source}: некорректный ответ`);
    }
    return { list: market.list, source };
  };
}
