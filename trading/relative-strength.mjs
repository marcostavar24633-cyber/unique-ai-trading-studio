import {closedAt,validateSnapshot,validateHistory} from './candles.mjs';

// Compare same-category markets on a common UTC cutoff.
// Relative strength is the change in the asset/benchmark price ratio.
export function compareMarkets(asset,benchmark,{duration,cutoff,periods=20}={}){
  const options={duration,cutoff,periods};
  return comparePreparedMarkets(prepareMarket(asset,options),prepareMarket(benchmark,options));
}

export function prepareMarket(rows,{duration,cutoff,periods}){
  if(!Number.isSafeInteger(periods)||periods<2||periods>1000)throw new RangeError('Invalid comparison window');
  validateHistory(rows);
  const window=validateSnapshot(closedAt(rows,duration,cutoff).slice(-(periods+1)),duration,cutoff,periods+1);
  const prices=window.map(row=>Math.log(row[4]));
  const returns=prices.slice(1).map((price,i)=>price-prices[i]);
  const mean=returns.reduce((sum,value)=>sum+value,0)/periods;
  const centered=returns.map(value=>value-mean);
  const squared=centered.reduce((sum,value)=>sum+value*value,0);
  const priceReturn=window.at(-1)[4]/window[0][4]-1;
  if(!Number.isFinite(priceReturn))throw new RangeError('Non-finite market comparison');
  return {periods,duration,asOf:window.at(-1)[0]+duration,centered,squared,priceReturn,firstLog:prices[0],lastLog:prices.at(-1)};
}

export function comparePreparedMarkets(a,b){
  // Validated windows are contiguous, so matching interval, length and end implies matching opens.
  if(a.periods!==b.periods||a.duration!==b.duration||a.asOf!==b.asOf)throw new RangeError('Unsynchronized markets');
  const covariance=a.centered.reduce((sum,value,index)=>sum+value*b.centered[index],0);
  const raw=a.squared>1e-24&&b.squared>1e-24?covariance/Math.sqrt(a.squared*b.squared):null;
  const correlation=Number.isFinite(raw)?Math.max(-1,Math.min(1,raw)):null;
  const relativeStrength=Math.expm1(a.lastLog-a.firstLog-b.lastLog+b.firstLog);
  if(!Number.isFinite(relativeStrength))throw new RangeError('Non-finite market comparison');
  return {periods:a.periods,duration:a.duration,asOf:a.asOf,assetReturn:a.priceReturn,benchmarkReturn:b.priceReturn,relativeStrength,correlation};
}
