import test from 'node:test';
import assert from 'node:assert/strict';
import {candles,pumpFundingHistory,assertLatestPumpFunding} from '../trading/bybit-pump-data.mjs';

test('pump candle loader validates prices, duplicates and turnover for market and mark data',async t=>{
  const step=300000, symbol='TESTUSDT';
  const candle=['300000','100','101','99','100','0','0'];
  let list=[candle];
  t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({retCode:0,result:{symbol,list}})));
  const load=(endpoint='kline',to=2*step)=>candles(endpoint,symbol,5,step,to);

  assert.deepEqual(await load(),[candle.map(Number)]);
  list=[candle,candle];
  await assert.rejects(load(),/свечи/);
  list=[candle.map((value,index)=>index===2?'98':value)];
  await assert.rejects(load(),/свечи/);
  list=[candle.map((value,index)=>index===6?'':value)];
  await assert.rejects(load(),/Invalid candle data/);
  list=[candle.slice(0,5)];
  assert.deepEqual(await load('mark-price-kline'),[candle.slice(0,5).map(Number)]);
  await assert.rejects(load(),/Invalid candle columns/);
  await assert.rejects(load('mark-price-kline',2*step-1),/Invalid candle data/);
});

test('pump funding loader paginates and rejects invalid or duplicate settlements',async t=>{
  const step=300000, symbol='TESTUSDT';
  const event=(index,rate='-0.001')=>({symbol,fundingRateTimestamp:String(index*step),fundingRate:rate});
  let respond=cursor=>cursor>=201*step ? Array.from({length:200},(_,i)=>event(201-i)) : [event(1,'0')];
  t.mock.method(globalThis,'fetch',async url=>{
    const list=respond(Number(url.searchParams.get('endTime')));
    return new Response(JSON.stringify({retCode:0,result:{list}}));
  });
  const load=()=>pumpFundingHistory(symbol,step,202*step);

  const history=await load();
  assert.equal(history.length,201);
  assert.deepEqual(history[0],[step,0]);
  assert.deepEqual(history.at(-1),[201*step,-0.001]);
  for (const list of [[event(1),event(1)], [event(1,'')], [event(202)],
    [{...event(1),symbol:'OTHERUSDT'}], [{...event(1),fundingRateTimestamp:String(step+1)}]]) {
    respond=()=>list;
    await assert.rejects(load(),/Invalid or duplicate funding/);
  }
  respond=()=>[];
  assert.deepEqual(await load(),[]);
});

test('latest scheduled funding waits for publication only when the settlement is in the open-position window',async t=>{
  const symbol='TESTUSDT', hour=3600000, step=300000, settlement=8*hour;
  const ticker={symbol,nextFundingTime:String(12*hour),fundingIntervalHour:'4'};
  t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({retCode:0,result:{list:[ticker]}})));
  await assert.rejects(assertLatestPumpFunding(symbol,settlement,settlement+step,[]),/Missing latest funding/);
  await assertLatestPumpFunding(symbol,settlement,settlement+step,[[settlement,0]]);
  await assertLatestPumpFunding(symbol,settlement+step,settlement+2*step,[]);
  await assertLatestPumpFunding(symbol,settlement-step,settlement,[]);
  ticker.fundingIntervalHour='';
  await assert.rejects(assertLatestPumpFunding(symbol,settlement,settlement+step,[]),/Invalid funding schedule/);
});
