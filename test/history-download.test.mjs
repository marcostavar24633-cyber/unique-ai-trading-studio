import test from 'node:test';
import assert from 'node:assert/strict';
import {downloadLinearHistory} from '../trading/history-download.mjs';
const end=1796000100000;
function fixture({gap=false}={}){
 let calls=0;
 const fetcher=async url=>{
  calls++;
  assert.equal(url.searchParams.get('category'),'linear');
  const cursor=Number(url.searchParams.get('end'));
  const limit=Number(url.searchParams.get('limit'));
  const last=Math.floor(cursor/300000)*300000;
  const list=Array.from({length:limit},(_,i)=>[String(last-i*300000),'100','101','99','100','10']);
  if(gap)list[1]=list[0];
  return {ok:true,json:async()=>({retCode:0,result:{category:'linear',symbol:'BTCUSDT',list}})};
 };
 return {fetcher,calls:()=>calls};
}
test('downloads four days across two pages in chronological order',async()=>{
 const f=fixture(),progress=[];
 const result=await downloadLinearHistory({symbol:'BTCUSDT',days:4,end,fetcher:f.fetcher,onProgress:n=>progress.push(n)});
 assert.equal(f.calls(),2);
 assert.equal(result.rows.length,1152);
 assert.deepEqual(progress,[1000,1152]);
 assert.equal(result.rows.at(-1)[0],end-300000);
});
test('rejects duplicate candles',async()=>{
 await assert.rejects(downloadLinearHistory({symbol:'BTCUSDT',days:1,end,fetcher:fixture({gap:true}).fetcher}),/Incomplete history/);
});
test('reports HTTP 403 without fallback',async()=>{
 await assert.rejects(downloadLinearHistory({symbol:'BTCUSDT',days:1,end,fetcher:async()=>({ok:false,status:403})}),/403/);
});
