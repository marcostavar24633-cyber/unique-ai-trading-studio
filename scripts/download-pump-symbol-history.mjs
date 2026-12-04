import {writeFile} from 'node:fs/promises';
import {createPumpScanner} from '../trading/pump-scanner.mjs';
import {normalizeBybitCandles,validateSnapshot} from '../trading/candles.mjs';
const [output,daysArg='30',...requested]=process.argv.slice(2);
const days=Number(daysArg),duration=300000;
if(!output||!Number.isInteger(days)||days<4||days>90||!requested.length||requested.length>30||
 new Set(requested).size!==requested.length||requested.some(s=>!/^[A-Z0-9]{2,30}$/.test(s)))
 throw new Error('Usage: node scripts/download-pump-symbol-history.mjs output.json 30 SYMBOLUSDT [SYMBOLUSDT...]');
const request=(url,options={})=>fetch(url,{...options,signal:AbortSignal.timeout(15000)});
const universe=await createPumpScanner(request).universe();
if(requested.some(s=>!universe.includes(s))) throw new Error('Symbol not in active USDT perpetual universe');
const end=Math.floor(Date.now()/duration)*duration,start=end-days*86400000,count=(end-start)/duration;
const datasets=[];
for(const symbol of requested){
 let cursor=end-1;
 const rows=[];
 while(rows.length<count){
  const url=new URL('https://api.bybit.com/v5/market/kline');
  url.search=new URLSearchParams({category:'linear',symbol,interval:'5',start:String(start),end:String(cursor),limit:String(Math.min(1000,count-rows.length))});
  const response=await request(url);
  if(!response.ok) throw new Error(symbol+' HTTP '+response.status);
  const body=await response.json();
  if(body.retCode!==0||body.result?.category!=='linear'||body.result?.symbol!==symbol||!Array.isArray(body.result.list)||!body.result.list.length)
   throw new Error(symbol+' invalid or empty history page');
  const page=normalizeBybitCandles(body.result.list);
  if(page[0][0]<start||page.at(-1)[0]>cursor) throw new Error(symbol+' page outside requested range');
  rows.push(...page);
  cursor=page[0][0]-1;
  await new Promise(resolve=>setTimeout(resolve,250));
 }
 rows.sort((a,b)=>a[0]-b[0]);
 if(rows.length!==count||rows[0][0]!==start) throw new Error(symbol+' incomplete history');
 validateSnapshot(rows,duration,end,count);
 datasets.push({source:'Bybit Linear',symbol,interval:'5m',start,end,rows});
 console.error(symbol+': '+rows.length+' verified candles');
}
await writeFile(output,JSON.stringify({source:'Bybit Linear',datasets}),{flag:'wx'});
console.error('Export saved: '+output);
