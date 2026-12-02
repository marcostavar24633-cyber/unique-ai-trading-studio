import { compareFixedStrategies } from '../trading/backtest.mjs';
import { defaults } from '../trading/paper.mjs';
const end = Number(process.argv[2] ?? 1796083199999);
if (!Number.isSafeInteger(end) || end <= 0 || end >= Date.now()) throw new RangeError('Invalid historical end');
const config = {...defaults,balance:50};
const output=[];
for (const symbol of ['BTCUSDT','ETHUSDT','SOLUSDT']) {
 const url=new URL('https://api.bybit.com/v5/market/kline');
 url.search=new URLSearchParams({category:'spot',symbol,interval:'5',limit:'1000',end:String(end)});
 const response=await fetch(url,{signal:AbortSignal.timeout(20000)});
 if (!response.ok) throw Error(symbol+' HTTP '+response.status);
 const body=await response.json();
 if(body.retCode!==0 || body.result?.symbol!==symbol || body.result?.category!=='spot' || !Array.isArray(body.result.list)) throw Error('Invalid response');
 const rows=body.result.list.map(r=>r.slice(0,6).map(Number)).filter(r=>r[0]+300000<=end+1).sort((a,b)=>a[0]-b[0]);
 if(rows.length!==1000 || rows.some((r,i)=>i>0&&r[0]-rows[i-1][0]!==300000)) throw Error('Incomplete history');
 output.push({symbol,first:rows[0][0],last:rows.at(-1)[0],results:compareFixedStrategies(rows,config)});
}
console.log(JSON.stringify({end,config,output},null,2));
