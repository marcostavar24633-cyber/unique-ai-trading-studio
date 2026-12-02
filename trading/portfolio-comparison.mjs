import {portfolioBacktest} from './portfolio-backtest.mjs';
import {portfolioWalkForward} from './portfolio-walk-forward.mjs';
import {validateSnapshot} from './candles.mjs';
import {strategies} from './strategies.mjs';
import {tradeMetrics} from './trade-metrics.mjs';

// Derive evidence internally from the preceding calibration segment.
// All nine algorithms start with fresh capital on the same evaluation bar.
// The resulting ranking is descriptive, not an independently validated winner.
export function comparePortfolioAlgorithms(series,{duration,cutoff,calibrationBars,periods=20,benchmark='BTCUSDT',config={},calibrationConfig=config,maxPoints=10000,walkForward={},adaptive={},volumeParticipation,calibrationVolumeParticipation=volumeParticipation}={}){
  if(!series||typeof series!=='object'||Array.isArray(series)||
    !Number.isSafeInteger(periods)||periods<2||periods>1000||
    !Number.isSafeInteger(calibrationBars)||calibrationBars<Math.max(64,periods+1))throw new RangeError('Invalid comparison configuration');
  const symbols=Object.keys(series).sort();
  if(!symbols.length||symbols.length>30||!symbols.includes(benchmark))throw new RangeError('Invalid comparison universe');
  let reference;
  for(const symbol of symbols){
    const item=series[symbol];
    if(item?.category!=='spot'||item.symbol!==symbol||!Array.isArray(item.rows)||item.rows.length>10000)throw new RangeError('Invalid comparison market history');
    validateSnapshot(item.rows,duration,cutoff,calibrationBars+20);
    if(!reference)reference=item.rows;
    else if(reference.length!==item.rows.length||reference.some((row,i)=>row[0]!==item.rows[i][0]))throw new RangeError('Unsynchronized comparison histories');
  }
  const splitTime=reference[calibrationBars][0];
  const calibration=Object.fromEntries(symbols.map(symbol=>[symbol,{category:'spot',symbol,rows:series[symbol].rows.slice(0,calibrationBars)}]));
  const evidence=portfolioWalkForward(calibration,{trainBars:walkForward.trainBars,controlBars:walkForward.controlBars,minTrades:walkForward.minTrades,maxWindows:walkForward.maxWindows,duration,cutoff:splitTime,periods,benchmark,config:calibrationConfig,maxPoints,volumeParticipation:calibrationVolumeParticipation??undefined});
  const algorithms=[...Object.keys(strategies),'adaptive'];
  const results=algorithms.map(strategy=>{
    const result=portfolioBacktest(series,{duration,cutoff,periods,benchmark,config,maxPoints,startIndex:calibrationBars,strategy,volumeParticipation,
      adaptive:strategy==='adaptive'?{evidence,minimumScore:adaptive.minimumScore,regimeOptions:adaptive.regimeOptions,stabilityOptions:adaptive.stabilityOptions}:null});
    return {strategy,startTime:result.startTime,endTime:result.endTime,barsProcessed:result.barsProcessed,
      equity:result.portfolio.equity,returnFraction:result.history.returnFraction,maxDrawdown:result.portfolio.maxDrawdown,
      closedTrades:result.portfolio.journal.length,openPositions:result.portfolio.positions.length,
      realizedMetrics:tradeMetrics(result.portfolio.journal),audit:result.audit,
      ...(result.routing?{routing:result.routing}:{}),...(result.execution?{execution:result.execution}:{}),series:result.series};
  });
  results.sort((a,b)=>b.returnFraction-a.returnFraction||a.maxDrawdown-b.maxDrawdown||a.strategy.localeCompare(b.strategy));
  return {mode:'research-comparison',symbols,duration,calibrationBars,splitTime,cutoff,
    evidenceSummary:evidence.summary,evidenceEnd:splitTime,results};
}
