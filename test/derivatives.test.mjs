import test from 'node:test';
import assert from 'node:assert/strict';
import {getDerivatives} from '../trading/derivatives.mjs';

const symbol='BTCUSDT', at=1700000000000;
const oi=(timestamp,openInterest)=>({timestamp:String(timestamp),openInterest:String(openInterest)});
const funding=(timestamp,fundingRate)=>({symbol,fundingRateTimestamp:String(timestamp),fundingRate:String(fundingRate)});
const result=list=>Response.json({retCode:0,result:{symbol,category:'linear',list}});
const request=(open,fund)=>async url=>{
  assert.equal(url.searchParams.get('category'),'linear');
  assert.equal(url.searchParams.get('symbol'),symbol);
  if(url.pathname.endsWith('/open-interest'))return result(open);
  return Response.json({retCode:0,result:{category:'linear',list:fund}});
};

test('derivative summaries sort observations and retain signed decimal funding rate',async()=>{
  const [o,f]=await getDerivatives(symbol,request([oi(at,125),oi(at-300000,100)],[funding(at-1000,-0.0001)]),{now:()=>at});
  assert.equal(o.status,'fulfilled');
  assert.deepEqual(o.value,{category:'linear',symbol,timestamp:at,openInterest:125,change5m:0.25});
  assert.equal(f.status,'fulfilled');
  assert.equal(f.value.fundingRate,-0.0001);
});

test('missing interval or zero baseline suppresses relative change',async()=>{
  for(const previous of [oi(at-600000,100),oi(at-300000,0)]){
    const [o]=await getDerivatives(symbol,request([oi(at,125),previous],[]),{now:()=>at});
    assert.equal(o.status,'fulfilled');
    assert.equal(o.value.change5m,null);
  }
});

test('stale OI or future funding does not invalidate independent valid source',async()=>{
  const [a,b]=await getDerivatives(symbol,request([oi(at-900001,100)],[funding(at-1000,0)]),{now:()=>at});
  assert.equal(a.status,'rejected');assert.equal(b.status,'fulfilled');
  const [c,d]=await getDerivatives(symbol,request([oi(at,100)],[funding(at+5001,0)]),{now:()=>at});
  assert.equal(c.status,'fulfilled');assert.equal(d.status,'rejected');
});

test('HTTP failures and empty histories do not yield invented values',async()=>{
  const [o,f]=await getDerivatives(symbol,async url=>url.pathname.endsWith('/open-interest')?new Response(null,{status:429}):result([]),{now:()=>at});
  assert.equal(o.status,'rejected');assert.equal(f.status,'rejected');
});
