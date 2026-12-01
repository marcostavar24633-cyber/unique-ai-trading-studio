import {closedAt,validateSnapshot} from './candles.mjs';
import {technical,strength} from './analytics.mjs';

// Research classification, not an execution signal. ADX thresholds and volatility
// ratios are heuristic and must be evaluated on independent historical windows.
export function classifyRegime(rows,{duration,cutoff,rangeAdx=20,trendAdx=25,highVolatility=1.5,lowVolatility=0.65,minSeparation=0.001}={}){
  if(![rangeAdx,trendAdx,highVolatility,lowVolatility,minSeparation].every(Number.isFinite)||
    rangeAdx<0||trendAdx<=rangeAdx||trendAdx>100||highVolatility<=1||lowVolatility<=0||lowVolatility>=1||minSeparation<0||minSeparation>=1)
    throw new RangeError('Invalid regime thresholds');
  const unavailable=reason=>({available:false,regime:null,volatility:null,asOf:null,metrics:null,reasons:[reason]});
  let history;
  try{history=validateSnapshot(closedAt(rows,duration,cutoff).slice(-300),duration,cutoff,64);}
  catch{return unavailable('CANDLE_DATA_UNAVAILABLE');}
  const current=technical(history),previous=technical(history.slice(0,-14));
  const {adx}=strength(history),price=history.at(-1)[4],previousPrice=history.at(-15)[4];
  const atrFraction=current.atr/price,baselineAtrFraction=previous.atr/previousPrice;
  const ratio=atrFraction/baselineAtrFraction,separation=(current.e20-current.e50)/price;
  if(![adx,atrFraction,baselineAtrFraction,ratio,separation].every(Number.isFinite)||adx<0||adx>100||atrFraction<0||baselineAtrFraction<=0)
    return unavailable('INDICATOR_DATA_UNAVAILABLE');
  const regime=adx<rangeAdx?'range':adx<trendAdx||Math.abs(separation)<=minSeparation?'transition':
    separation>0&&price>current.e20?'uptrend':separation<0&&price<current.e20?'downtrend':'transition';
  const volatility=ratio>=highVolatility?'high':ratio<=lowVolatility?'low':'normal';
  return {available:true,regime,volatility,asOf:history.at(-1)[0]+duration,
    metrics:{adx,atrFraction,baselineAtrFraction,volatilityRatio:ratio,emaSeparation:separation},reasons:[]};
}
