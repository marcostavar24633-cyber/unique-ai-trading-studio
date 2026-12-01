import {portfolioBacktest} from './portfolio-backtest.mjs';
import {strategies,warmup} from './strategies.mjs';
import {tradeMetrics} from './trade-metrics.mjs';

// Research comparison, not a recommendation or live strategy switch.
// Selection uses training results only; the holdout starts with fresh capital.
export function evaluatePortfolio(series,options={}){
  const {duration,cutoff,periods=20,minTrades=5,trainFraction=0.7,...rest}=options;
  if(!Number.isSafeInteger(minTrades)||minTrades<1||!Number.isFinite(trainFraction)||trainFraction<0.5||trainFraction>0.8)throw new RangeError('Invalid selection parameters');
  const first=Object.values(series??{})[0]?.rows;
  const warm=Math.max(warmup,periods+1);
  if(!Array.isArray(first)||!Number.isSafeInteger(duration)||duration<=0||!Number.isSafeInteger(cutoff))throw new RangeError('Invalid evaluation history');
  const split=warm+Math.floor((first.length-warm)*trainFraction);
  if(split-warm<20||first.length-split<20)throw new RangeError('Insufficient training or holdout history');
  // Validate complete input before slicing so missing tails cannot be hidden.
  for(const item of Object.values(series)){
    if(!Array.isArray(item?.rows)||item.rows.length!==first.length||item.rows.some((row,i)=>row[0]!==first[i][0]))throw new RangeError('Unsynchronized evaluation histories');
  }
  const slice=(from,to)=>Object.fromEntries(Object.entries(series).map(([s,item])=>[s,{...item,rows:item.rows.slice(from,to)}]));
  const trainingSeries=slice(0,split),holdoutSeries=slice(split-warm,first.length);
  const common={...rest,duration,periods};
  const summarize=result=>({
    strategy:result.strategy,startTime:result.startTime,endTime:result.endTime,
    equity:result.portfolio.equity,returnFraction:result.history.returnFraction,
    maxDrawdown:result.portfolio.maxDrawdown,closedTrades:result.portfolio.journal.length,
    openPositions:result.portfolio.positions.length,audit:result.audit,
    realizedMetrics:tradeMetrics(result.portfolio.journal)
  });
  const training=Object.keys(strategies).map(strategy=>summarize(portfolioBacktest(trainingSeries,{...common,strategy,cutoff:first[split][0]})));
  training.sort((a,b)=>b.returnFraction-a.returnFraction||a.maxDrawdown-b.maxDrawdown||a.strategy.localeCompare(b.strategy));
  const winner=training.find(row=>row.closedTrades>=minTrades&&row.returnFraction>0);
  // Even without a winner, validate the holdout dataset using a fixed baseline.
  const holdout=portfolioBacktest(holdoutSeries,{...common,strategy:winner?.strategy??'base',cutoff});
  return {selection:'training-only',minTrades,splitTime:first[split][0],training,winner:winner?.strategy??null,
    control:winner?summarize(holdout):null,controlSeries:winner?holdout.series:[]};
}
