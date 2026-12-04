// Public data only. Minute mark candle close is a settlement mark proxy, not an exchange fill.
export function createPumpFundingSource(request=fetch){
 async function get(route,params){
  const url=new URL('https://api.bybit.com/v5/market/'+route);
  url.search=new URLSearchParams({category:'linear',...params});
  const response=await request(url,{signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw new Error('Bybit funding HTTP '+response.status);
  const body=await response.json();
  if(body.retCode!==0||!Array.isArray(body.result?.list))throw new Error('Invalid Bybit funding response');
  return body.result.list;
 }
 return async function funding(symbol,start,end){
  if(!/^[A-Z0-9]+USDT$/.test(symbol)||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=end||end-start>7*86400000)throw new Error('Invalid funding range');
  const rows=await get('funding/history',{symbol,startTime:String(start+1),endTime:String(end),limit:'200'});
  if(rows.length>=200)throw new Error('Funding history may be truncated');
  const events=[],seen=new Set();
  for(const row of rows){
   const time=Number(row.fundingRateTimestamp),rate=Number(row.fundingRate);
   if(row.symbol!==symbol||typeof row.fundingRate!=='string'||!row.fundingRate.trim()||!Number.isFinite(rate)||Math.abs(rate)>1||!Number.isSafeInteger(time)||time<=start||time>end||time%60000!==0||seen.has(time))throw new Error('Invalid funding record');
   seen.add(time);
   const marks=await get('mark-price-kline',{symbol,interval:'1',start:String(time-60000),end:String(time-1),limit:'1'});
   const mark=Number(marks[0]?.[4]);
   if(marks.length!==1||Number(marks[0][0])!==time-60000||!Number.isFinite(mark)||mark<=0)throw new Error('Missing settlement mark proxy');
   events.push({symbol,time,rate,mark,markSource:'previous closed 1m mark candle'});
  }
  return events.sort((a,b)=>a.time-b.time);
 };
}
