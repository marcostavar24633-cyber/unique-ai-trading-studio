import {closedAt,validateSnapshot} from './candles.mjs';
import {technical,strength,rsi} from './analytics.mjs';
import {setupTrade,strategies,lookback} from './strategies.mjs';

// Heuristic research score, not a calibrated probability or execution authorization.
// Only closed candles contribute. Missing mandatory evidence never becomes neutral points.
export function scoreSignal(rows,{duration,cutoff,strategy='base',minimumScore=70}={}){
  if(!Object.hasOwn(strategies,strategy)||!Number.isFinite(minimumScore)||minimumScore<0||minimumScore>100)throw new RangeError('Invalid scoring configuration');
  const blocked=reason=>({strategy,score:null,qualified:false,reasons:[reason],components:[],signal:null});
  let history;
  try{history=validateSnapshot(closedAt(rows,duration,cutoff).slice(-lookback),duration,cutoff,50);}
  catch{return blocked('CANDLE_DATA_UNAVAILABLE');}
  const signal=setupTrade(history,strategy);
  if(!signal)return blocked('NO_STRATEGY_SETUP');
  const price=history.at(-1)[4],{e20,e50,atr}=technical(history),{adx,mfi,force}=strength(history);
  const momentum=rsi(history.map(r=>r[4]));
  const averageVolume=history.slice(-21,-1).reduce((sum,row)=>sum+row[5],0)/20;
  if(![price,e20,e50,atr,adx,mfi,force,momentum,averageVolume].every(Number.isFinite)||atr<=0||averageVolume<=0)return blocked('INDICATOR_DATA_UNAVAILABLE');
  const volumeRatio=history.at(-1)[5]/averageVolume;
  if(!Number.isFinite(volumeRatio))return blocked('INDICATOR_DATA_UNAVAILABLE');
  const meanReversion=strategy==='meanReversion';
  const components=[
    {name:'strategySetup',points:30,max:30},
    {name:'marketAlignment',points:meanReversion?(adx<20?20:adx<25?10:0):(e20>e50&&price>e20?20:0),max:20},
    {name:'trendStrength',points:meanReversion?(adx<20?15:adx<25?5:0):(adx>=25?15:adx>=20?5:0),max:15},
    {name:'volume',points:volumeRatio>=1.5?15:volumeRatio>=1?10:0,max:15},
    {name:'momentum',points:meanReversion?(momentum>=30&&momentum<=55?10:0):(momentum>=50&&momentum<=75?10:0),max:10},
    {name:'moneyFlow',points:force>0&&mfi>=40&&mfi<=80?10:0,max:10}
  ];
  const score=components.reduce((sum,item)=>sum+item.points,0);
  return {strategy,score,qualified:score>=minimumScore,reasons:score>=minimumScore?[]:['SCORE_BELOW_THRESHOLD'],
    components,signal,asOf:history.at(-1)[0]+duration,minimumScore};
}
