import {validateSnapshot} from './candles.mjs';
import {createPaper} from './paper.mjs';

export function createManualReplay(rows, duration, firstVisibleTime, settings) {
  const end = rows.at(-1)?.[0] + duration;
  validateSnapshot(rows, duration, end, 2);
  let cursor = rows.findIndex(([time]) => time === firstVisibleTime);
  if (cursor < 0 || cursor >= rows.length - 1) throw new RangeError('После даты старта должна быть хотя бы одна свеча.');
  const engine = createPaper(settings, undefined, {allowShort: true, futuresMargin: true});
  let pending = null;

  function queue(side, stop, target) {
    if (pending || cursor === rows.length - 1 || !engine.canEnter(rows[cursor][0] + duration)) {
      throw new Error('Вход недоступен. Проверьте позицию, остаток истории и лимиты.');
    }
    const reference = rows[cursor][4];
    if (!['long', 'short'].includes(side) ||
        ![stop, target].every(level => Number.isFinite(level) && level > 0) ||
        !(side === 'long' ? stop < reference && reference < target : target < reference && reference < stop)) {
      throw new RangeError('Стоп и цель должны быть по разные стороны последней закрытой цены.');
    }
    pending = {side, stop, target};
  }

  function step() {
    if (cursor === rows.length - 1) return 'end';
    const row = rows[cursor + 1];
    const tradeCount = engine.snapshot().trades;
    const order = pending;
    const signal = order ? {side: order.side, risk: Math.abs(row[1] - order.stop), levels: order} : null;
    engine.step(row, signal);
    cursor++;
    pending = null;
    const state = engine.snapshot();
    if (state.trades > tradeCount) return 'exit';
    if (order && !state.position) return 'rejected';
    return 'step';
  }

  function runToExit() {
    if (!pending && !engine.snapshot().position) return 'idle';
    let result;
    do {
      result = step();
    } while (result === 'step');
    return result;
  }

  function view() {
    return {
      rows: rows.slice(Math.max(0, cursor - 299), cursor + 1),
      state: engine.snapshot(),
      journal: engine.journal(),
      pending: !!pending,
      ended: cursor === rows.length - 1,
      canEnter: !pending && cursor < rows.length - 1 && engine.canEnter(rows[cursor][0] + duration)
    };
  }
  return {queue, step, runToExit, view};
}
