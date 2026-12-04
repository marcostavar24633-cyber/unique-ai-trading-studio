function number(value) {
  return typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
}

export async function listMarketTickers(category, fetcher = fetch) {
  const url = new URL('https://api.bybit.com/v5/market/tickers');
  url.searchParams.set('category', category);
  const response = await fetcher(url, { credentials: 'omit', signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw Error('Тикеры Bybit: HTTP ' + response.status);
  const { retCode, result } = await response.json();
  if (retCode !== 0 || result?.category !== category || !Array.isArray(result.list) || !result.list.length) {
    throw Error('Некорректный ответ Bybit по тикерам');
  }
  return new Map(result.list.map(({ symbol, lastPrice, turnover24h, price24hPcnt }) => [symbol, {
    last: number(lastPrice),
    turnover: number(turnover24h),
    change: number(price24hPcnt),
  }]));
}

export function turnoverInUsdt(quoteCoin, turnover, spotTickers) {
  if (turnover === null || turnover < 0) return null;
  if (quoteCoin === 'USDT') return turnover;
  const direct = spotTickers.get(quoteCoin + 'USDT')?.last;
  const inverse = spotTickers.get('USDT' + quoteCoin)?.last;
  if (direct > 0) return turnover * direct;
  if (inverse > 0) return turnover / inverse;
  return null;
}
