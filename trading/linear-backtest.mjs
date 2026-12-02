import {validateHistory} from './candles.mjs';
import {createPaper,defaults} from './paper.mjs';
import {setupTrade,setupShort,strategies,warmup,lookback} from './strategies.mjs';
import {tradeMetrics} from './trade-metrics.mjs';

// Funding events must be independently sourced from Bybit Linear and aligned
// to candle timestamps. Settlement is at the candle opening boundary.
export function compareLinear(rows, events, config={...defaults,balance:50},{startIndex=warmup}={}) {
 validateHistory(rows);
 if(!Number.isSafeInteger(startIndex)||startIndex<warmup||rows.length<startIndex+20||!Array.isArray(events)) throw new RangeError('Incomplete linear inputs');
 const times=new Set(rows.map(r=>r[0]));
 const funding=new Map();
 for(const e of events) {
  if(!times.has(e.time)||funding.has(e.time)||!Number.isFinite(e.rate)||!Number.isFinite(e.markPrice)||e.markPrice<=0) throw new RangeError('Invalid funding event');
  funding.set(e.time,e);
 }
 return Object.keys(strategies).flatMap(strategy=>['long','short','both'].map(side=>{
  const engine=createPaper(config,undefined,{allowShort:true,futuresMargin:true,protectiveStops:true});
  for(let i=startIndex;i<rows.length;i++){
   const prior=rows.slice(Math.max(0,i-lookback),i);
   const long=side!=='short'?setupTrade(prior,strategy):null;
   const short=side!=='long'?setupShort(prior,strategy):null;
   const signal=long&&short?null:long??short;
   engine.step(rows[i],signal,funding.get(rows[i][0]));
  }
  engine.finish();
  return {strategy,side,...engine.snapshot(),metrics:tradeMetrics(engine.journal()),funding:engine.journal().reduce((s,t)=>s+(t.funding??0),0),limitations:['Synthetic isolated 1x margin','Funding requires exact candle-open alignment; exchange timing remains approximate','Research only; no out-of-sample selection']};
 }));
}
