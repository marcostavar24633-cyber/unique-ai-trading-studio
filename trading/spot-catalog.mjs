export const isSpotSymbol = value => typeof value === 'string' && /^[A-Z0-9]{2,30}$/.test(value);
const isCoin = value => typeof value === "string" && /^[A-Z0-9]{1,30}$/.test(value);

export async function listSpotMarkets(fetcher = fetch) {
  // Bybit returns the entire Spot catalog in one response and does not paginate it.
  const response = await fetcher('https://api.bybit.com/v5/market/instruments-info?category=spot',
    { credentials: 'omit', signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error('Каталог Bybit: HTTP ' + response.status);
  const { retCode, result } = await response.json();
  if (retCode !== 0 || result?.category !== 'spot' || !Array.isArray(result.list) || result.nextPageCursor) {
    throw new Error('Некорректный каталог Bybit Spot');
  }
  const markets = new Map();
  for (const { symbol, baseCoin, quoteCoin, status } of result.list) {
    if (status === 'Trading' && isSpotSymbol(symbol) && isCoin(baseCoin) && isCoin(quoteCoin)) {
      markets.set(symbol, { symbol, baseCoin, quoteCoin });
    }
  }
  if (!markets.size) throw new Error('Каталог Bybit Spot пуст');
  return markets;
}
