import { advance } from './backtest.mjs';
import { validateHistory } from './candles.mjs';
import { createPaper, defaults } from './paper.mjs';
import { lookback, strategies } from './strategies.mjs';

const duration = 5 * 60000;
export const entryDecisions = Object.freeze([
  'marketDataBlocked', 'accountBlocked', 'noSignal', 'invalidOrder', 'approvalRejected', 'entered',
]);

function timestamp(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validateSession({ version, interval, startedAt, symbol, strategy }) {
  if (version !== 1 || interval !== '5' || !timestamp(startedAt) ||
      typeof symbol !== 'string' || !/^[A-Z0-9]+USDT$/.test(symbol) || !Object.hasOwn(strategies, strategy)) {
    throw new RangeError('Некорректные параметры наблюдения');
  }
}

function firstOpen(startedAt) {
  return (Math.floor(startedAt / duration) + 1) * duration;
}

function validateTimeline({ journal, position }, firstBar) {
  let previousExit = firstBar - duration;
  for (const { entryTime, exitTime } of journal) {
    // The engine can close an entry on its own candle, then enter on a later candle.
    if (entryTime <= previousExit || entryTime % duration !== 0 || exitTime % duration !== 0) {
      throw new RangeError('Журнал содержит повторную, пересекающуюся или несогласованную со свечами сделку');
    }
    previousExit = exitTime;
  }
  if (position && (position.entryTime <= previousExit || position.entryTime % duration !== 0)) {
    throw new RangeError('Время открытой позиции расходится с журналом или свечами');
  }
}

export function createForward({ symbol = 'ETHUSDT', strategy = 'base', startedAt, interval = '5', config = { ...defaults, balance: 50 } }) {
  const state = { version: 1, interval, symbol, strategy, startedAt, config: { ...defaults, ...config }, lastTime: null };
  validateSession(state);
  return { ...state, checkpoint: createPaper(state.config).save() };
}

export function nextForwardTime(state) {
  return state.lastTime === null ? firstOpen(state.startedAt) : state.lastTime + duration;
}

// Supply the same symbol's normalized spot history, ending at or after the cutoff.
// All changes are local until the caller persists the returned record.
export function advanceForward(state, rows, cutoff, {entryAllowed = () => true, onEntryDecision} = {}) {
  if (typeof entryAllowed !== 'function') throw new TypeError('Invalid entry policy');
  validateSession(state);
  const { lastTime, checkpoint } = state;
  if (!state.config || !checkpoint || checkpoint.lastTime !== (lastTime ?? -1) ||
      (lastTime !== null && (!timestamp(lastTime) || lastTime % duration !== 0 || lastTime < firstOpen(state.startedAt)))) {
    throw new RangeError('Состояние счёта расходится с отметкой обработанной свечи');
  }
  if (!timestamp(cutoff) || cutoff < state.startedAt) throw new RangeError('Некорректное время отсечения');
  const engine = createPaper(state.config, checkpoint);
  validateTimeline(checkpoint, firstOpen(state.startedAt));
  const first = nextForwardTime(state);
  const end = Math.floor(cutoff / duration) * duration;
  if (first >= end) return state;

  const start = first - lookback * duration;
  const window = rows.filter(([time]) => time >= start && time < end);
  validateHistory(window);
  if (window.length !== (end - start) / duration || window.some(([time], i) => time !== start + i * duration)) {
    throw new RangeError('Для продолжения нужна непрерывная история с 300 предыдущими свечами');
  }
  for (let i = lookback; i < window.length; i++) {
    const decision = advance(engine, window, i, state.strategy, {allowEntry: entryAllowed(window[i][0]) === true});
    onEntryDecision?.(decision);
  }
  return { ...state, lastTime: end - duration, checkpoint: engine.save() };
}
