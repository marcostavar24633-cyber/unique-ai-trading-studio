import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {validateSnapshot} from '../trading/candles.mjs';
import {alignResearchFunding} from '../trading/history-download.mjs';
import {compareLinear} from '../trading/linear-backtest.mjs';
import {defaults} from '../trading/paper.mjs';
import {warmup} from '../trading/strategies.mjs';

const interval = 300000;
const count = 90 * 288;
const source = 'Bybit Linear';
const symbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];

function validateDataset(dataset, end) {
  const {symbol, start, rows, markPriceRows, fundingEvents} = dataset;
  if (dataset.source !== source || dataset.interval !== '5m' || dataset.end !== end ||
      start !== end - count * interval || rows?.length !== count ||
      markPriceRows?.length !== count || !Array.isArray(markPriceRows) ||
      !Array.isArray(rows) || markPriceRows.some(row => !Array.isArray(row) || row.length !== 5)) {
    throw new Error(symbol + ': invalid 90-day history metadata or row count');
  }
  validateSnapshot(rows, interval, end, count);
  validateSnapshot(markPriceRows.map(row => [...row, 0]), interval, end, count);
  const funding = alignResearchFunding(dataset, markPriceRows, fundingEvents);
  if (funding.some((event, index) => event.markPrice !== fundingEvents[index].markPrice)) {
    throw new Error(symbol + ': funding Mark Price does not match the candle open');
  }
  return {symbol, rows, funding};
}

const [path, ...extra] = process.argv.slice(2);
if (!path || extra.length) throw new Error('Usage: node scripts/compare-linear-history.mjs <bybit-linear-90d.json>');

const input = await readFile(path);
const {source: inputSource, datasets} = JSON.parse(input);
if (inputSource !== source || !Array.isArray(datasets) || datasets.length !== symbols.length) {
  throw new Error('Expected the Bybit Linear research export');
}
const end = datasets[0]?.end;
if (!Number.isSafeInteger(end) || end % interval || end > Date.now() || end <= count * interval) {
  throw new Error('Invalid history end');
}
const histories = symbols.map(symbol => {
  const dataset = datasets.find(entry => entry?.symbol === symbol);
  if (!dataset) throw new Error('Missing dataset: ' + symbol);
  return validateDataset(dataset, end);
});

const config = {...defaults, balance: 50};
const split = warmup + Math.floor((count - warmup) * 0.7);
const splitTime = end - (count - split) * interval;
const output = histories.map(({symbol, rows, funding}) => ({
  symbol,
  baseline: compareLinear(rows.slice(0, split), funding.filter(event => event.time < splitTime), config),
  holdout: compareLinear(rows, funding, config, {startIndex: split})
}));
console.log(JSON.stringify({
  source, interval: '5m', inputSha256: createHash('sha256').update(input).digest('hex'),
  start: end - count * interval, end, splitTime, warmup,
  baselineCandles: split - warmup, holdoutCandles: count - split, config, output
}, null, 2));
