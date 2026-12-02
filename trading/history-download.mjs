export async function downloadLinearHistory({symbol,days=90,end=Math.floor(Date.now()/300000)*300000,fetcher=fetch,onProgress=()=>{},signal}={}){
 if(!['BTCUSDT','ETHUSDT','SOLUSDT'].includes(symbol)||!Number.isInteger(days)||days<1||days>90||!Number.isSafeInteger(end)||end%300000||end>Date.now())throw new RangeError('Invalid history request');
 const count=days*288,start=end-count*300000,rows=[];
 let cursor=end-1;
 while(rows.length<count){
  const url=new URL('https://api.bybit.com/v5/market/kline');
  url.search=new URLSearchParams({category:'linear',symbol,interval:'5',limit:String(Math.min(1000,count-rows.length)),start:String(start),end:String(cursor)});
  const response=await fetcher(url,{signal,credentials:'omit'});
  if(!response.ok)throw Error('Bybit HTTP '+response.status);
  const body=await response.json(),list=body.result?.list;
  if(body.retCode!==0||body.result?.category!=='linear'||body.result?.symbol!==symbol||!Array.isArray(list)||!list.length)throw Error('Invalid Bybit page');
  const page=list.map(r=>r.slice(0,6).map(Number)).sort((a,b)=>a[0]-b[0]);
  if(page.some(r=>r.length!==6||!r.every(Number.isFinite)||r[0]<start||r[0]>cursor||r[0]%300000||r[3]<=0||r[2]<Math.max(r[1],r[4])||r[3]>Math.min(r[1],r[4])||r[5]<0))throw Error('Invalid candle');
  rows.push(...page);cursor=page[0][0]-1;
  onProgress(rows.length,count);
  await new Promise(resolve=>setTimeout(resolve,200));
 }
 rows.sort((a,b)=>a[0]-b[0]);
 if(rows.length!==count||rows.some((r,i)=>r[0]!==start+i*300000))throw Error('Incomplete history or duplicates');
 return {source:'Bybit Linear',symbol,interval:'5m',start,end,rows};
}
