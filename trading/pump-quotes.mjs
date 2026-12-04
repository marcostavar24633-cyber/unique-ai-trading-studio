// Public market data only. Mark prices are research proxies, not executable quotes.
export function createPumpQuoteProvider(request=fetch,{clock=Date.now,maxAge=30000}={}){
 return async function getQuotes(symbols){
  if(!Array.isArray(symbols)||symbols.some(s=>typeof s!=='string'||!/^[A-Z0-9]{2,30}$/.test(s)))throw new RangeError('Invalid symbols');
  if(!symbols.length)return {};
  const response=await request('https://api.bybit.com/v5/market/tickers?category=linear',{credentials:'omit',signal:AbortSignal.timeout(12000)});
  if(!response.ok)throw new Error('Bybit HTTP '+response.status);
  const body=await response.json(),now=clock();
  if(body.retCode!==0||body.result?.category!=='linear'||!Array.isArray(body.result.list)||
   !Number.isSafeInteger(body.time)||body.time>now||now-body.time>maxAge)throw new Error('Invalid or stale Bybit ticker snapshot');
  const requested=new Set(symbols),quotes=Object.create(null);
  for(const row of body.result.list){
   if(!requested.has(row.symbol))continue;
   const price=Number(row.markPrice);
   if(!Number.isFinite(price)||price<=0||Object.hasOwn(quotes,row.symbol))throw new Error('Invalid mark quote');
   quotes[row.symbol]={price,time:body.time};
  }
  if(Object.keys(quotes).length!==requested.size)throw new Error('Incomplete mark quotes');
  return quotes;
 };
}
