import {validateSnapshot} from './candles.mjs';

const validLinearSymbol=symbol=>typeof symbol==='string' && /^[A-Z0-9]+USDT$/.test(symbol);

export async function listReplayContracts({symbol,fetcher=fetch,signal}={}) {
 if(symbol!==undefined && !validLinearSymbol(symbol)) throw new RangeError('Укажите символ бессрочного USDT-контракта.');
 const contracts=new Map(), cursors=new Set();
 let cursor='';
 do {
  signal?.throwIfAborted();
  const url=new URL('https://api.bybit.com/v5/market/instruments-info');
  url.search=new URLSearchParams({category:'linear',limit:1000,...(symbol&&{symbol}),...(cursor&&{cursor})});
  const response=await fetcher(url,{signal,credentials:'omit'});
  if(!response.ok)throw Error('Каталог Bybit HTTP '+response.status);
  const {retCode,result}=await response.json();
  if(retCode!==0||result?.category!=='linear'||!Array.isArray(result.list))throw Error('Некорректный каталог Bybit.');
  for(const item of result.list){
   const {fundingInterval:minutes,launchTime}=item;
   if(item.contractType==='LinearPerpetual'&&item.quoteCoin==='USDT'&&item.status==='Trading'&&
      validLinearSymbol(item.symbol)&&(!symbol||symbol===item.symbol)&&Number.isSafeInteger(minutes)&&minutes>0&&
      Number.isSafeInteger(Number(launchTime))&&Number(launchTime)>0){
    contracts.set(item.symbol,{symbol:item.symbol,fundingIntervalMinutes:minutes,launchTime:Number(launchTime)});
   }
  }
  cursor=symbol?'':result.nextPageCursor;
  if(cursor&&cursors.has(cursor))throw Error('Каталог Bybit повторил страницу.');
  if(cursor)cursors.add(cursor);
 }while(cursor);
 signal?.throwIfAborted();
 return [...contracts.values()].sort((a,b)=>a.symbol.localeCompare(b.symbol));
}


export function downloadLinearHistory(options){
 return downloadCandleHistory(options, false);
}

export function downloadMarkPriceHistory(options){
 return downloadCandleHistory(options, true);
}

function parseNumber(value){
 return typeof value==='string'&&value.trim()!=='' ? Number(value) : NaN;
}

async function downloadCandleHistory({symbol,days=90,start:requestedStart,intervalMinutes=5,end=Math.floor(Date.now()/(intervalMinutes*60000))*intervalMinutes*60000,fetcher=fetch,onProgress=()=>{},signal}={}, markPrice){
 const endpoint=markPrice?'mark-price-kline':'kline';
 const width=markPrice?5:6;
 const duration=intervalMinutes*60000;
 const start=requestedStart ?? end-days*86400000;
 const count=(end-start)/duration,rows=[];
 if(![1,5,15].includes(intervalMinutes)||!validLinearSymbol(symbol)||
    (requestedStart===undefined&&!Number.isInteger(days))||
    !Number.isSafeInteger(start)||start<0||start%duration||
    !Number.isSafeInteger(end)||end%duration||end>Date.now()||
    count<2||end-start>90*86400000)throw new RangeError('Invalid history request');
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

export async function downloadFundingHistory({symbol,start,end,fetcher=fetch,signal,allowEmpty=false}){
 if(!validLinearSymbol(symbol)||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=end)throw new RangeError('Invalid funding range');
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
 if((!allowEmpty&&!events.length)||events.some((e,i)=>i&&e.time===events[i-1].time))throw Error('Missing or duplicate funding');
 return events;
}

// Reject gaps and schedule changes rather than assuming zero funding.

export async function downloadLinearResearchHistory({onProgress=()=>{},fundingIntervalMinutes,...options}={}){
 const candles=await downloadLinearHistory({
  ...options,onProgress:(count,total)=>onProgress('candles',count,total)
 });
 const markPrices=await downloadMarkPriceHistory({
  ...options,end:candles.end,onProgress:(count,total)=>onProgress('markPrices',count,total)
 });
 onProgress('funding');
 const events=await downloadFundingHistory({
  ...options,start:candles.start,end:candles.end,allowEmpty:fundingIntervalMinutes!==undefined
 });
 const fundingEvents=alignResearchFunding(candles,markPrices.rows,events,fundingIntervalMinutes);
 return {...candles,markPriceRows:markPrices.rows,fundingEvents,
  ...(fundingIntervalMinutes===undefined?{}:{fundingIntervalMinutes})};
}

export function alignResearchFunding({symbol,start,end,interval},markPriceRows,events,
 fundingIntervalMinutes=symbol==='ESPORTSUSDT'?240:480){
 const candleDuration=Number.parseInt(interval??'5m',10)*60000;
 const fundingInterval=fundingIntervalMinutes*60000;
 if(!Number.isSafeInteger(fundingIntervalMinutes)||fundingIntervalMinutes<=0||
    fundingIntervalMinutes>1440||fundingInterval%candleDuration) throw Error('Unsupported funding schedule');
 const firstFunding=Math.ceil(start/fundingInterval)*fundingInterval;
 const expectedCount=Math.ceil((end-firstFunding)/fundingInterval);
 if(!Array.isArray(events)||events.length!==expectedCount||events.some((event,index)=>
  event?.time!==firstFunding+index*fundingInterval||event.symbol!==symbol||!Number.isFinite(event.rate)
 )){
  throw Error('Incomplete or invalid funding history');
 }
 return events.map(({time,rate})=>({
  time,rate,symbol,markPrice:markPriceRows[(time-start)/(Number.parseInt(interval??'5m',10)*60000)][1]
 }));
}

export function validateLinearReplay(data) {
 const duration=({'1m':60000,'5m':300000,'15m':900000})[data?.interval];
 const {symbol,start,end,rows,markPriceRows,fundingEvents,fundingIntervalMinutes}=data??{};
 const defaultMinutes={ESPORTSUSDT:240,BTCUSDT:480,ETHUSDT:480,SOLUSDT:480};
 const minutes=fundingIntervalMinutes ?? defaultMinutes[symbol];
 const fundingInterval=minutes*60000;
 const count=(end-start)/duration;
 if(data?.source!=='Bybit Linear'||typeof symbol!=='string'||!/^[A-Z0-9]+USDT$/.test(symbol)||
    !duration||!Number.isSafeInteger(start)||start<0||start%duration||
    !Number.isSafeInteger(end)||end%duration||end>Date.now()||
    !Number.isSafeInteger(count)||count<2||end-start>90*86400000||
    !Number.isSafeInteger(minutes)||minutes<=0||minutes>1440||fundingInterval%duration||
    !Array.isArray(rows)||rows.length!==count||!Array.isArray(markPriceRows)||markPriceRows.length!==count||
    markPriceRows.some(row=>!Array.isArray(row)||row.length!==5)){
  throw new RangeError('Требуется полная история Bybit Linear с интервалом funding и свечами Mark Price.');
 }
 validateSnapshot(rows,duration,end,count);
 validateSnapshot(markPriceRows.map(row=>[...row,0]),duration,end,count);
 const expected=alignResearchFunding(data,markPriceRows,fundingEvents,minutes);
 if(expected.some((event,index)=>event.markPrice!==fundingEvents[index].markPrice)){
  throw new RangeError('Цена финансирования не совпадает с Mark Price.');
 }
 const archive={source:'Bybit Linear',symbol,interval:data.interval,start,end,
  fundingIntervalMinutes:minutes,rows,markPriceRows,fundingEvents:expected};
 return {symbol,rows,duration,fundingEvents:expected,archive};
}

export function validateEsportsReplay(data){
 const duration=({'1m':60000,'5m':300000,'15m':900000})[data?.interval];
 const count=14*86400000/duration;
 if(data?.source!=='Bybit Linear'||data.symbol!=='ESPORTSUSDT'||!duration||
    !Number.isSafeInteger(data.end)||data.end%duration!==0||data.end>Date.now()||
    data.start!==data.end-count*duration||!Array.isArray(data.rows)||data.rows.length!==count||
    !Array.isArray(data.markPriceRows)||data.markPriceRows.length!==count||
    data.markPriceRows.some(row=>!Array.isArray(row)||row.length!==5)){
  throw new RangeError('Требуется полная 14-дневная история Bybit Linear для ESPORTSUSDT.');
 }
 validateSnapshot(data.rows,duration,data.end,count);
 validateSnapshot(data.markPriceRows.map(row=>[...row,0]),duration,data.end,count);
 const fundingEvents=alignResearchFunding(data,data.markPriceRows,data.fundingEvents);
 if(fundingEvents.some((event,index)=>event.markPrice!==data.fundingEvents[index].markPrice)){
  throw new RangeError('Цена финансирования не совпадает с Mark Price.');
 }
 return {rows:data.rows,duration,fundingEvents};
}
