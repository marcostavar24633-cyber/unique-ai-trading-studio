import {validateSnapshot} from './candles.mjs';
import {createPaper} from './paper.mjs';

export function createManualReplay(rows, duration, firstVisibleTime, settings, {fundingEvents=[], breakEven=false, maxHoldMinutes=0}={}) {
  const end = rows.at(-1)?.[0] + duration;
  validateSnapshot(rows, duration, end, 2);
  let cursor = rows.findIndex(([time]) => time === firstVisibleTime);
  if (cursor < 0 || cursor >= rows.length - 1) throw new RangeError('После даты старта должна быть хотя бы одна свеча.');
  if (typeof breakEven!=='boolean'||!Number.isSafeInteger(maxHoldMinutes)||maxHoldMinutes<0) {
    throw new RangeError('Лимит позиции задаётся целым числом минут.');
  }
  const funding=new Map();
  for(const event of fundingEvents){
    if (!Number.isSafeInteger(event?.time)||event.time<rows[0][0]||event.time>=end||
        (event.time-rows[0][0])%duration!==0||funding.has(event.time)||
        !Number.isFinite(event.rate)||!Number.isFinite(event.markPrice)||event.markPrice<=0) {
      throw new RangeError('Некорректное событие финансирования.');
    }
    funding.set(event.time,event);
  }
  const engine = createPaper(settings, undefined, {
    allowShort: true, futuresMargin: true, protectiveStops: breakEven ? 'breakEven' : false
  });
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
    engine.step(row, signal, funding.get(row[0]));
    const position=engine.snapshot().position;
    if(position&&maxHoldMinutes>0&&row[0]+duration-position.entryTime>=maxHoldMinutes*60000){
      engine.finish('Лимит времени');
    }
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

  function describeTrade(trade) {
    const {side,entry,exitPrice,entryTime,exitTime,initialStop=trade.stop,qty,pnl,reason}=trade;
    const sign=side==='short'?-1:1;
    const risk=Math.abs(entry-initialStop);
    const rawExit=exitPrice/(1-sign*settings.slippage);
    let favorableR=Math.max(0,sign*(rawExit-entry)/risk);
    const start=(entryTime-rows[0][0])/duration;
    const endIndex=(exitTime-rows[0][0])/duration;
    for(let i=start;i<endIndex+Number(reason==='Лимит времени');i++){
      favorableR=Math.max(favorableR,sign*(rows[i][sign===1?2:3]-entry)/risk);
    }
    return {...trade,favorableR,netR:pnl/(qty*risk)};
  }

  function view() {
    return {
      rows: rows.slice(Math.max(0, cursor - 299), cursor + 1),
      state: engine.snapshot(),
      journal: engine.journal().map(describeTrade),
      pending: !!pending,
      ended: cursor === rows.length - 1,
      canEnter: !pending && cursor < rows.length - 1 && engine.canEnter(rows[cursor][0] + duration)
    };
  }
  return {queue, step, runToExit, view};
}
