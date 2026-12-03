import {normalizeBybitCandles} from './candles.mjs';
import {pumpCorrection} from './pump-correction.mjs';

export function createPumpScanner(request=fetch) {
  async function get(endpoint,params) {
    const url=new URL('https://api.bybit.com/v5/market/'+endpoint);
    url.search=new URLSearchParams({category:'linear',...params});
    const response=await request(url,{credentials:'omit',signal:AbortSignal.timeout(12000)});
    if(!response.ok) throw new Error('Bybit HTTP '+response.status);
    const body=await response.json();
    if(body?.retCode!==0||!Array.isArray(body.result?.list)||body.result.category!=='linear')
      throw new Error('Invalid Bybit response');
    return body.result;
  }
  async function universe() {
    const symbols=new Set(), cursors=new Set();
    let cursor='';
    for(let page=0;page<50;page++){
      const result=await get('instruments-info',{limit:'500',status:'Trading',...(cursor?{cursor}:{})});
      for(const row of result.list){
        if(row.status==='Trading'&&row.contractType==='LinearPerpetual'&&row.settleCoin==='USDT'&&/^[A-Z0-9]{2,30}$/.test(row.symbol)) symbols.add(row.symbol);
      }
      cursor=result.nextPageCursor??'';
      if(typeof cursor!=='string'||(cursor&&cursors.has(cursor))) throw new Error('Invalid cursor');
      if(!cursor) return [...symbols].sort();
      cursors.add(cursor);
    }
    throw new Error('Incomplete instrument universe');
  }
  async function scan({cutoff,concurrency=3,offset=0,limit=30,options={}}={}) {
    if(!Number.isSafeInteger(cutoff)||cutoff<300000||!Number.isSafeInteger(concurrency)||concurrency<1||concurrency>5||
      !Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>100)
      throw new RangeError('Invalid scan parameters');
    const symbols=await universe(), batch=symbols.slice(offset,offset+limit);
    const signals=[],errors=[];
    let next=0;
    await Promise.all(Array.from({length:Math.min(concurrency,batch.length)},async()=>{
      while(next<batch.length){
        const symbol=batch[next++];
        try{
          const result=await get('kline',{symbol,interval:'5',limit:'1000',end:String(cutoff-1)});
          if(result.symbol!==symbol) throw new Error('Symbol mismatch');
          const signal=pumpCorrection(normalizeBybitCandles(result.list),{...options,duration:300000,cutoff});
          if(signal) signals.push({symbol,...signal});
        }catch(error){errors.push({symbol,error:String(error.message??error)});}
      }
    }));
    signals.sort((a,b)=>b.pumpPct-a.pumpPct||a.symbol.localeCompare(b.symbol));
    errors.sort((a,b)=>a.symbol.localeCompare(b.symbol));
    return {cutoff,total:symbols.length,attempted:batch.length,signals,errors,
      nextOffset:offset+batch.length<symbols.length?offset+batch.length:null};
  }
  return Object.freeze({universe,scan});
}
