import { planFuturesGrid } from './futures-grid.mjs';

async function marketRow(endpoint, symbol, predicate, signal) {
  const url = new URL('https://api.bybit.com/v5/market/' + endpoint);
  url.search = new URLSearchParams({ category: 'linear', symbol });
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000), redirect: 'error', credentials: 'omit' });
  if (!response.ok) throw Error(`Bybit ${endpoint}: HTTP ${response.status}`);
  const body = await response.json();
  const row = body.retCode === 0 && body.result?.category === 'linear' &&
    Array.isArray(body.result.list) && body.result.list.find(row => row.symbol === symbol && predicate(row));
  if (!row) throw Error(`Bybit ${endpoint}: отсутствуют сведения о ${symbol}`);
  return row;
}

export async function marketRules(symbol, signal) {
  const [instrument, risk] = await Promise.all([
    marketRow('instruments-info', symbol, row => row.status === 'Trading' && row.contractType === 'LinearPerpetual' && row.quoteCoin === 'USDT', signal),
    marketRow('risk-limit', symbol, row => row.isLowestRisk === 1, signal),
  ]);
  return { instrument, risk };
}

export function checkedPlan(config, { instrument, risk, history }) {
  if (history && history.symbol !== instrument?.symbol) {
    throw new RangeError('История относится к другому инструменту.');
  }
  const maintenanceRate = Number(risk?.maintenanceMargin);
  const riskLimit = Number(risk?.riskLimitValue);
  if (!instrument || risk?.symbol !== instrument.symbol || risk?.isLowestRisk !== 1 ||
      !Number.isFinite(riskLimit) || riskLimit <= 0 ||
      !Number.isFinite(Number(risk.maxLeverage)) || config.leverage > Number(risk.maxLeverage)) {
    throw Error('Нет действующего базового уровня риска для конфигурации.');
  }
  const settings = { ...config, maintenanceRate, maxNotional: riskLimit };
  const grid = planFuturesGrid(settings, instrument);
  if (grid.qty * grid.bands.length * grid.levels.at(-1) > riskLimit) throw Error('Номинал превышает базовый уровень риска.');
  return { grid, settings };
}
