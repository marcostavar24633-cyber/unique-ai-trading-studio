import { compareFixedStrategies } from '../trading/backtest.mjs';
import { defaults } from '../trading/paper.mjs';
import { readFile } from 'node:fs/promises';
const dataset = process.argv[3] ? JSON.parse(await readFile(process.argv[3],'utf8')) : null;
if (dataset && (dataset.source !== 'Bybit Spot' || dataset.interval !== '5m')) throw Error('Invalid dataset metadata');
const end = Number(process.argv[2] ?? 1796083199999);
if (!Number.isSafeInteger(end) || end <= 0 || end >= Date.now()) throw new RangeError('Invalid historical end');
const config = {...defaults,balance:50};
const output=[];
const count=Number(process.env.HISTORY_CANDLES ?? 1000);
if(!Number.isSafeInteger(count)||count<1000||count>25920) throw Error('Invalid history length');
const source = process.env.HISTORY_SOURCE === 'binance' ? 'Binance Spot' : 'Bybit Spot';
if(dataset && source !== 'Bybit Spot') throw Error('Dataset source mismatch');
for (const symbol of ['BTCUSDT','ETHUSDT','SOLUSDT']) {
 const url=new URL('https://api.bybit.com/v5/market/kline');
 url.search=new URLSearchParams({category:'spot',symbol,interval:'5',limit:'1000',end:String(end)});
 let body;
 if (source === 'Binance Spot') {
 const combined=[];
 for(let cursor=end;combined.length<count;) {
 const archive = new URL('https://data-api.binance.vision/api/v3/klines');
 archive.search = new URLSearchParams({symbol,interval:'5m',limit:String(Math.min(1000,count-combined.length)),endTime:String(cursor)});
 const response = await fetch(archive,{signal:AbortSignal.timeout(20000)});
 if (!response.ok) throw Error(symbol+' Binance HTTP '+response.status);
 const list = await response.json();
 if (!Array.isArray(list)||!list.length||!Number.isSafeInteger(list[0][0])||list[0][0]>cursor) throw Error('Invalid Binance response');
 combined.push(...list);
 cursor=list[0][0]-1;
 await new Promise(resolve=>setTimeout(resolve,150));
 }
 body = {retCode:0,result:{symbol,category:'spot',list:combined}};
 } else if (dataset) { body = dataset.responses?.[symbol]; } else {
 const response=await fetch(url,{signal:AbortSignal.timeout(20000)});
 if (!response.ok) throw Error(symbol+' HTTP '+response.status);
 body=await response.json();
 }
 if(body?.retCode!==0 || body.result?.symbol!==symbol || body.result?.category!=='spot' || !Array.isArray(body.result.list)) throw Error('Invalid response');
 const rows=body.result.list.map(r=>r.slice(0,6).map(Number)).filter(r=>r[0]+300000<=end+1).sort((a,b)=>a[0]-b[0]);
 if(rows.length!==count || rows.at(-1)[0]+300000!==end+1 || rows.some((r,i)=>i>0&&r[0]-rows[i-1][0]!==300000)) throw Error('Incomplete history');
 output.push({symbol,first:rows[0][0],last:rows.at(-1)[0],results:compareFixedStrategies(rows,config)});
}
console.log(JSON.stringify({end,count,source,input:dataset?'file':'public API',config,output},null,2));
