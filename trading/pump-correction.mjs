import { closedAt, validateSnapshot } from './candles.mjs';

// Research only. No execution, leverage or profitability assumptions.
export function pumpCorrection(rows, {duration=300000, cutoff, pumpBars=12,
  correctionBars=12, pumpPct=10, minRetracement=0.25, maxRetracement=0.65}={}) {
  if (![pumpBars,correctionBars].every(n=>Number.isSafeInteger(n)&&n>=2&&n<=300) ||
      !Number.isFinite(pumpPct)||pumpPct<=0 ||
      !Number.isFinite(minRetracement)||!Number.isFinite(maxRetracement)||
      minRetracement<=0||maxRetracement>=1||minRetracement>=maxRetracement)
    throw new RangeError('Invalid pump parameters');
  const closed=closedAt(rows,duration,cutoff);
  validateSnapshot(closed,duration,cutoff,pumpBars+correctionBars+1);
  const end=closed.length-1;
  // Most recent qualifying peak; require at least one completed correction bar.
  for(let peak=end-2;peak>=Math.max(pumpBars,end-correctionBars);peak--){
    const base=closed[peak-pumpBars][4], high=closed[peak][4];
    const gain=(high/base-1)*100;
    if(gain+1e-10<pumpPct) continue;
    if(closed.slice(peak-pumpBars,peak).some(r=>r[4]>=high)) continue;
    const correction=closed.slice(peak+1,end);
    if(correction.some(r=>r[2]>=high)||closed[end][2]>=high) continue;
    const low=Math.min(...correction.map(r=>r[3]));
    const retracement=(high-low)/(high-base);
    if(retracement<minRetracement||retracement>maxRetracement) continue;
    const signal=closed[end], previous=closed[end-1];
    if(signal[3]<low||signal[4]<=previous[2]||signal[4]<=signal[1]) continue;
    return {side:'long',signalTime:signal[0]+duration,peakTime:closed[peak][0],
      pumpPct:gain,retracement,referencePrice:signal[4],invalidationPrice:low};
  }
  return null;
}
