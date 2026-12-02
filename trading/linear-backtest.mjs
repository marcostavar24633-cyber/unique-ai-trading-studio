import {validateHistory} from './candles.mjs';
import {createPaper,defaults} from './paper.mjs';
import {setupTrade,setupShort,strategies,warmup,lookback} from './strategies.mjs';
import {tradeMetrics} from './trade-metrics.mjs';

function executionBreakdown(journal, {fee, slippage}) {
 const totals = {grossPnl:0, fees:0, slippage:0, funding:0, marginAdjustment:0, exits:{}};
 for(const trade of journal) {
  const {qty, entry, exitPrice, pnl, reason, funding=0} = trade;
  const direction = trade.side === 'short' ? -1 : 1;
  const rawEntry = entry / (1 + direction * slippage);
  const rawExit = exitPrice / (1 - direction * slippage);
  const grossPnl = direction * qty * (rawExit - rawEntry);
  const fees = qty * (entry + exitPrice) * fee;
  const slipCost = qty * (rawEntry + rawExit) * slippage;
  const unclampedPnl = grossPnl - fees - slipCost + funding;
  const marginAdjustment = Math.max(0, -trade.cost - unclampedPnl);
  totals.grossPnl += grossPnl;
  totals.fees += fees;
  totals.slippage += slipCost;
  totals.funding += funding;
  totals.marginAdjustment += marginAdjustment;
  totals.exits[reason] ??= {trades:0, netPnl:0};
  totals.exits[reason].trades++;
  totals.exits[reason].netPnl += pnl;
 }
 return totals;
}

// Funding events must be independently sourced from Bybit Linear and aligned
// to candle timestamps. Settlement is at the candle opening boundary.
export function compareLinear(rows, events, config={...defaults,balance:50},{startIndex=warmup,minTargetCostMultiple=0,stopCooldownCandles=0}={}) {
 if(!Number.isFinite(minTargetCostMultiple)||minTargetCostMultiple<0) throw new RangeError('Invalid target cost multiple');
 if(!Number.isSafeInteger(stopCooldownCandles)||stopCooldownCandles<0) throw new RangeError('Invalid stop cooldown');
 validateHistory(rows);
 if(!Number.isSafeInteger(startIndex)||startIndex<warmup||rows.length<startIndex+20||!Array.isArray(events)) throw new RangeError('Incomplete linear inputs');
 const candleIndices=new Map(rows.map(([time],index)=>[time,index]));
 const funding=new Map();
 for(const e of events) {
  if(!candleIndices.has(e.time)||funding.has(e.time)||!Number.isFinite(e.rate)||!Number.isFinite(e.markPrice)||e.markPrice<=0) throw new RangeError('Invalid funding event');
  funding.set(e.time,e);
 }
 return Object.keys(strategies).flatMap(strategy=>['long','short','both'].map(side=>{
  let blockedByTargetCost = 0;
  let blockedByStopCooldown = 0;
  const engine=createPaper(config,undefined,{
   allowShort:true,futuresMargin:true,protectiveStops:true,
   approveEntry:({entry,target,time,side:orderSide})=>{
    if(stopCooldownCandles>0){
     const latest=engine.journal().at(-1);
     if((latest?.reason==='Стоп'||latest?.reason==='Стоп с гэпом')&&
        candleIndices.get(time)-candleIndices.get(latest.exitTime)<=stopCooldownCandles){
      blockedByStopCooldown++;
      return false;
     }
    }
    if(minTargetCostMultiple===0)return true;
    const direction=orderSide==='short'?-1:1;
    const rawEntry=entry/(1+direction*config.slippage);
    const exit=target*(1-direction*config.slippage);
    const roundTripCost=config.slippage*(rawEntry+target)+config.fee*(entry+exit);
    const netTarget=direction*(target-rawEntry)-roundTripCost;
    if(netTarget>=minTargetCostMultiple*roundTripCost)return true;
    blockedByTargetCost++;
    return false;
   }
  });
  for(let i=startIndex;i<rows.length;i++){
   const prior=rows.slice(Math.max(0,i-lookback),i);
   const long=side!=='short'?setupTrade(prior,strategy):null;
   const short=side!=='long'?setupShort(prior,strategy):null;
   const signal=long&&short?null:long??short;
   engine.step(rows[i],signal,funding.get(rows[i][0]));
  }
  engine.finish();
  const journal = engine.journal();
  const execution = executionBreakdown(journal,config);
  return {strategy,side,...engine.snapshot(),metrics:tradeMetrics(journal),funding:execution.funding,execution,blockedByTargetCost,blockedByStopCooldown,limitations:['Synthetic isolated 1x margin','Funding requires exact candle-open alignment; exchange timing remains approximate','Research only; no out-of-sample selection']};
 }));
}
