import test from 'node:test';
import assert from 'node:assert/strict';
import {createPaper,defaults} from '../trading/paper.mjs';
import {protectiveStop} from '../trading/protective-stop.mjs';
for (const side of ['long','short']) {
 test(side+' protective stop activates only after candle closes and survives restore',()=>{
  const config={...defaults,balance:50,fee:0,slippage:0};
  const options={allowShort:true,protectiveStops:true};
  const p=createPaper(config,undefined,options);
  const d=side==='long'?1:-1;
  p.step([1,100,100,100,100],{side,risk:2});
  const close=100+d*2.5;
  p.step([2,100,Math.max(100,close),Math.min(100,close),close]);
  assert.equal(p.snapshot().position.stop,100);
  const restored=createPaper(config,p.save(),options);
  restored.step([3,close,Math.max(close,100),Math.min(close,100),100]);
  assert.equal(restored.snapshot().position,null);
  assert.ok(Math.abs(restored.journal()[0].pnl)<1e-9);
 });
 test(side+' trailing stop never loosens',()=>{
  const d=side==='long'?1:-1;
  const p={side,entry:100,stop:100-d*2,initialStop:100-d*2,qty:1};
  const next=protectiveStop(p,100+d*6);
  assert.equal(next,100+d*4);
  assert.equal(protectiveStop({...p,stop:next},100+d*3),next);
 });
}
