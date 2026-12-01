import {portfolioBacktest} from './portfolio-backtest.mjs';
import {validateSnapshot} from './candles.mjs';
import {strategies,warmup} from './strategies.mjs';
import {tradeMetrics} from './trade-metrics.mjs';

// Independent fresh-capital control windows, not a continuous tradable equity curve.
export function portfolioWalkForward(series,{duration,cutoff,periods=20,trainBars=100,controlBars=30,minTrades=5,maxWindows=10,...options}={}){
  if(!series||typeof series!=='object'||Array.isArray(series)||
    !Number.isSafeInteger(periods)||periods<2||periods>1000||
    !Number.isSafeInteger(trainBars)||trainBars<20||
    !Number.isSafeInteger(controlBars)||controlBars<20||
    !Number.isSafeInteger(minTrades)||minTrades<1||
    !Number.isSafeInteger(maxWindows)||maxWindows<1||maxWindows>30)throw new RangeError('Invalid walk-forward configuration');
  const symbols=Object.keys(series).sort(),warm=Math.max(warmup,periods+1);
  if(!symbols.length||symbols.length>30||!symbols.includes(options.benchmark??'BTCUSDT')||!symbols.every(s=>/^[A-Z0-9]{2,26}USDT$/.test(s)))throw new RangeError('Invalid portfolio universe');
  let reference;
  for(const symbol of symbols){
    const item=series[symbol];
    if(item?.category!=='spot'||item.symbol!==symbol||!Array.isArray(item.rows)||item.rows.length>10000)throw new RangeError('Invalid market history');
    validateSnapshot(item.rows,duration,cutoff,warm+trainBars+controlBars);
    if(!reference)reference=item.rows;
    else if(reference.length!==item.rows.length||reference.some((row,i)=>row[0]!==item.rows[i][0]))throw new RangeError('Unsynchronized market history');
  }
  const count=Math.floor((reference.length-warm-trainBars)/controlBars);
  if(count>maxWindows)throw new RangeError('Walk-forward exceeds window budget');
  const slice=(from,to)=>Object.fromEntries(symbols.map(symbol=>[symbol,{category:'spot',symbol,rows:series[symbol].rows.slice(from,to)}]));
  const summarize=result=>({strategy:result.strategy,startTime:result.startTime,endTime:result.endTime,
    returnFraction:result.history.returnFraction,maxDrawdown:result.portfolio.maxDrawdown,
    closedTrades:result.portfolio.journal.length,openPositions:result.portfolio.positions.length,
    realizedMetrics:tradeMetrics(result.portfolio.journal),audit:result.audit});
  const windows=[];
  for(let i=0;i<count;i++){
    const split=warm+trainBars+i*controlBars,end=split+controlBars;
    const trainingSeries=slice(split-trainBars-warm,split);
    const training=Object.keys(strategies).map(strategy=>summarize(portfolioBacktest(trainingSeries,{...options,duration,periods,strategy,cutoff:reference[split][0]})));
    training.sort((a,b)=>b.returnFraction-a.returnFraction||a.maxDrawdown-b.maxDrawdown||a.strategy.localeCompare(b.strategy));
    const winner=training.find(row=>row.closedTrades>=minTrades&&row.returnFraction>0);
    const control=winner?summarize(portfolioBacktest(slice(split-warm,end),{...options,duration,periods,strategy:winner.strategy,cutoff:reference[end-1][0]+duration})):null;
    windows.push({trainStart:reference[split-trainBars][0],controlStart:reference[split][0],controlEnd:reference[end-1][0]+duration,training,winner:winner?.strategy??null,control});
  }
  const controls=windows.flatMap(w=>w.control?[w.control]:[]);
  const positive=controls.filter(c=>c.returnFraction>0).length;
  return {mode:'independent-windows',symbols,duration,trainBars,controlBars,minTrades,windows,unusedTailBars:reference.length-warm-trainBars-count*controlBars,
    summary:{windows:count,selected:controls.length,unselected:count-controls.length,positive,
      positiveFraction:controls.length?positive/controls.length:null,
      meanControlReturn:controls.length?controls.reduce((s,c)=>s+c.returnFraction,0)/controls.length:null,
      worstControlDrawdown:controls.length?Math.max(...controls.map(c=>c.maxDrawdown)):null}};
}
