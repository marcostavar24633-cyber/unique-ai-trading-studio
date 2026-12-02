import {downloadLinearResearchHistory} from '../trading/history-download.mjs';

const [endIso, ...extra] = process.argv.slice(2);
const end = Date.parse(endIso);
if (extra.length || !endIso?.endsWith('Z') || !Number.isSafeInteger(end) ||
    end < 14 * 86400000 || end % 60000 || end > Date.now()) {
  throw new Error('Usage: node scripts/download-linear-minute.mjs <end-ISO-UTC-on-minute-boundary>');
}

const datasets = [];
for (const symbol of ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']) {
  datasets.push(await downloadLinearResearchHistory({
    symbol, end, days: 14, intervalMinutes: 1,
    fetcher: (url, options) => fetch(url, {...options, signal: AbortSignal.timeout(20000)})
  }));
  console.error(symbol + ': minute data validated');
}
console.log(JSON.stringify({source: 'Bybit Linear', datasets}));
