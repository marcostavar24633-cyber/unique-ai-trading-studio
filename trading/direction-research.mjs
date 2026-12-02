import { validateSnapshot } from './candles.mjs';

// Each decision uses candles through the previous close. One-bar long trades
// open and close on the next candle, so simulated positions never overlap.
export function evaluateDirectionModel(rows, { duration, cutoff, trainBars, fee = 0.001, slippage = 0.0005 } = {}) {
  if (!Array.isArray(rows) || rows.length > 10000 || !Number.isSafeInteger(trainBars) ||
      trainBars < 50 || ![fee, slippage].every(value => Number.isFinite(value) && value >= 0 && value <= 0.05)) {
    throw new RangeError('Invalid direction research configuration');
  }
  validateSnapshot(rows, duration, cutoff, trainBars + 20);
  const samples = rows.slice(5).map((row, index) => {
    const previous = rows[index + 4];
    const netReturn = row[4] * (1 - slippage) * (1 - fee) / (row[1] * (1 + slippage) * (1 + fee)) - 1;
    if (!Number.isFinite(netReturn) || netReturn <= -1) throw new RangeError('Invalid direction research return');
    return {
      features: [
        Math.log(previous[4]) - Math.log(rows[index + 3][4]),
        Math.log(previous[4]) - Math.log(rows[index][1]),
        Math.log(previous[2]) - Math.log(previous[3]),
      ],
      netReturn,
    };
  });
  const split = trainBars - 5;
  const training = samples.slice(0, split);
  const means = [0, 1, 2].map(i => training.reduce((sum, row) => sum + row.features[i], 0) / split);
  const scales = means.map((mean, i) => Math.sqrt(training.reduce((sum, row) => sum + (row.features[i] - mean) ** 2, 0) / split) || 1);
  const features = row => [1, ...row.features.map((value, i) => (value - means[i]) / scales[i])];
  // Fixed logistic model. Scaling and coefficients are fitted on training observations only.
  const weights = [0, 0, 0, 0];
  const probability = input => 1 / (1 + Math.exp(-input.reduce((sum, value, i) => sum + value * weights[i], 0)));
  const design = training.map(row => ({ input: features(row), target: Number(row.netReturn > 0) }));
  for (let step = 0; step < 100; step++) {
    const gradient = [0, 0, 0, 0];
    for (const { input, target } of design) {
      const error = probability(input) - target;
      for (let i = 0; i < gradient.length; i++) gradient[i] += error * input[i];
    }
    for (let i = 0; i < weights.length; i++) weights[i] -= 0.1 * gradient[i] / split;
  }
  const control = samples.slice(split).map((row, index) => {
    const score = probability(features(row));
    if (!Number.isFinite(score)) throw new RangeError('Invalid direction research observation');
    return { time: rows[trainBars + index][0], score, netReturn: row.netReturn };
  });
  const summarize = orders => {
    const equity = orders.reduce((balance, order) => balance * (1 + order.netReturn), 1);
    if (!Number.isFinite(equity)) throw new RangeError('Direction research equity overflow');
    return { closedTrades: orders.length, returnFraction: equity - 1 };
  };
  const selected = control.filter(row => row.score >= 0.5);
  const model = summarize(selected);
  const cash = { closedTrades: 0, returnFraction: 0 };
  return {
    version: 'logistic-direction-v1', trainBars, cutoff, fee, slippage, means, scales, weights,
    controlStart: rows[trainBars][0], control,
    model, baseline: summarize(control), cash,
    selection: {
      frequency: selected.length / control.length,
      profitableFraction: selected.length ? selected.filter(row => row.netReturn > 0).length / selected.length : null,
      returnVsCash: model.returnFraction - cash.returnFraction,
    },
  };
}
