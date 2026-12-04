import { readFile } from 'node:fs/promises';
import { downloadLinearResearchHistory, validateLinearReplay } from '../trading/history-download.mjs';
import { planFuturesGrid, replayFuturesGrid } from '../trading/futures-grid.mjs';

const readJson = async path => JSON.parse(await readFile(path, 'utf8'));

async function marketRow(endpoint, symbol, predicate) {
  const url = new URL('https://api.bybit.com/v5/market/' + endpoint);
  url.search = new URLSearchParams({ category: 'linear', symbol });
  const response = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: 'error' });
  if (!response.ok) throw Error(`Bybit ${endpoint}: HTTP ${response.status}`);
  const body = await response.json();
  const row = body.retCode === 0 && body.result?.category === 'linear' &&
    Array.isArray(body.result.list) && body.result.list.find(row => row.symbol === symbol && predicate(row));
  if (!row) throw Error(`Bybit ${endpoint}: отсутствуют сведения о ${symbol}`);
  return row;
}

async function main([mode, ...args]) {
  const usage = 'futures-grid.mjs capture SYMBOL START_UTC END_UTC [1|5|15] | plan CONFIG.json SNAPSHOT.json | replay CONFIG.json SNAPSHOT.json';
  if (mode === '--help') return console.log(usage);
  if (mode === 'capture' && (args.length === 3 || args.length === 4)) {
    const [symbol, from, to, interval = '5'] = args;
    const start = Date.parse(from), end = Date.parse(to), intervalMinutes = Number(interval);
    if (!/^[A-Z0-9]+USDT$/.test(symbol) || ![1, 5, 15].includes(intervalMinutes) ||
        !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end > Date.now()) throw Error(usage);
    const [instrument, risk] = await Promise.all([
      marketRow('instruments-info', symbol, row => row.status === 'Trading' && row.contractType === 'LinearPerpetual' && row.quoteCoin === 'USDT'),
      marketRow('risk-limit', symbol, row => row.isLowestRisk === 1),
    ]);
    const history = await downloadLinearResearchHistory({ symbol, start, end, intervalMinutes,
      fundingIntervalMinutes: instrument.fundingInterval, signal: AbortSignal.timeout(180000) });
    return console.log(JSON.stringify({ capturedAt: new Date().toISOString(), instrument, risk, history: validateLinearReplay(history).archive }));
  }
  if (!['plan', 'replay'].includes(mode) || args.length !== 2) throw Error(usage);
  const [config, snapshot] = await Promise.all(args.map(readJson));
  const { instrument, risk, history } = snapshot;
  const maintenanceRate = Number(risk?.maintenanceMargin);
  const riskLimit = Number(risk?.riskLimitValue);
  if (!instrument || risk?.symbol !== instrument.symbol || risk?.isLowestRisk !== 1 ||
      !Number.isFinite(riskLimit) || riskLimit <= 0 ||
      !Number.isFinite(Number(risk.maxLeverage)) || config.leverage > Number(risk.maxLeverage)) {
    throw Error('Нет действующего базового уровня риска для конфигурации.');
  }
  const settings = { ...config, maintenanceRate };
  const grid = planFuturesGrid(settings, instrument);
  if (grid.qty * grid.bands.length * grid.levels.at(-1) > riskLimit) throw Error('Номинал превышает базовый уровень риска.');
  const result = mode === 'plan' ? grid : replayFuturesGrid(settings, instrument, history);
  console.log(JSON.stringify(result, null, 2));
}
main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
