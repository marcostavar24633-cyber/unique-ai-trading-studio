import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {validateSnapshot} from '../trading/candles.mjs';
import {alignResearchFunding} from '../trading/history-download.mjs';
import {compareLinear} from '../trading/linear-backtest.mjs';
import {defaults} from '../trading/paper.mjs';
import {warmup} from '../trading/strategies.mjs';

const [path, mode, ...extra] = process.argv.slice(2);
const compareMinuteEntry = mode === '--compare-minute-entry';
const interval = compareMinuteEntry ? 60000 : 300000;
const count = compareMinuteEntry ? 14 * 1440 : 90 * 288;
const intervalLabel = compareMinuteEntry ? '1m' : '5m';
const source = 'Bybit Linear';
const symbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];

function validateDataset(dataset, end) {
  const {symbol, start, rows, markPriceRows, fundingEvents} = dataset;
  if (dataset.source !== source || dataset.interval !== intervalLabel || dataset.end !== end ||
      start !== end - count * interval || rows?.length !== count ||
      markPriceRows?.length !== count || !Array.isArray(markPriceRows) ||
      !Array.isArray(rows) || markPriceRows.some(row => !Array.isArray(row) || row.length !== 5)) {
    throw new Error(symbol + ': invalid history metadata or row count');
  }
  validateSnapshot(rows, interval, end, count);
  validateSnapshot(markPriceRows.map(row => [...row, 0]), interval, end, count);
  const funding = alignResearchFunding(dataset, markPriceRows, fundingEvents);
  if (funding.some((event, index) => event.markPrice !== fundingEvents[index].markPrice)) {
    throw new Error(symbol + ': funding Mark Price does not match the candle open');
  }
  return {symbol, rows, funding};
}

if (!path || (mode !== undefined && !['--tune-target-cost', '--compare-stop-cooldown', '--compare-execution-costs', '--compare-signal-intervals', '--diagnose-pullback', '--compare-pullback-entry', '--compare-minute-entry'].includes(mode)) || extra.length) {
  throw new Error('Usage: node scripts/compare-linear-history.mjs <bybit-linear-history.json> [--tune-target-cost | --compare-stop-cooldown | --compare-execution-costs | --compare-signal-intervals | --diagnose-pullback | --compare-pullback-entry | --compare-minute-entry]');
}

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
const runBaseline = ({rows, funding}, minTargetCostMultiple = 0) =>
  compareLinear(rows.slice(0, split), funding.filter(event => event.time < splitTime),
    config, {minTargetCostMultiple});

let targetCostFilter;
let filteredBaselines;
if (mode === '--tune-target-cost') {
  const candidates = [1, 2].map(multiple => {
    const results = histories.map(history => runBaseline(history, multiple));
    const runs = results.flat();
    return {multiple, results, totalNetPnl: runs.reduce((sum, row) => sum + row.metrics.netProfit, 0)};
  });
  const selected = candidates.reduce((best, candidate) =>
    candidate.totalNetPnl > best.totalNetPnl ? candidate : best);
  targetCostFilter = {
    selectedMultiple: selected.multiple,
    candidates: candidates.map(({multiple, totalNetPnl}) => ({multiple, totalNetPnl})),
    selection: 'Highest aggregate net P/L on baseline only; ties use the lower threshold'
  };
  filteredBaselines = selected.results;
}

// Keep the target filter fixed while measuring the effect of the pause.
const stopCooldown = mode === '--compare-stop-cooldown'
  ? {minTargetCostMultiple: 2, stopCooldownCandles: 6}
  : undefined;

const executionCosts = mode === '--compare-execution-costs' ? {
  minTargetCostMultiple: 2,
  scenarios: [
    {id: 'frictionless', fee: 0, slippage: 0},
    {id: 'taker-0bps', fee: 0.00055, slippage: 0},
    {id: 'taker-2bps', fee: 0.00055, slippage: 0.0002},
    {id: 'taker-5bps', fee: 0.00055, slippage: 0.0005},
    {id: 'project-default', fee: config.fee, slippage: config.slippage}
  ]
} : undefined;

const signalIntervals = mode === '--compare-signal-intervals' ? {
  executionMinutes: 5, signalMinutes: [5, 15], minTargetCostMultiple: 2,
  config: {...config, fee: 0.00055, slippage: 0.0002}
} : undefined;

const comparePullbackEntry = mode === '--compare-pullback-entry';
const pullbackDiagnostics = mode === '--diagnose-pullback' || comparePullbackEntry ? {
  executionMinutes: 5, signalMinutes: 15, minTargetCostMultiple: 2,
  config: {...config, fee: 0.00055, slippage: 0.0002},
  ...(comparePullbackEntry ? {entryRule: 'Signal close strictly below the previous 15-minute candle low'} : {}),
  excursionMethod: 'Full candles while open and observed exit price level; exclude unknown exit candle extremes'
} : undefined;

const minuteEntryComparison = compareMinuteEntry ? {
  executionMinutes: 1, signalMinutes: 15, confirmationMinutes: 5, minTargetCostMultiple: 2,
  config: {...config, fee: 0.00055, slippage: 0.0002}
} : undefined;

const output = histories.map((history, index) => {
  const {symbol, rows, funding} = history;
  if (minuteEntryComparison) {
    return {
      symbol,
      minuteEntryResults: ['immediate','price','macd'].map(minuteEntry => ({
        minuteEntry,
        result: compareLinear(rows, funding, minuteEntryComparison.config, {
          minTargetCostMultiple: minuteEntryComparison.minTargetCostMultiple,
          signalIntervalMinutes: 15, diagnosePullback: true, minuteEntry
        })[0]
      }))
    };
  }
  if (pullbackDiagnostics) {
    const runPullback = requirePullbackBreakdown => compareLinear(rows, funding, pullbackDiagnostics.config, {
      startIndex: comparePullbackEntry ? warmup : split,
      minTargetCostMultiple: pullbackDiagnostics.minTargetCostMultiple,
      signalIntervalMinutes: pullbackDiagnostics.signalMinutes,
      diagnosePullback: true, requirePullbackBreakdown
    })[0];
    if (comparePullbackEntry) {
      return {symbol, pullbackBaseline: runPullback(false), pullbackBreakdown: runPullback(true)};
    }
    return {symbol, pullbackHoldout: runPullback(false)};
  }
  if (signalIntervals) {
    return {
      symbol,
      signalIntervalHoldout: signalIntervals.signalMinutes.map(signalIntervalMinutes => ({
        signalIntervalMinutes,
        results: compareLinear(rows, funding, signalIntervals.config, {
          startIndex: split, minTargetCostMultiple: signalIntervals.minTargetCostMultiple,
          signalIntervalMinutes
        })
      }))
    };
  }
  if (executionCosts) {
    return {
      symbol,
      executionCostHoldout: executionCosts.scenarios.map(({id, fee, slippage}) => ({
        id,
        results: compareLinear(rows, funding, {...config, fee, slippage}, {
          startIndex: split, minTargetCostMultiple: executionCosts.minTargetCostMultiple
        })
      }))
    };
  }
  if (stopCooldown) {
    const run = (startIndex, segment, events, stopCooldownCandles) =>
      compareLinear(segment, events, config, {
        startIndex, minTargetCostMultiple: stopCooldown.minTargetCostMultiple, stopCooldownCandles
      });
    const earlyRows = rows.slice(0, split);
    const earlyFunding = funding.filter(event => event.time < splitTime);
    return {
      symbol,
      baseline: run(warmup, earlyRows, earlyFunding, 0),
      holdout: run(split, rows, funding, 0),
      cooldownBaseline: run(warmup, earlyRows, earlyFunding, stopCooldown.stopCooldownCandles),
      cooldownHoldout: run(split, rows, funding, stopCooldown.stopCooldownCandles)
    };
  }
  const baseline = runBaseline(history);
  const holdout = compareLinear(rows, funding, config, {startIndex: split});
  if (!targetCostFilter) return {symbol, baseline, holdout};
  return {
    symbol, baseline, holdout,
    filteredBaseline: filteredBaselines[index],
    filteredHoldout: compareLinear(rows, funding, config, {
      startIndex: split, minTargetCostMultiple: targetCostFilter.selectedMultiple
    })
  };
});
console.log(JSON.stringify({
  source, interval: intervalLabel, inputSha256: createHash('sha256').update(input).digest('hex'),
  start: end - count * interval, end, warmup,
  ...(comparePullbackEntry || compareMinuteEntry
    ? {evaluationStart: Math.ceil((end-count*interval)/900000)*900000 + warmup*900000}
    : {splitTime, baselineCandles: split - warmup, holdoutCandles: count - split}),
  config, targetCostFilter, stopCooldown, executionCosts, signalIntervals, pullbackDiagnostics, minuteEntryComparison, output
}, null, 2));
