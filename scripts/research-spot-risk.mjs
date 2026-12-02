import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { advance } from '../trading/backtest.mjs';
import { validateSnapshot } from '../trading/candles.mjs';
import { createPaper, defaults } from '../trading/paper.mjs';
import { warmup } from '../trading/strategies.mjs';
import { optimizeWalkForward } from '../trading/walk-forward-optimizer.mjs';

const [path, profile = 'standard', ...extra] = process.argv.slice(2);
if (!path || extra.length || !['standard', 'extended'].includes(profile)) {
  throw new Error('Usage: node scripts/research-spot-risk.mjs <candles.json> [standard|extended]');
}

const { cutoff, data } = JSON.parse(await readFile(path, 'utf8'));
const duration = 15 * 60_000;
const symbols = Object.keys(data ?? {}).sort();
if (!symbols.length || symbols.length > 30 || !symbols.every(symbol => /^[A-Z0-9]{2,26}USDT$/.test(symbol))) {
  throw new RangeError('Expected normalized Spot USDT histories');
}
const windows = profile === 'extended'
  ? { trainBars: 600, validationBars: 300, stepBars: 300, holdoutBars: 900 }
  : { trainBars: 300, validationBars: 100, stepBars: 100, holdoutBars: 250 };
const settings = {
  candidates: [0.0025, 0.005, 0.0075].map(risk => ({ risk })),
  baselineParameters: { risk: 0.005 },
  ...windows,
  warmupBars: warmup,
  minTrades: 3,
};
const config = { ...defaults, balance: 50 };
const minimum = settings.trainBars + settings.validationBars + settings.holdoutBars + warmup;
const histories = Object.fromEntries(symbols.map(symbol => [symbol, validateSnapshot(data[symbol], duration, cutoff, minimum)]));
const sha256 = createHash('sha256').update(JSON.stringify(histories)).digest('hex');

function evaluate(sample, { risk }, { warmup: previous }) {
  const engine = createPaper({ ...config, risk });
  const candles = [...previous, ...sample];
  for (let index = previous.length; index < candles.length; index++) advance(engine, candles, index, 'base');
  engine.finish();
  const result = engine.snapshot();
  return { returnFraction: result.equity / config.balance - 1, maxDrawdown: result.maxDrawdown, closedTrades: result.trades };
}

const results = Object.fromEntries(symbols.map(symbol => [
  symbol, optimizeWalkForward(histories[symbol], { ...settings, evaluate }),
]));
console.log(JSON.stringify({ strategy: 'base', profile, duration, cutoff, sha256, config, settings, results }, null, 2));
