import test from 'node:test';
import assert from 'node:assert/strict';
import {createLiveEntryGate} from '../trading/live-entry-gate.mjs';

const ready=at=>({enabled:true,ready:true,bookAt:at,candleAt:at,subscribedAt:at-60000,tapeAvailable:true});

test('entry gate rejects missing and stale data independently',()=>{
  const at=200000, gate=createLiveEntryGate({now:()=>at});
  for(const change of [
    {enabled:false},{ready:false},{bookAt:undefined},{bookAt:at-15001},
    {bookAt:at+5001},{candleAt:at-90001},{candleAt:at+5001},
    {subscribedAt:at-59999},{subscribedAt:null},{tapeAvailable:false}
  ]){
    assert.equal(gate.observe({...ready(at),...change}),false);
    assert.equal(gate.allows(at,{...ready(at),...change}),false);
  }
  assert.equal(gate.observe(ready(at)),true);
  assert.equal(gate.allows(at,ready(at)),true);
});

test('disconnect resets eligibility and recovery cannot authorize earlier candles',()=>{
  let at=200000;
  const gate=createLiveEntryGate({now:()=>at});
  assert.equal(gate.observe(ready(at)),true);
  assert.equal(gate.allows(at-1,ready(at)),false);
  assert.equal(gate.allows(at+1,ready(at)),false);
  at+=1000;
  assert.equal(gate.observe({...ready(at),ready:false}),false);
  at+=1000;
  const subscribedAt=at;
  assert.equal(gate.observe({...ready(at),subscribedAt}),false);
  at+=59999;
  assert.equal(gate.observe({...ready(at),subscribedAt}),false);
  at++;
  const state={...ready(at),subscribedAt};
  assert.equal(gate.observe(state),true);
  assert.equal(gate.allows(at-1,state),false);
  assert.equal(gate.allows(at,state),true);
});

test('explicit reset and temporary tape loss both invalidate the prior observation period',()=>{
  let at=200000;
  const gate=createLiveEntryGate({now:()=>at});
  gate.observe(ready(at));
  const old=at;
  at+=1000;
  assert.equal(gate.allows(old,ready(at)),true);
  gate.reset();
  assert.equal(gate.allows(old,ready(at)),false);
  at+=1000;
  gate.observe({...ready(at),tapeAvailable:false});
  at+=1000;
  assert.equal(gate.allows(old,ready(at)),false);
  assert.equal(gate.allows(at,ready(at)),true);
});


test('observation gap invalidates earlier candles even when feed timestamps are fresh',()=>{
  let at=200000;
  const gate=createLiveEntryGate({now:()=>at});
  const initial=at;
  gate.observe(ready(at));
  at+=5000;
  assert.equal(gate.allows(initial,ready(at)),true);
  at+=5001;
  assert.equal(gate.allows(initial,ready(at)),false);
  assert.equal(gate.allows(at-1,ready(at)),false);
  assert.equal(gate.allows(at,ready(at)),true);
});

test('clock regression invalidates observation period even when clock stays above original start',()=>{
  let at=200000;
  const gate=createLiveEntryGate({now:()=>at});
  const initial=at;
  gate.observe(ready(at));
  at+=4000;
  assert.equal(gate.allows(initial,ready(at)),true);
  at-=1000;
  assert.equal(gate.allows(initial,ready(at)),false);
  assert.equal(gate.allows(at,ready(at)),true);
});

test('invalid clock readings fail closed and custom observation gap is enforced',()=>{
  let at=200000;
  const gate=createLiveEntryGate({now:()=>at,maxObservationGapMs:1000});
  gate.observe(ready(at));
  const initial=at;
  at+=1001;
  assert.equal(gate.allows(initial,ready(at)),false);
  for(const value of [NaN,Infinity,0,-1,200000.5]){
    at=value;
    assert.equal(gate.observe(ready(at)),false);
    assert.equal(gate.allows(initial,ready(at)),false);
  }
  at=210000;
  assert.equal(gate.allows(initial,ready(at)),false);
  assert.equal(gate.allows(at,ready(at)),true);
  for(const gap of [0,-1,NaN,Infinity])assert.throws(()=>createLiveEntryGate({maxObservationGapMs:gap}),RangeError);
});
