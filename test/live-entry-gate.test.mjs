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
