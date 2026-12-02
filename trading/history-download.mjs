export function downloadLinearHistory(options){
 return downloadCandleHistory(options, false);
}

export function downloadMarkPriceHistory(options){
 return downloadCandleHistory(options, true);
}

function parseNumber(value){
 return typeof value==='string'&&value.trim()!=='' ? Number(value) : NaN;
}

async function downloadCandleHistory({symbol,days=90,intervalMinutes=5,end=Math.floor(Date.now()/(intervalMinutes*60000))*intervalMinutes*60000,fetcher=fetch,onProgress=()=>{},signal}={}, markPrice){
 const endpoint=markPrice?'mark-price-kline':'kline';
 const width=markPrice?5:6;
 const duration=intervalMinutes*60000;
 if(![1,5].includes(intervalMinutes)||!['BTCUSDT','ETHUSDT','SOLUSDT'].includes(symbol)||!Number.isInteger(days)||days<1||days>90||!Number.isSafeInteger(end)||end%duration||end>Date.now())throw new RangeError('Invalid history request');
 const count=days*1440/intervalMinutes,start=end-count*duration,rows=[];
 let cursor=end-1;
 while(rows.length<count){
  signal?.throwIfAborted();
  const url=new URL('https://api.bybit.com/v5/market/'+endpoint);
  url.search=new URLSearchParams({category:'linear',symbol,interval:String(intervalMinutes),limit:String(Math.min(1000,count-rows.length)),start:String(start),end:String(cursor)});
  const response=await fetcher(url,{signal,credentials:'omit'});
  if(!response.ok)throw Error('Bybit '+endpoint+' HTTP '+response.status);
  const body=await response.json(),list=body.result?.list;
  if(body.retCode!==0||body.result?.category!=='linear'||body.result?.symbol!==symbol||!Array.isArray(list)||!list.length)throw Error('Invalid Bybit '+endpoint+' page');
  const page=list.map(r=>Array.isArray(r)?r.slice(0,width).map(parseNumber):[]).sort((a,b)=>a[0]-b[0]);
  if(page.some(r=>r.length!==width||!r.every(Number.isFinite)||r[0]<start||r[0]>cursor||r[0]%duration||r[3]<=0||r[2]<Math.max(r[1],r[4])||r[3]>Math.min(r[1],r[4])||(!markPrice&&r[5]<0)))throw Error('Invalid candle');
  rows.push(...page);cursor=page[0][0]-1;
  onProgress(rows.length,count);
  await new Promise(resolve=>setTimeout(resolve,200));
 }
 signal?.throwIfAborted();
 rows.sort((a,b)=>a[0]-b[0]);
 if(rows.length!==count||rows.some((r,i)=>r[0]!==start+i*duration))throw Error('Incomplete history or duplicates');
 return {source:'Bybit Linear',symbol,interval:intervalMinutes+'m',start,end,rows};
}

export async function downloadFundingHistory({symbol,start,end,fetcher=fetch,signal}){
 if(!['BTCUSDT','ETHUSDT','SOLUSDT'].includes(symbol)||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=end)throw new RangeError('Invalid funding range');
 const events=[];
 let cursor=end-1;
 while(cursor>=start){
  signal?.throwIfAborted();
  const url=new URL('https://api.bybit.com/v5/market/funding/history');
  url.search=new URLSearchParams({category:'linear',symbol,startTime:String(start),endTime:String(cursor),limit:'200'});
  const response=await fetcher(url,{signal,credentials:'omit'});
  if(!response.ok)throw Error('Funding HTTP '+response.status);
  const body=await response.json(),list=body.result?.list;
  if(body.retCode!==0||body.result?.category!=='linear'||!Array.isArray(list)||list.length>200)throw Error('Invalid funding response');
  if(!list.length)break;
  const page=list.map(r=>({time:parseNumber(r?.fundingRateTimestamp),rate:parseNumber(r?.fundingRate),symbol:r?.symbol}));
  if(page.some(e=>e.symbol!==symbol||!Number.isSafeInteger(e.time)||e.time<start||e.time>cursor||!Number.isFinite(e.rate)))throw Error('Invalid funding event');
  events.push(...page);cursor=Math.min(...page.map(e=>e.time))-1;
  await new Promise(resolve=>setTimeout(resolve,200));
 }
 signal?.throwIfAborted();
 events.sort((a,b)=>a.time-b.time);
 if(!events.length||events.some((e,i)=>i&&e.time===events[i-1].time))throw Error('Missing or duplicate funding');
 return events;
}

// The research export requires the standard eight-hour schedule for these
// contracts. Reject gaps and schedule changes rather than assuming zero funding.
const FUNDING_INTERVAL_MS=8*60*60*1000;

export async function downloadLinearResearchHistory({onProgress=()=>{},...options}={}){
 const candles=await downloadLinearHistory({
  ...options,onProgress:(count,total)=>onProgress('candles',count,total)
 });
 const markPrices=await downloadMarkPriceHistory({
  ...options,end:candles.end,onProgress:(count,total)=>onProgress('markPrices',count,total)
 });
 onProgress('funding');
 const events=await downloadFundingHistory({
  ...options,start:candles.start,end:candles.end
 });
 const fundingEvents=alignResearchFunding(candles,markPrices.rows,events);
 return {...candles,markPriceRows:markPrices.rows,fundingEvents};
}

export function alignResearchFunding({symbol,start,end,interval},markPriceRows,events){
 const firstFunding=Math.ceil(start/FUNDING_INTERVAL_MS)*FUNDING_INTERVAL_MS;
 const expectedCount=Math.ceil((end-firstFunding)/FUNDING_INTERVAL_MS);
 if(!Array.isArray(events)||events.length!==expectedCount||events.some((event,index)=>
  event?.time!==firstFunding+index*FUNDING_INTERVAL_MS||event.symbol!==symbol||!Number.isFinite(event.rate)
 )){
  throw Error('Incomplete or invalid funding history');
 }
 return events.map(({time,rate})=>({
  time,rate,symbol,markPrice:markPriceRows[(time-start)/(interval==='1m'?60000:300000)][1]
 }));
}
