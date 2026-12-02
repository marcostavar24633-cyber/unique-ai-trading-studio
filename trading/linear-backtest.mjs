import {ema} from './analytics.mjs';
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

function tradeExcursions(journal, rows, candleIndices, slippage) {
 return journal.map(trade=>{
  const {entry,exitPrice,entryTime,exitTime,initialStop,stop,target,side,reason,pnl}=trade;
  const direction=side==='short'?-1:1;
  const risk=Math.abs(entry-initialStop);
  const move=price=>direction*(price-entry)/risk;
  const exitIndex=candleIndices.get(exitTime);
  const [,exitOpen,exitHigh,exitLow]=rows[exitIndex];
  const exitMove=move(exitPrice/(1-direction*slippage));
  let favorableR=Math.max(0,exitMove);
  let adverseR=Math.max(0,-exitMove);
  let favorableCloseR=0;
  // For intrabar exits, the exit candle may contain prices reached after closing.
  const exitAtPeriodEnd=reason==='Конец периода';
  for(let i=candleIndices.get(entryTime);i<exitIndex+Number(exitAtPeriodEnd);i++){
   const [,,high,low,close]=rows[i];
   favorableCloseR=Math.max(favorableCloseR,move(close));
   favorableR=Math.max(favorableR,move(high),move(low));
   adverseR=Math.max(adverseR,-move(high),-move(low));
  }
  if(reason==='Стоп'||reason==='Цель'||reason==='Ликвидация'){
   favorableR=Math.max(favorableR,move(exitOpen));
   adverseR=Math.max(adverseR,-move(exitOpen));
  }
  const stopped=reason==='Стоп'||reason==='Стоп с гэпом';
  const stopAndTargetTouched=reason==='Стоп'&&
   (direction>0?exitHigh>=target:exitLow<=target);
  return {
   entryTime,exitTime,pnl,reason,favorableR,adverseR,favorableCloseR,stopAndTargetTouched,
   stopType:stopped?(stop===initialStop?'initial':'adjusted'):null
  };
 });
}

const fiveMinutes = 300000;
const fifteenMinutes = 3 * fiveMinutes;

function fifteenMinuteSignals(rows,duration) {
 const candles = [];
 const closeIndices = new Map();
 const groupSize=fifteenMinutes/duration;
 for(let i=0;i<rows.length;i++){
  const [time,open,high,low,close,volume]=rows[i];
  if(time%duration!==0||(i>0&&time-rows[i-1][0]!==duration)){
   throw new RangeError('15-minute signals require contiguous '+duration/60000+'-minute candles');
  }
  if(time%fifteenMinutes!==0||i+groupSize>rows.length)continue;
  const group=rows.slice(i,i+groupSize);
  candles.push([
   time,open,Math.max(...group.map(row=>row[2])),Math.min(...group.map(row=>row[3])),
   group.at(-1)[4],group.reduce((sum,row)=>sum+row[5],0)
  ]);
  closeIndices.set(time+fifteenMinutes,candles.length);
 }
 validateHistory(candles);
 return {candles,closeIndices};
}

function minuteHistogram(rows) {
 const closes=rows.map(row=>row[4]);
 const fastPeriod=12, slowPeriod=26, signalPeriod=9;
 const fast=ema(closes,fastPeriod);
 const macd=ema(closes,slowPeriod).map((value,index)=>fast[index+slowPeriod-fastPeriod]-value);
 const signal=ema(macd,signalPeriod);
 const padding=Array(slowPeriod+signalPeriod-2).fill(null);
 return padding.concat(signal.map((value,index)=>macd[index+signalPeriod-1]-value));
}

// Funding events must be independently sourced from Bybit Linear and aligned
// to candle timestamps. Settlement is at the candle opening boundary.
export function compareLinear(rows, events, config={...defaults,balance:50},{startIndex=warmup,minTargetCostMultiple=0,stopCooldownCandles=0,signalIntervalMinutes=5,diagnosePullback=false,requirePullbackBreakdown=false,minuteEntry}={}) {
 if(!Number.isFinite(minTargetCostMultiple)||minTargetCostMultiple<0) throw new RangeError('Invalid target cost multiple');
 if(!Number.isSafeInteger(stopCooldownCandles)||stopCooldownCandles<0) throw new RangeError('Invalid stop cooldown');
 if(![5,15].includes(signalIntervalMinutes)) throw new RangeError('Invalid signal interval');
 if(requirePullbackBreakdown&&(!diagnosePullback||signalIntervalMinutes!==15)){
  throw new RangeError('Pullback breakdown requires the 15-minute short diagnostic');
 }
 if(minuteEntry!==undefined&&(!['immediate','price','macd'].includes(minuteEntry)||
    !diagnosePullback||signalIntervalMinutes!==15||requirePullbackBreakdown)){
  throw new RangeError('Invalid minute entry configuration');
 }
 validateHistory(rows);
 if(!Number.isSafeInteger(startIndex)||startIndex<warmup||rows.length<startIndex+20||!Array.isArray(events)) throw new RangeError('Incomplete linear inputs');
 const signalHistory=signalIntervalMinutes===15?fifteenMinuteSignals(rows,minuteEntry===undefined?fiveMinutes:60000):null;
 const histogram=minuteEntry==='macd'?minuteHistogram(rows):null;
 const candleIndices=new Map(rows.map(([time],index)=>[time,index]));
 const funding=new Map();
 for(const e of events) {
  if(!candleIndices.has(e.time)||funding.has(e.time)||!Number.isFinite(e.rate)||!Number.isFinite(e.markPrice)||e.markPrice<=0) throw new RangeError('Invalid funding event');
  funding.set(e.time,e);
 }
 const selectedStrategies=diagnosePullback?['pullback']:Object.keys(strategies);
 const selectedSides=diagnosePullback?['short']:['long','short','both'];
 return selectedStrategies.flatMap(strategy=>selectedSides.map(side=>{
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
  let pending;
  for(let i=startIndex;i<rows.length;i++){
   const signalEnd=signalHistory?signalHistory.closeIndices.get(rows[i][0]):i;
   let signal=null;
   if(signalEnd>=warmup){
    const candles=signalHistory?.candles??rows;
    const prior=candles.slice(Math.max(0,signalEnd-lookback),signalEnd);
    const long=side!=='short'?setupTrade(prior,strategy):null;
    const confirmsBreakdown=!requirePullbackBreakdown||prior.at(-1)[4]<prior.at(-2)[3];
    const short=side!=='long'&&confirmsBreakdown?setupShort(prior,strategy):null;
    signal=long&&short?null:long??short;
    if(signal&&(minuteEntry==='price'||minuteEntry==='macd')){
     pending={signal,low:prior.at(-1)[3],signalIndex:i};
     signal=null;
    }
   }
   if(pending&&i>pending.signalIndex){
    const confirmedHistogram=histogram?.[i-1];
    const priorHistogram=histogram?.[i-2];
    const bearishMacd=!histogram||(confirmedHistogram<0&&Number.isFinite(priorHistogram)&&confirmedHistogram<priorHistogram);
    if(rows[i-1][4]<pending.low&&bearishMacd){
     signal=pending.signal;
     pending=undefined;
    }else if(i-pending.signalIndex===5){
     pending=undefined;
    }
   }
   engine.step(rows[i],signal,funding.get(rows[i][0]));
  }
  engine.finish();
  const journal = engine.journal();
  const execution = executionBreakdown(journal,config);
  const diagnostics=diagnosePullback
   ? {tradeExcursions:tradeExcursions(journal,rows,candleIndices,config.slippage)}
   : {};
  return {strategy,side,...diagnostics,...engine.snapshot(),metrics:tradeMetrics(journal),funding:execution.funding,execution,blockedByTargetCost,blockedByStopCooldown,limitations:['Synthetic isolated 1x margin','Funding requires exact candle-open alignment; exchange timing remains approximate','Research only; no out-of-sample selection']};
 }));
}
