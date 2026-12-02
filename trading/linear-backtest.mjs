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

const fiveMinutes = 300000;
const fifteenMinutes = 3 * fiveMinutes;

function fifteenMinuteSignals(rows) {
 const candles = [];
 const closeIndices = new Map();
 for(let i=0;i<rows.length;i++){
  const [time,open,high,low,close,volume]=rows[i];
  if(time%fiveMinutes!==0||(i>0&&time-rows[i-1][0]!==fiveMinutes)){
   throw new RangeError('15-minute signals require contiguous 5-minute candles');
  }
  if(time%fifteenMinutes!==0||i+2>=rows.length)continue;
  const middle=rows[i+1], last=rows[i+2];
  candles.push([
   time,open,Math.max(high,middle[2],last[2]),Math.min(low,middle[3],last[3]),
   last[4],volume+middle[5]+last[5]
  ]);
  closeIndices.set(time+fifteenMinutes,candles.length);
 }
 validateHistory(candles);
 return {candles,closeIndices};
}

// Funding events must be independently sourced from Bybit Linear and aligned
// to candle timestamps. Settlement is at the candle opening boundary.
export function compareLinear(rows, events, config={...defaults,balance:50},{startIndex=warmup,minTargetCostMultiple=0,stopCooldownCandles=0,signalIntervalMinutes=5}={}) {
 if(!Number.isFinite(minTargetCostMultiple)||minTargetCostMultiple<0) throw new RangeError('Invalid target cost multiple');
 if(!Number.isSafeInteger(stopCooldownCandles)||stopCooldownCandles<0) throw new RangeError('Invalid stop cooldown');
 if(![5,15].includes(signalIntervalMinutes)) throw new RangeError('Invalid signal interval');
 validateHistory(rows);
 if(!Number.isSafeInteger(startIndex)||startIndex<warmup||rows.length<startIndex+20||!Array.isArray(events)) throw new RangeError('Incomplete linear inputs');
 const signalHistory=signalIntervalMinutes===15?fifteenMinuteSignals(rows):null;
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
   const signalEnd=signalHistory?signalHistory.closeIndices.get(rows[i][0]):i;
   let signal=null;
   if(signalEnd>=warmup){
    const candles=signalHistory?.candles??rows;
    const prior=candles.slice(Math.max(0,signalEnd-lookback),signalEnd);
    const long=side!=='short'?setupTrade(prior,strategy):null;
    const short=side!=='long'?setupShort(prior,strategy):null;
    signal=long&&short?null:long??short;
   }
   engine.step(rows[i],signal,funding.get(rows[i][0]));
  }
  engine.finish();
  const journal = engine.journal();
  const execution = executionBreakdown(journal,config);
  return {strategy,side,...engine.snapshot(),metrics:tradeMetrics(journal),funding:execution.funding,execution,blockedByTargetCost,blockedByStopCooldown,limitations:['Synthetic isolated 1x margin','Funding requires exact candle-open alignment; exchange timing remains approximate','Research only; no out-of-sample selection']};
 }));
}
