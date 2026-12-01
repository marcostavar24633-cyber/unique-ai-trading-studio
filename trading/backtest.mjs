import { createPaper, validateHistory } from './paper.mjs';
import { lookback, setupTrade, strategies, warmup } from './strategies.mjs';

export function advance(engine, rows, index, strategy) {
  const signal = engine.canEnter()
    ? setupTrade(rows.slice(Math.max(0, index - lookback), index), strategy)
    : null;
  engine.step(rows[index], signal);
}

function run(rows, config, strategy, start, end) {
  const engine = createPaper(config);
  for (let i = start; i < end; i++) advance(engine, rows, i, strategy);
  engine.finish();
  return engine.snapshot();
}

export function evaluate(rows, config) {
  validateHistory(rows);
  const split = Math.floor(rows.length * .7);
  if (split - warmup < 20 || rows.length - split < 20) {
    throw new RangeError('Для разделения истории нужно минимум 100 закрытых свечей');
  }
  const training = Object.keys(strategies)
    .map(strategy => ({ strategy, ...run(rows, config, strategy, warmup, split) }))
    .sort((a, b) => b.equity - a.equity);
  const winner = training.find(result => result.trades > 0);
  return { split, training, winner: winner?.strategy,
    control: winner && run(rows, config, winner.strategy, split, rows.length) };
}
