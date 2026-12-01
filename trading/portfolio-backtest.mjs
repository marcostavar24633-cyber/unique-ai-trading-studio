import {validateSnapshot} from './candles.mjs';
import {marketMatrix} from './market-matrix.mjs';
import {createPortfolioSession} from './portfolio-session.mjs';
import {strategies,setupTrade,warmup,lookback} from './strategies.mjs';

// Fixed strategy chosen before simulation; no in-sample optimization.
// All assets must have identical contiguous closed candle timestamps.
export function portfolioBacktest(series,{duration,cutoff,strategy='base',benchmark='BTCUSDT',periods=20,config={},maxPoints=10000}={}){
  if(!series||typeof series!=='object'||Array.isArray(series)||!Object.hasOwn(strategies,strategy)||
    !Number.isSafeInteger(periods)||periods<2||periods>1000)throw new RangeError('Invalid portfolio backtest configuration');
  const symbols=Object.keys(series).sort();
  if(!symbols.length||symbols.length>30||!symbols.includes(benchmark)||!symbols.every(s=>/^[A-Z0-9]{2,26}USDT$/.test(s)))throw new RangeError('Invalid portfolio universe');
  const start=Math.max(warmup,periods+1);
  let reference;
  for(const symbol of symbols){
    const item=series[symbol];
    if(item?.category!=='spot'||item.symbol!==symbol||!Array.isArray(item.rows))throw new RangeError('Invalid spot history identity');
    validateSnapshot(item.rows,duration,cutoff,start+20);
    if(item.rows.length>10000)throw new RangeError('Backtest exceeds supported history length');
    if(!reference)reference=item.rows;
    else if(reference.length!==item.rows.length||reference.some((row,i)=>row[0]!==item.rows[i][0]))throw new RangeError('Unsynchronized historical series');
  }
  const session=createPortfolioSession(config,{maxPoints});
  const audit={accepted:0,rejected:0,reasons:{}};
  for(let i=start;i<reference.length;i++){
    const time=reference[i][0],bars={},signals={},past={};
    for(const symbol of symbols){
      const rows=series[symbol].rows;
      bars[symbol]=rows[i];
      const history=rows.slice(Math.max(0,i-Math.max(lookback,periods+1)),i);
      past[symbol]={category:'spot',symbol,rows:history};
      const signal=setupTrade(history.slice(-lookback),strategy);
      if(signal)signals[symbol]=signal;
    }
    // Both signal and correlation inputs end before the simulated execution candle.
    const correlations=Object.keys(signals).length?marketMatrix(past,{duration,cutoff:time,benchmark,periods}):null;
    for(const decision of session.step({time,bars,signals,correlations,allowEntry:true})){
      if(decision.allowed)audit.accepted++;
      else{
        audit.rejected++;
        for(const reason of decision.reasons)audit.reasons[reason]=(audit.reasons[reason]??0)+1;
      }
    }
  }
  return {strategy,symbols,duration,periods,startTime:reference[start][0],endTime:reference.at(-1)[0]+duration,
    barsProcessed:reference.length-start,audit,...session.snapshot()};
}
