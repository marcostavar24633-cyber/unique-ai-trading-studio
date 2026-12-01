import {closedAt,validateSnapshot,validateHistory} from './candles.mjs';

// Compare same-category markets on a common UTC cutoff.
// Relative strength is the change in the asset/benchmark price ratio.
export function compareMarkets(asset,benchmark,{duration,cutoff,periods=20}={}){
  if(!Number.isSafeInteger(periods)||periods<2||periods>1000)throw new RangeError('Invalid comparison window');
  const prepare=rows=>{
    validateHistory(rows);
    return validateSnapshot(closedAt(rows,duration,cutoff).slice(-(periods+1)),duration,cutoff,periods+1);
  };
  const a=prepare(asset),b=prepare(benchmark);
  if(a.some((row,i)=>row[0]!==b[i][0]))throw new RangeError('Unsynchronized markets');
  const returns=rows=>rows.slice(1).map((row,i)=>Math.log(row[4])-Math.log(rows[i][4]));
  const x=returns(a),y=returns(b);
  const mean=z=>z.reduce((sum,v)=>sum+v,0)/z.length;
  const mx=mean(x),my=mean(y);
  let xx=0,yy=0,xy=0;
  for(let i=0;i<x.length;i++){
    const dx=x[i]-mx,dy=y[i]-my;
    xx+=dx*dx;yy+=dy*dy;xy+=dx*dy;
  }
  const raw=xx>1e-24&&yy>1e-24?xy/Math.sqrt(xx*yy):null;
  const correlation=Number.isFinite(raw)?Math.max(-1,Math.min(1,raw)):null;
  const assetReturn=a.at(-1)[4]/a[0][4]-1;
  const benchmarkReturn=b.at(-1)[4]/b[0][4]-1;
  const relativeStrength=Math.expm1(Math.log(a.at(-1)[4])-Math.log(a[0][4])-Math.log(b.at(-1)[4])+Math.log(b[0][4]));
  if(![assetReturn,benchmarkReturn,relativeStrength].every(Number.isFinite))throw new RangeError('Non-finite market comparison');
  return {periods,duration,asOf:a.at(-1)[0]+duration,assetReturn,benchmarkReturn,relativeStrength,correlation};
}
