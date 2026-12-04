import {DAY, STEP, trailAfterClose, marginAccount, pumpTradingDay} from './pump-pullback.mjs';

export function validatePumpRiskSettings(variant) {
  const {startingBalance=10_000, allocation=0.2, exposure=0.6, maxPositions=2, sl=0, activationTimeout=0, riskPerTrade, maxEntriesPerDay, sessionLossLimit}=variant;
  if (!Number.isFinite(startingBalance) || startingBalance<=0 ||
      !Number.isFinite(allocation) || allocation<=0 || allocation>1 ||
      !Number.isFinite(exposure) || exposure<=0 || exposure>1 ||
      (sessionLossLimit!==undefined && (!Number.isFinite(sessionLossLimit) || sessionLossLimit<=0 || sessionLossLimit>=1)) ||
      (maxEntriesPerDay!==undefined && (!Number.isSafeInteger(maxEntriesPerDay) || maxEntriesPerDay<1)) ||
      !Number.isSafeInteger(maxPositions) || maxPositions<1 ||
      !Number.isFinite(sl) || sl<0 || sl>=1 ||
      (riskPerTrade!==undefined && (!Number.isFinite(riskPerTrade) || riskPerTrade<=0 || riskPerTrade>1 || sl<=0)) ||
      !Number.isSafeInteger(activationTimeout) || activationTimeout<0 || activationTimeout%STEP ||
      (activationTimeout>0 && (!Number.isFinite(variant.activation) || variant.activation<=0))) {
    throw new RangeError('Invalid pump portfolio risk settings');
  }
}

export function replayPump(candidates, variant, end, {keepOpen=false, onEvent=()=>{}}={}) {
  validatePumpRiskSettings(variant);
  const fee = 0.00055, slippage = variant.slippage ?? 0.0005;
  const starting = variant.startingBalance ?? 10_000, trades = [], positions = [];
  const daily = new Map();
  const hasDailyLimit = variant.maxEntriesPerDay!==undefined;
  let lastEntryDay, entriesToday=0;
  let cash = starting, watermark = starting, drawdown = 0, admission = 0, halted = false;
  const equityFloor = variant.sessionLossLimit===undefined ? null : starting*(1-variant.sessionLossLimit);
  let entriesBlocked=false;
  function checkSessionLoss(time,equity) {
    if (equityFloor===null || entriesBlocked || equity>equityFloor) return;
    entriesBlocked=true;
    onEvent({state:'SESSION LOSS LIMIT',time,equity,equityFloor});
  }
  function account(field = 'mark') {
    return marginAccount(cash,positions.map(p => ({...p,mark:p[field]})));
  }
  function close(p, time, price, reason, portion = 1) {
    const quantity = p.qty * portion;
    const value = price * (1-slippage);
    const exitFee = quantity * value * fee;
    cash += quantity * (value-p.entry) - exitFee;
    p.pnl += quantity * (value-p.entry) - exitFee;
    p.qty -= quantity;
    onEvent({state:portion===1?'EXIT':'PARTIAL',time,symbol:p.symbol,impulse:p.impulse,price:value,reason});
    if (portion === 1) {
      positions.splice(positions.indexOf(p),1);
      const {symbol,entryTime,entry,margin,pnl,mae,mfe,fundingPaid} = p;
      trades.push({symbol,entryTime,exitTime:time,entry,exit:value,margin,pnl,mae,mfe,fundingPaid,reason,roi:pnl/margin});
    }
  }
  let index = 0;
  let time = candidates[0]?.time ?? end;
  while (time < end) {
    for (const p of [...positions]) {
      const row = p.bars.get(time), mark = p.marks.get(time);
      if (!row || !mark) {
        close(p,time,p.mark,'censored');
        continue;
      }
      p.mark = mark[1];
      p.adverse = mark[3];
      const rate = p.funding.get(time);
      if (rate !== undefined) {
        const flow = -p.qty * p.mark * rate;
        cash += flow;
        p.pnl += flow;
        p.fundingPaid -= flow;
      }
    }
    function liquidate(field) {
      if (!account(field).liquidated) return;
      for (const p of [...positions]) close(p,time,p[field],'liquidation');
      cash = Math.max(0,cash);
      halted = true;
    }
    liquidate('mark');
    // A timeout decided on the previous close executes before new entries and intrabar moves.
    for (const p of [...positions]) {
      if (p.timeoutPending) close(p,time,p.bars.get(time)[1],'activation-timeout');
    }
    while (candidates[index]?.time === time) {
      const c = candidates[index++];
      const row = c.bars.get(time), mark = c.marks.get(time);
      const reject = reason => {
        if (variant.logRejectedEntries===true) {
          onEvent({state:'ENTRY REJECTED',time,symbol:c.symbol,impulse:c.impulse,reason});
        }
      };
      if (!row || !mark) { reject('missing-market-data'); continue; }
      if (halted) { reject('portfolio-halted'); continue; }
      if (positions.some(p => p.symbol === c.symbol)) { reject('symbol-already-open'); continue; }
      if (positions.length >= (variant.maxPositions ?? 2)) { reject('position-limit'); continue; }
      const day = hasDailyLimit ? pumpTradingDay(time) : undefined;
      if (day!==lastEntryDay) {
        lastEntryDay=day;
        entriesToday=0;
      }
      if (hasDailyLimit && entriesToday>=variant.maxEntriesPerDay) { reject('daily-entry-limit'); continue; }
      const ledger = account();
      checkSessionLoss(time,ledger.equity);
      if (entriesBlocked) { reject('session-loss-limit'); continue; }
      // Cap filled notional by observed prior M5 turnover as well as portfolio margin.
      const prior = c.bars.get(time-STEP);
      const lossPerNotional = 1+fee - (1-(variant.sl ?? 0))*(1-slippage)*(1-fee);
      const riskCap = variant.riskPerTrade===undefined ? Infinity : ledger.equity*variant.riskPerTrade/lossPerNotional;
      const notional = Math.min(ledger.equity * (variant.allocation ?? 0.2) * 5,(prior?.[6] ?? 0)*0.01,riskCap);
      if (!(notional >= 10)) { reject('minimum-notional'); continue; }
      if (ledger.initial + notional/5 > ledger.equity*(variant.exposure ?? 0.6) ||
          ledger.available < notional/5 + notional*fee) {
        reject('margin-limit');
        continue;
      }
      const tier = c.tiers?.find(t=>notional<=t.limit);
      if (tier && tier.maxLeverage<5) { reject('leverage-limit'); continue; }
      const entry = row[1]*(1+slippage);
      if (entry >= c.peak || entry <= c.base) { reject('outside-impulse'); continue; }
      if (entry > prior[4]*1.01) { reject('entry-price-gap'); continue; }
      const p = {...c,entryTime:time,entry,qty:notional/entry,mark:mark[1],adverse:mark[3],
        margin:notional/5,peak:entry,stop:variant.sl ? entry*(1-variant.sl) : -Infinity,
        fee,pnl:-notional*fee,mae:0,mfe:0,fundingPaid:0};
      cash += p.pnl;
      positions.push(p);
      admission++;
      entriesToday++;
      onEvent({state:'LONG',time,symbol:p.symbol,impulse:p.impulse,price:entry,quantity:p.qty});
    }
    // Simultaneous mark lows are a conservative stress approximation.
    if (positions.length) {
      const stressed = account('adverse').equity;
      drawdown = Math.max(drawdown,1-stressed/watermark);
    }
    for (const p of positions) {
      const [,open,high,low] = p.bars.get(time);
      p.mae = Math.min(p.mae,low/p.entry-1);
      p.mfe = Math.max(p.mfe,high/p.entry-1);
    }
    liquidate('adverse');
    if (variant.emergency && account('adverse').equity <= watermark*(1-variant.emergency)) {
      for (const p of [...positions]) close(p,time,p.adverse,'portfolio-stop');
      halted = true;
    }
    for (const p of [...positions]) {
      const [,open,high,low,settle] = p.bars.get(time);
      const mark = p.marks.get(time);
      const target = p.entry*(1+(variant.tp ?? Infinity));
      if (low <= p.stop) close(p,time,Math.min(open,p.stop),'stop');
      else if (high >= target) close(p,time,target,'take-profit');
      else {
        if (variant.partial && !p.trimmed && high >= p.entry*(1+variant.partial)) {
          close(p,time,p.entry*(1+variant.partial),'partial',0.5);
          p.trimmed = true;
        }
        if (variant.timeLimit && time + STEP - p.entryTime >= variant.timeLimit) close(p,time+STEP,settle,'time-limit');
        else {
          const update=trailAfterClose(p,high,variant);
          if (update.stop>p.stop) onEvent({state:'TRAILING',time:time+STEP,symbol:p.symbol,impulse:p.impulse,stop:update.stop});
          Object.assign(p,update);
          if (variant.activationTimeout && time+STEP-p.entryTime>=variant.activationTimeout &&
              p.peak<p.entry*(1+variant.activation)) {
            p.timeoutPending = true;
            onEvent({state:'TIMEOUT PENDING',time:time+STEP,symbol:p.symbol,impulse:p.impulse});
          }
          p.mark = mark[4];
        }
      }
    }
    const equity = account().equity;
    checkSessionLoss(time+STEP,equity);
    watermark = Math.max(watermark,equity);
    drawdown = Math.max(drawdown,1-equity/watermark);
    daily.set(Math.floor(time/DAY),equity);
    if (!positions.length && !candidates[index]) break;
    time = positions.length ? time+STEP : candidates[index].time;
  }
  if (!keepOpen) for (const p of [...positions]) close(p,end,p.mark,'censored');
  const open=positions.map(({symbol,impulse,entryTime,entry,qty,peak,stop,mark,margin,pnl})=>
    ({symbol,impulse,entryTime,entry,qty,peak,stop:Number.isFinite(stop)?stop:null,mark,margin,pnl}));
  return {starting,cash,trades,daily:[...daily],drawdown,admission,open};
}

export function pumpMetrics(result, start, end) {
  const settled = result.trades.filter(t=>t.reason!=='censored');
  const positive = settled.filter(t=>t.pnl>0), negative = settled.filter(t=>t.pnl<0);
  const sum = (rows, field) => rows.reduce((a,b)=>a+b[field],0);
  const byDay=new Map(result.daily);
  let previous = result.starting, returns=[];
  for(let day=Math.floor(start/DAY);day<Math.ceil(end/DAY);day++){
    const equity=byDay.get(day) ?? previous;
    if(previous>0) returns.push(equity/previous-1);
    previous=equity;
  }
  const mean = returns.reduce((a,b)=>a+b,0)/returns.length;
  const variance = returns.reduce((a,b)=>a+(b-mean)**2,0)/Math.max(1,returns.length-1);
  const count = settled.length;
  const quantile = (rows, field, p) => rows.length ? rows.map(t=>t[field]).sort((a,b)=>a-b)[Math.floor((rows.length-1)*p)] : null;
  const liquidations=settled.filter(t=>t.reason==='liquidation').length;
  return {entries:result.admission,trades:count,censored:result.admission-count,winRate:count?positive.length/count:null,
    profitFactor:negative.length?sum(positive,'pnl')/-sum(negative,'pnl'):null,net:sum(settled,'pnl'),
    markedNet:result.cash-result.starting,expectancy:count?sum(settled,'pnl')/count:null,
    sharpe:variance>0?mean/Math.sqrt(variance)*Math.sqrt(365):null,maxDrawdown:result.drawdown,
    liquidations,liquidationRate:count?liquidations/count:null,capitalReturn:(result.cash-result.starting)/result.starting,
    marginReturn:count?sum(settled,'pnl')/sum(settled,'margin'):null,
    medianMAE:quantile(settled,'mae',0.5),medianMFE:quantile(settled,'mfe',0.5),
    pnlQuantiles:[0,0.25,0.5,0.75,1].map(p=>quantile(settled,'pnl',p))};
}
