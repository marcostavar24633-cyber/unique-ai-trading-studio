import {validateSnapshot} from './candles.mjs';
import {createPaper} from './paper.mjs';
import {sizeLong} from './risk.mjs';
import {tradeMetrics} from './trade-metrics.mjs';

export const manualPumpExit = Object.freeze({sl:0.03,activation:0.05,distance:0.03,activationTimeout:10800000});

export function randomReplayStart(rows, duration, {pump=false,maxHoldMinutes=0,random=Math.random}={}) {
  if (!Number.isSafeInteger(duration) || duration<=0 ||
      !Number.isSafeInteger(maxHoldMinutes) || maxHoldMinutes<0) {
    throw new RangeError('Некорректный таймфрейм или лимит времени.');
  }
  const exitTime=pump?manualPumpExit.activationTimeout:maxHoldMinutes*60000;
  const futureBars=1+Math.ceil(exitTime/duration);
  const last=rows.length-1-futureBars;
  if (last<0) throw new RangeError('Для случайного старта загрузите период с запасом свечей на выбранный сценарий выхода.');
  const first=Math.min(49,last);
  const sample=random();
  if (!Number.isFinite(sample) || sample<0 || sample>=1) throw new RangeError('Некорректное случайное значение.');
  return rows[first+Math.floor(sample*(last-first+1))][0];
}

export function createManualReplay(rows, duration, firstVisibleTime, settings, {fundingEvents=[], breakEven=false, maxHoldMinutes=0, pump=false}={}) {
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
  const engineOptions = {
    allowShort: !pump, futuresMargin: true, protectiveStops: !pump && breakEven ? 'breakEven' : false,
    pumpExit:pump?{...manualPumpExit,duration}:null,
  };
  const engine = createPaper(settings,undefined,engineOptions);
  let pending = null;
  let exitQueued = false;
  let comparison = null;
  const activeComparisons=new Set();
  const automaticExits=new Map();

  function queue(side, stop, target) {
    if (pending || cursor === rows.length - 1 || !engine.canEnter(rows[cursor][0] + duration)) {
      throw new Error('Вход недоступен. Проверьте позицию, остаток истории и лимиты.');
    }
    if (pump) {
      if (side!=='long') throw new RangeError('Сценарий Pump Pullback доступен для лонга.');
      pending={side};
      return;
    }
    const reference = rows[cursor][4];
    if (!['long', 'short'].includes(side) ||
        ![stop, target].every(level => Number.isFinite(level) && level > 0) ||
        !(side === 'long' ? stop < reference && reference < target : target < reference && reference < stop)) {
      throw new RangeError('Стоп и цель должны быть по разные стороны последней закрытой цены.');
    }
    pending = {side, stop, target};
  }

  function queueExit() {
    if (exitQueued || cursor===rows.length-1 || !engine.snapshot().position) {
      throw new Error('Для ручного выхода нужна открытая позиция и следующая свеча.');
    }
    exitQueued=true;
  }

  function cancelQueuedOrder() {
    if (pending) {
      pending=null;
      return 'entry';
    }
    if (exitQueued) {
      exitQueued=false;
      return 'exit';
    }
    return null;
  }

  function pumpOrder(open) {
    return {side:'long',stop:open*(1+settings.slippage)*(1-manualPumpExit.sl),target:Number.MAX_VALUE};
  }

  function pumpRisk(state) {
    const position=state.position;
    if (!position && (cursor===rows.length-1 || !engine.canEnter(rows[cursor][0]+duration))) return null;
    const reference=rows[cursor][4];
    const levels=pumpOrder(reference);
    const order=position ?? sizeLong(state.cash,reference,Math.abs(reference-levels.stop),settings,levels);
    if (!order) return null;
    const stop=order.initialStop??order.stop;
    const stopProceeds=order.qty*stop*(1-settings.slippage)*(1-settings.fee);
    return {estimated:!position,entry:order.entry,stop,qty:order.qty,notional:order.entry*order.qty,
      lossAtStop:order.cost-stopProceeds};
  }

  function step() {
    if (cursor === rows.length - 1) return 'end';
    const row = rows[cursor + 1];
    const tradeCount = engine.snapshot().trades;
    let order = pending;
    if (pump && order) {
      order=pumpOrder(row[1]);
    }
    const signal = order ? {side: order.side, risk: Math.abs(row[1] - order.stop), levels: order} : null;
    const settlement=funding.get(row[0]);
    if (exitQueued && pump) {
      comparison={shadow:createPaper(settings,engine.save(),engineOptions),manual:null,automatic:null};
      activeComparisons.add(comparison);
    }
    engine.step(row, signal, settlement, {manualExit:exitQueued});
    if (exitQueued && comparison) comparison.manual=engine.journal().at(-1);
    exitQueued=false;
    for (const item of activeComparisons) {
      item.shadow.step(row,null,settlement);
      if (!item.shadow.snapshot().position) {
        item.automatic=item.shadow.journal().at(-1);
        automaticExits.set(item.automatic.entryTime,item.automatic);
        item.shadow=null;
        activeComparisons.delete(item);
      }
    }
    const position=engine.snapshot().position;
    if(!pump&&position&&maxHoldMinutes>0&&row[0]+duration-position.entryTime>=maxHoldMinutes*60000){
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

  function runToComparisonExit() {
    if (!comparison?.shadow || pending || engine.snapshot().position) return 'idle';
    while (comparison.shadow && cursor<rows.length-1) step();
    return comparison.shadow?'end':'exit';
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

  function summarizeComparisons(journal) {
    const summary={completed:0,pending:0,manualPnl:0,automaticPnl:0};
    for (const trade of journal) {
      const automatic=automaticExits.get(trade.entryTime);
      if (!automatic) continue;
      summary.completed++;
      summary.manualPnl+=trade.pnl;
      summary.automaticPnl+=automatic.pnl;
    }
    for (const item of activeComparisons) {
      if (item.manual) summary.pending++;
    }
    return {...summary,difference:summary.manualPnl-summary.automaticPnl};
  }

  function view() {
    const state=engine.snapshot();
    const position=state.position;
    const journal=engine.journal().map(describeTrade);
    const metrics=tradeMetrics(journal);
    const summary={
      closedTrades:journal.length,closedPnl:metrics.netProfit,winRate:metrics.winRate,
      openPnl:position?state.equity-settings.balance-metrics.netProfit:null,
    };
    let exitPlan=null;
    if (pump && position) {
      const trailingActive=position.peak>=position.entry*(1+manualPumpExit.activation);
      const visibleClose=rows[cursor][0]+duration;
      exitPlan={
        trailingActive,
        timeoutPending:position.timeoutPending,
        minutesRemaining:trailingActive?null:
          Math.max(0,Math.ceil((position.entryTime+manualPumpExit.activationTimeout-visibleClose)/60000)),
      };
    }
    return {
      ...(pump?{pump:true,exitPlan,riskEstimate:pumpRisk(state),comparisonSummary:summarizeComparisons(journal),comparison:comparison?{
        manual:comparison.manual?describeTrade(comparison.manual):null,
        automatic:comparison.automatic?describeTrade(comparison.automatic):null,
        canAdvance:!!comparison.shadow && !pending && !position && cursor<rows.length-1,
      }:null}:{}),
      rows: rows.slice(Math.max(0, cursor - 299), cursor + 1),
      state,
      journal,summary,
      pending: !!pending,
      exitQueued,
      ended: cursor === rows.length - 1,
      canEnter: !pending && cursor < rows.length - 1 && engine.canEnter(rows[cursor][0] + duration)
    };
  }
  function journalCsv(symbol) {
    if (typeof symbol!=='string' || !/^[A-Z0-9/_-]+$/.test(symbol)) throw new RangeError('Некорректный символ для отчёта.');
    const header=['symbol','timeframe_minutes','profile','side','entry_utc','exit_utc','entry_price',
      'exit_price','initial_stop','quantity','net_pnl_usdt','net_r','favorable_r','exit_reason'];
    if (pump) header.push('auto_exit_utc','auto_exit_price','auto_net_pnl_usdt',
      'auto_exit_reason','manual_minus_auto_usdt');
    const records=engine.journal().map(describeTrade).map(trade=>{
      const record=[
        symbol,duration/60000,pump?'pump-pullback':'manual-levels',trade.side??'long',
        new Date(trade.entryTime).toISOString(),new Date(trade.exitTime).toISOString(),
        trade.entry,trade.exitPrice,trade.initialStop??trade.stop,trade.qty,trade.pnl,
        trade.netR,trade.favorableR,trade.reason,
      ];
      if (pump) {
        const automatic=automaticExits.get(trade.entryTime);
        if (automatic) record.push(new Date(automatic.exitTime).toISOString(),automatic.exitPrice,
          automatic.pnl,automatic.reason,trade.pnl-automatic.pnl);
        else record.push(null,null,null,null,null);
      }
      return record;
    });
    const csvRows=[header,...records].map(row=>row.map(value=>
      value===null?'':typeof value==='string'?'"'+value.replaceAll('"','""')+'"':String(value)).join(','));
    return csvRows.join('\r\n')+'\r\n';
  }
  return {queue, queueExit, cancelQueuedOrder, step, runToExit, runToComparisonExit, view, journalCsv};
}
