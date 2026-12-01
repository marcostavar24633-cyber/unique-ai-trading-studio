import {createBybitPublic} from './bybit-public.mjs';
import {normalizeBybit} from './bybit-normalize.mjs';

// Linear derivatives only. Funding is a decimal rate, not a percentage.
export async function getDerivatives(symbol,request=fetch,{now=Date.now,maxOiAgeMs=900000,maxFundingAgeMs=86400000,maxFutureSkewMs=5000}={}){
  if(typeof now!=='function'||![maxOiAgeMs,maxFundingAgeMs,maxFutureSkewMs].every(n=>Number.isFinite(n)&&n>0))throw new RangeError('Invalid derivatives freshness settings');
  const api=createBybitPublic(request);
  function fresh(timestamp,limit){
    const age=now()-timestamp;
    if(!Number.isFinite(age)||age>limit||age< -maxFutureSkewMs)throw new RangeError('Stale or future derivative observation');
  }
  return Promise.allSettled([
    api.openInterest(symbol).then(raw=>{
      const {rows}=normalizeBybit('openInterest',raw,'linear',symbol);
      const latest=rows.at(-1),previous=rows.at(-2);
      if(!latest)throw new RangeError('Open interest unavailable');
      fresh(latest.timestamp,maxOiAgeMs);
      const change=previous&&latest.timestamp-previous.timestamp===300000&&previous.openInterest>0
        ? (latest.openInterest-previous.openInterest)/previous.openInterest:null;
      return {category:'linear',symbol,timestamp:latest.timestamp,openInterest:latest.openInterest,change5m:Number.isFinite(change)?change:null};
    }),
    api.funding(symbol).then(raw=>{
      const {rows}=normalizeBybit('funding',raw,'linear',symbol);
      const latest=rows.at(-1);
      if(!latest)throw new RangeError('Funding unavailable');
      fresh(latest.timestamp,maxFundingAgeMs);
      return {category:'linear',symbol,timestamp:latest.timestamp,fundingRate:latest.fundingRate};
    })
  ]);
}
