import {downloadLinearResearchHistory} from '../trading/history-download.mjs';

const [endIso, market, intervalArg, ...extra] = process.argv.slice(2);
const esports = market === 'ESPORTSUSDT';
const intervalMinutes = Number(intervalArg ?? 1);
const end = Date.parse(endIso);
if (extra.length || (market !== undefined && !esports) || (!esports && intervalArg!==undefined) ||
    ![1,5,15].includes(intervalMinutes) || !endIso?.endsWith('Z') || !Number.isSafeInteger(end) ||
    end < 14 * 86400000 || end % (intervalMinutes*60000) || end > Date.now()) {
  throw new Error('Usage: node scripts/download-linear-minute.mjs <end-ISO-UTC> [ESPORTSUSDT [1|5|15]]');
}

const datasets = [];
for (const symbol of esports ? [market] : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']) {
  datasets.push(await downloadLinearResearchHistory({
    symbol, end, days: 14, intervalMinutes,
    fetcher: (url, options) => fetch(url, {...options, signal: AbortSignal.timeout(20000)})
  }));
  console.error(symbol + ': history validated');
}
console.log(JSON.stringify(esports ? datasets[0] : {source: 'Bybit Linear', datasets}));
