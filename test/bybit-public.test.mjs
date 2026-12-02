import test from 'node:test';
import assert from 'node:assert/strict';
import {createBybitPublic} from '../trading/bybit-public.mjs';

const symbol='BTCUSDT';
const row=(timestamp,openInterest='12.5')=>({timestamp:String(timestamp),openInterest});
const page=(list,nextPageCursor='')=>Response.json({retCode:0,result:{symbol,category:'linear',list,nextPageCursor}});

test('open interest history follows cursor, isolates linear market and sorts records',async()=>{
  const calls=[];
  const api=createBybitPublic(async(url,options)=>{
    calls.push(url.searchParams.get('cursor'));
    assert.equal(url.searchParams.get('category'),'linear');
    assert.equal(url.searchParams.get('symbol'),symbol);
    assert.equal(url.pathname,'/v5/market/open-interest');
    assert.equal(options.credentials,'omit');
    return calls.length===1?page([row(900000),row(600000)],'next'):page([row(300000)]);
  });
  const result=await api.openInterestHistory(symbol);
  assert.deepEqual(calls,[null,'next']);
  assert.deepEqual(result.rows.map(r=>r.timestamp),[300000,600000,900000]);
  assert.equal(result.complete,true);
  assert.equal(result.nextPageCursor,'');
});

test('page cap exposes incomplete history without extra requests',async()=>{
  let calls=0;
  const api=createBybitPublic(async()=>{calls++;return page([row(3000)],'next');});
  const result=await api.openInterestHistory(symbol,{maxPages:1});
  assert.equal(calls,1);
  assert.equal(result.complete,false);
  assert.equal(result.nextPageCursor,'next');
  await assert.rejects(api.openInterestHistory(symbol,{maxPages:0}),RangeError);
  assert.equal(calls,1);
});

test('duplicate records and repeating cursors fail closed',async()=>{
  for(const repeatedRecord of [true,false]){
    let calls=0;
    const api=createBybitPublic(async()=>{
      calls++;
      return page([row(repeatedRecord?3000:4000-calls*1000)],'next');
    });
    await assert.rejects(api.openInterestHistory(symbol),/duplicate|cursor/);
    assert.equal(calls,2);
  }
});

test('malformed market and HTTP limits reject partial histories',async()=>{
  for(const status of [403,429,503]){
    let calls=0;
    const api=createBybitPublic(async()=>++calls===1?page([row(3000)],'next'):new Response(null,{status}));
    await assert.rejects(api.openInterestHistory(symbol),new RegExp('HTTP '+status));
    assert.equal(calls,2);
  }
  const wrong=createBybitPublic(async()=>Response.json({retCode:0,result:{symbol:'ETHUSDT',list:[row(1000)]}}));
  await assert.rejects(wrong.openInterestHistory(symbol),/Invalid Bybit/);
});

test('open interest pagination rejects missing intervals, wrong row symbols and empty continuation pages',async()=>{
  let calls=0;
  const gap=createBybitPublic(async()=>++calls===1?page([row(900000)],'next'):page([row(300000)]));
  await assert.rejects(gap.openInterestHistory(symbol),/Gap/);
  const wrongRow=createBybitPublic(async()=>page([{...row(300000),symbol:'ETHUSDT'}]));
  await assert.rejects(wrongRow.openInterestHistory(symbol),/Invalid or duplicate/);
  const empty=createBybitPublic(async()=>page([],'next'));
  await assert.rejects(empty.openInterestHistory(symbol),/cursor/);
});

test('malformed REST envelopes and non-decimal records are rejected',async()=>{
  for(const body of [null, [], {retCode:0,result:[]}]){
    const api=createBybitPublic(async()=>Response.json(body));
    await assert.rejects(api.trades('linear',symbol),/Invalid Bybit response/);
  }
  for(const record of [row('1e3'),row('0x10'),row(1000,'0x10'),row(1000,'1e3'),{timestamp:true,openInterest:'12'}]){
    const api=createBybitPublic(async()=>page([record]));
    await assert.rejects(api.openInterestHistory(symbol),/Invalid or duplicate/);
  }
});
