import test from 'node:test';
import assert from 'node:assert/strict';
import {downloadLinearHistory, downloadLinearResearchHistory, validateEsportsReplay,validateLinearReplay,listReplayContracts} from '../trading/history-download.mjs';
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

const day = 86400000;
const fundingInterval = day / 3;
const researchEnd = Math.floor(end / day) * day;
const researchStart = researchEnd - day;
const symbol = 'BTCUSDT';

function researchFixture({missingFunding=false, invalidMarkPrice=false}={}){
 const candles=fixture();
 return async url=>{
  if(url.pathname.endsWith('/kline'))return candles.fetcher(url);
  const start=Number(url.searchParams.get('start'));
  const cursor=Number(url.searchParams.get('endTime'));
  const list=url.pathname.endsWith('/mark-price-kline')
   ? Array.from({length:288},(_,index)=>[
    String(start+index*300000),invalidMarkPrice?'':'110','111','109','110'
   ]).reverse()
   : Array.from({length:3},(_,index)=>researchStart+index*fundingInterval)
    .filter(time=>time<=cursor&&(!missingFunding||time!==researchStart+fundingInterval))
    .map(time=>({symbol,fundingRateTimestamp:String(time),fundingRate:'0.0001'})).reverse();
  return {ok:true,json:async()=>({retCode:0,result:{category:'linear',symbol,list}})};
 };
}

test('exports funding with aligned Mark Price opens and preserves trade candles',async()=>{
 const progress=[];
 const result=await downloadLinearResearchHistory({
  symbol,days:1,end:researchEnd,fetcher:researchFixture(),
  onProgress:stage=>progress.push(stage)
 });
 assert.equal(result.rows[0][1],100);
 assert.equal(result.markPriceRows.length,288);
 assert.deepEqual(result.fundingEvents,Array.from({length:3},(_,i)=>({
  time:researchStart+i*fundingInterval,rate:0.0001,symbol,markPrice:110
 })));
 assert.deepEqual(progress,['candles','markPrices','funding']);
});

test('rejects gaps in funding and malformed mark prices',async()=>{
 const options={symbol,days:1,end:researchEnd};
 await assert.rejects(downloadLinearResearchHistory({
  ...options,fetcher:researchFixture({missingFunding:true})
 }),/Incomplete or invalid funding history/);
 await assert.rejects(downloadLinearResearchHistory({
  ...options,fetcher:researchFixture({invalidMarkPrice:true})
 }),/Invalid candle/);
});

test('cancellation after candle progress prevents the next stage',async()=>{
 const controller=new AbortController();
 const fetcher=fixture();
 await assert.rejects(downloadLinearResearchHistory({
  symbol,days:1,end:researchEnd,signal:controller.signal,fetcher:fetcher.fetcher,
  onProgress:()=>controller.abort()
 }),{name:'AbortError'});
 assert.equal(fetcher.calls(),1);
});

test('ESPORTS import requires the four-hour funding schedule and aligned mark price',()=>{
 const duration=900000;
 const rows=Array.from({length:14*96},(_,i)=>[i*duration,100,101,99,100,10]);
 const markPriceRows=rows.map(row=>row.slice(0,5));
 const fundingEvents=Array.from({length:14*6},(_,i)=>({
  time:i*4*3600000, rate:0.001, symbol:'ESPORTSUSDT',markPrice:100
 }));
 const data={source:'Bybit Linear',symbol:'ESPORTSUSDT',interval:'15m',
  start:0,end:rows.length*duration,rows,markPriceRows,fundingEvents};
 assert.equal(validateEsportsReplay(data).fundingEvents.length,84);
 assert.throws(()=>validateEsportsReplay({...data,fundingEvents:fundingEvents.slice(1)}),/funding history/);
 fundingEvents[0].markPrice=101;
 assert.throws(()=>validateEsportsReplay(data),/Mark Price/);
});

test('linear replay imports another USDT contract with its declared funding schedule',()=>{
 const duration=300000, symbol='WIFUSDT';
 const rows=Array.from({length:24},(_,i)=>[i*duration,100,101,99,100,10]);
 const markPriceRows=rows.map(row=>row.slice(0,5));
 const fundingEvents=[0,3600000].map(time=>({time,rate:-0.001,symbol,markPrice:100}));
 const data={source:'Bybit Linear',symbol,interval:'5m',fundingIntervalMinutes:60,
  start:0,end:rows.length*duration,rows,markPriceRows,fundingEvents};
 assert.equal(validateLinearReplay(data).symbol,symbol);
 assert.deepEqual(validateLinearReplay(data).fundingEvents,fundingEvents);
 assert.throws(()=>validateLinearReplay({...data,fundingIntervalMinutes:undefined}),/интервалом funding/);
 assert.throws(()=>validateLinearReplay({...data,fundingEvents:fundingEvents.slice(1)}),/funding history/);
 assert.throws(()=>validateLinearReplay({...data,fundingEvents:[{...fundingEvents[0],markPrice:99},fundingEvents[1]]}),/Mark Price/);
 const tradeGap=rows.map(row=>[...row]); tradeGap[4][0]+=duration;
 assert.throws(()=>validateLinearReplay({...data,rows:tradeGap}),/свечи/);
});

test('direct replay loads a ranged contract using its catalogue funding schedule',async()=>{
 const contract='WIFUSDT', step=300000, start=3600000, end=start+2*3600000;
 const fetcher=async url=>{
  const params=url.searchParams;
  const route=url.pathname.split('/').at(-1);
  let list=[];
  if(route==='instruments-info'){
   list=[
    {symbol:contract,quoteCoin:'USDT',status:'Trading',contractType:'LinearPerpetual',launchTime:'1',fundingInterval:60},
    {symbol:'FAKEUSDT',quoteCoin:'USDT',status:'Trading',contractType:'LinearFutures',launchTime:'1',fundingInterval:60},
   ];
  }else if(route==='history'){
   if(Number(params.get('endTime'))>=start)list=[0,1].map(i=>({
    symbol:contract,fundingRateTimestamp:String(start+i*3600000),fundingRate:'0',
   }));
  }else{
   assert.equal(Number(params.get('start')),start);
   list=Array.from({length:24},(_,i)=>[start+i*step,100,101,99,100,...(route==='kline'?[10,1000]:[])].map(String));
  }
  return new Response(JSON.stringify({retCode:0,result:{category:'linear',symbol:contract,list}}));
 };
 const catalogue=await listReplayContracts({fetcher});
 assert.deepEqual(catalogue,[{symbol:contract,fundingIntervalMinutes:60,launchTime:1}]);
 const downloaded=await downloadLinearResearchHistory({symbol:contract,start,end,intervalMinutes:5,
  fundingIntervalMinutes:catalogue[0].fundingIntervalMinutes,fetcher});
 const result=validateLinearReplay(downloaded);
 assert.equal(result.symbol,contract);
 assert.equal(result.rows.length,24);
 assert.equal(result.fundingEvents.length,2);
});

test('verified replay archive round-trips with funding schedule, prices and metadata',()=>{
 const symbol='WIFUSDT',step=300000;
 const rows=[[0,100,101,99,100,10],[step,100,101,99,100,10]];
 const input={source:'Bybit Linear',symbol,interval:'5m',start:0,end:2*step,rows,
  markPriceRows:rows.map(row=>row.slice(0,5)),fundingIntervalMinutes:60,
  fundingEvents:[{symbol,time:0,markPrice:100,rate:0}],unrelated:'ignored'};
 const original=validateLinearReplay(input);
 const archive=JSON.parse(JSON.stringify(original.archive));
 assert.equal(archive.unrelated,undefined);
 assert.equal(archive.fundingIntervalMinutes,60);
 assert.deepEqual(validateLinearReplay(archive),original);
});
