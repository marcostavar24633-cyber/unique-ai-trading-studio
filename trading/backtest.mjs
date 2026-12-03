import { tradeMetrics } from './trade-metrics.mjs';
import { fifteenMinuteSignals, validateHistory } from './candles.mjs';
import { createPaper } from './paper.mjs';
import { lookback, setupTrade, strategies, warmup } from './strategies.mjs';

export function advance(engine, rows, index, strategy, {allowEntry = true, signalHistory} = {}) {
  const end = signalHistory ? signalHistory.closeIndices.get(rows[index][0]) : index;
  const candles = signalHistory?.candles ?? rows;
  const canEnter = allowEntry === true && end !== undefined && engine.canEnter(rows[index][0]);
  const signal = canEnter
    ? setupTrade(candles.slice(Math.max(0, end - lookback), end), strategy)
    : null;
  const decision = engine.step(rows[index], signal);
  if (allowEntry !== true) return 'marketDataBlocked';
  if (end === undefined) return 'noSignal';
  return signal ? decision : canEnter ? 'noSignal' : 'accountBlocked';
}

function run(rows, config, strategy, start, end, { includeJournal = false, approveEntry, signalHistory } = {}) {
  const engine = createPaper(config, undefined, { approveEntry });
  for (let i = start; i < end; i++) advance(engine, rows, i, strategy, {signalHistory});
  engine.finish();
  const journal = engine.journal();
  return { ...engine.snapshot(), metrics: tradeMetrics(journal), ...(includeJournal ? { journal } : {}) };
}

export function evaluate(rows, config) {
  validateHistory(rows);
  const split = Math.floor(rows.length * .7);
  if (split - warmup < 20 || rows.length - split < 20) {
    throw new RangeError('Для разделения истории нужно минимум 100 закрытых свечей');
  }
  return evaluateWindow(rows, config, warmup, split, rows.length);
}

function evaluateWindow(rows, config, trainStart, split, end) {
  const training = Object.keys(strategies)
    .map(strategy => ({ strategy, ...run(rows, config, strategy, trainStart, split) }))
    .sort((a, b) => b.equity - a.equity);
  const winner = training.find(result => result.trades > 0);
  return { split, training, winner: winner?.strategy,
    control: winner && run(rows, config, winner.strategy, split, end) };
}


export function walkForward(rows, config) {
  validateHistory(rows);
  const available = rows.length - warmup;
  if (available < 100) {
    throw new RangeError('Для пошаговой проверки нужно минимум 150 закрытых свечей');
  }
  const boundary = block => warmup + Math.floor(available * block / 5);
  return [2, 3, 4].map(block => {
    const trainStart = boundary(block - 2);
    const start = boundary(block);
    const end = boundary(block + 1);
    const { winner, control } = evaluateWindow(rows, config, trainStart, start, end);
    return { trainStart, start, end, winner, control };
  });
}

 // Fixed strategies evaluated on identical unseen windows, without selecting on control results.
export function compareFixedStrategies(rows, config, {signal15m = false, includeJournal, approveEntry} = {}) {
  validateHistory(rows);
  const available = rows.length - warmup;
  if (available < 100) throw new RangeError('Для сравнения нужно минимум 150 закрытых свечей');
  const boundary = block => warmup + Math.floor(available * block / 5);
  const signalHistory = signal15m ? fifteenMinuteSignals(rows,300_000) : undefined;
  return Object.keys(strategies).map(strategy => ({
    strategy,
    windows: [2,3,4].map(block => ({
      start: boundary(block), end: boundary(block+1),
      ...run(rows, config, strategy, boundary(block), boundary(block+1), {includeJournal,approveEntry,signalHistory})
    }))
  }));
}
