import {adaptiveStrategy} from './adaptive-strategy.mjs';
import {validateSnapshot} from './candles.mjs';
import {marketMatrix} from './market-matrix.mjs';
import {createPortfolioSession} from './portfolio-session.mjs';
import {strategies,setupTrade,warmup,lookback} from './strategies.mjs';

// Fixed strategy chosen before simulation; no in-sample optimization.
// All assets must have identical contiguous closed candle timestamps.
export function portfolioBacktest(series,{duration,cutoff,strategy='base',benchmark='BTCUSDT',periods=20,config={},maxPoints=10000,adaptive=null,startIndex=null,volumeParticipation}={}){
  if(!series||typeof series!=='object'||Array.isArray(series)||!(strategy==='adaptive'||Object.hasOwn(strategies,strategy))||
    !Number.isSafeInteger(periods)||periods<2||periods>1000||
    (volumeParticipation!==undefined&&(!Number.isFinite(volumeParticipation)||volumeParticipation<0||volumeParticipation>1)))
    throw new RangeError('Invalid portfolio backtest configuration');
  const symbols=Object.keys(series).sort();
  if(!symbols.length||symbols.length>30||!symbols.includes(benchmark)||!symbols.every(s=>/^[A-Z0-9]{2,26}USDT$/.test(s)))throw new RangeError('Invalid portfolio universe');
  const isAdaptive=strategy==='adaptive';
  if(isAdaptive&&(!adaptive||!Array.isArray(adaptive.evidence?.windows)||!Array.isArray(adaptive.evidence?.symbols)||adaptive.evidence.symbols.slice().sort().join(',')!==symbols.join(',')||adaptive.evidence.duration!==duration))
    throw new RangeError('Adaptive evidence must match market universe and interval');
  const minimumStart=Math.max(isAdaptive?64:warmup,periods+1);
  if(startIndex!==null&&(!Number.isSafeInteger(startIndex)||startIndex<minimumStart))throw new RangeError('Invalid execution start index');
  const start=startIndex??minimumStart;
  const routing={candidates:0,blocked:0,strategies:{},reasons:{}};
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
  const emptyExecution=()=>({fullFills:0,partialFills:0,noLiquidity:0,requestedNotional:0,filledNotional:0});
  const executionByMarket=volumeParticipation===undefined?null:
    Object.fromEntries(symbols.map(symbol=>[symbol,emptyExecution()]));
  for(let i=start;i<reference.length;i++){
    const time=reference[i][0],bars={},signals={},past={};
    const openingLiquidity=executionByMarket?{}:undefined;
    // Future windows remain invisible. An undated window cannot be assigned to the future.
    const evidence=isAdaptive?{...adaptive.evidence,windows:adaptive.evidence.windows.filter(window=>
      !Number.isSafeInteger(window?.controlEnd)||window.controlEnd<=time)}:null;
    for(const symbol of symbols){
      const rows=series[symbol].rows;
      bars[symbol]=rows[i];
      if(openingLiquidity)openingLiquidity[symbol]=rows[i-1][5]*volumeParticipation;
      const history=rows.slice(Math.max(0,i-Math.max(lookback,periods+1)),i);
      past[symbol]={category:'spot',symbol,rows:history};
      let signal;
      if(isAdaptive){
        const result=adaptiveStrategy(history.slice(-lookback),{duration,cutoff:time,evidence,minimumScore:adaptive.minimumScore,regimeOptions:adaptive.regimeOptions,stabilityOptions:adaptive.stabilityOptions});
        if(result.decision==='PAPER_CANDIDATE'){
          signal=result.signal;
          routing.candidates++;
          routing.strategies[result.strategy]=(routing.strategies[result.strategy]??0)+1;
        }else{
          routing.blocked++;
          for(const reason of result.reasons)routing.reasons[reason]=(routing.reasons[reason]??0)+1;
        }
      }else signal=setupTrade(history.slice(-lookback),strategy);
      if(signal)signals[symbol]=signal;
    }
    // Both signal and correlation inputs end before the simulated execution candle.
    const correlations=Object.keys(signals).length?marketMatrix(past,{duration,cutoff:time,benchmark,periods}):null;
    for(const decision of session.step({time,bars,signals,correlations,allowEntry:true,openingLiquidity})){
      const marketExecution=executionByMarket?.[decision.symbol];
      if(marketExecution&&decision.execution){
        // Use the same opening price for both volumes and a common quote currency across markets.
        const open=bars[decision.symbol][1];
        marketExecution.requestedNotional+=decision.execution.requestedQty*open;
        marketExecution.filledNotional+=decision.execution.filledQty*open;
      }
      if(decision.allowed){
        audit.accepted++;
        if(marketExecution){
          if(decision.execution.cancelledQty>0)marketExecution.partialFills++;
          else marketExecution.fullFills++;
        }
      }
      else{
        audit.rejected++;
        if(marketExecution&&decision.reasons.includes('NO_OPENING_LIQUIDITY'))marketExecution.noLiquidity++;
        for(const reason of decision.reasons)audit.reasons[reason]=(audit.reasons[reason]??0)+1;
      }
    }
  }
  let execution;
  if(executionByMarket){
    const totals=emptyExecution();
    const fields=Object.keys(totals);
    for(const market of Object.values(executionByMarket)){
      for(const field of fields)totals[field]+=market[field];
      market.fillFraction=market.requestedNotional>0?market.filledNotional/market.requestedNotional:null;
    }
    if(!Number.isFinite(totals.requestedNotional)||!Number.isFinite(totals.filledNotional))
      throw new RangeError('Portfolio execution notional overflow');
    execution={volumeParticipation,...totals,fillFraction:totals.requestedNotional>0?totals.filledNotional/totals.requestedNotional:null,
      byMarket:executionByMarket};
  }
  return {strategy,symbols,duration,periods,startTime:reference[start][0],endTime:reference.at(-1)[0]+duration,
    barsProcessed:reference.length-start,audit,...(isAdaptive?{routing}:{}),...(execution?{execution}:{}),...session.snapshot()};
}
