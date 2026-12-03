import { tradeMetrics } from './trade-metrics.mjs';
import { validateHistory } from './candles.mjs';
import { createPaper } from './paper.mjs';
import { lookback, setupTrade, strategies, warmup } from './strategies.mjs';

export function advance(engine, rows, index, strategy, {allowEntry = true} = {}) {
  const signal = allowEntry === true && engine.canEnter(rows[index][0])
    ? setupTrade(rows.slice(Math.max(0, index - lookback), index), strategy)
    : null;
  engine.step(rows[index], signal);
}

function run(rows, config, strategy, start, end, { includeJournal = false, approveEntry } = {}) {
  const engine = createPaper(config, undefined, { approveEntry });
  for (let i = start; i < end; i++) advance(engine, rows, i, strategy);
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
export function compareFixedStrategies(rows, config, options) {
  validateHistory(rows);
  const available = rows.length - warmup;
  if (available < 100) throw new RangeError('Для сравнения нужно минимум 150 закрытых свечей');
  const boundary = block => warmup + Math.floor(available * block / 5);
  return Object.keys(strategies).map(strategy => ({
    strategy,
    windows: [2,3,4].map(block => ({
      start: boundary(block), end: boundary(block+1),
      ...run(rows, config, strategy, boundary(block), boundary(block+1), options)
    }))
  }));
}
