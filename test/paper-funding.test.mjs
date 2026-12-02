import test from 'node:test';
import assert from 'node:assert/strict';
import {createPaper,defaults} from '../trading/paper.mjs';
const config={...defaults,balance:50};
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-9);
for(const side of ['long','short']) for(const rate of [.001,-.001]) {
 test('funding '+side+' '+rate,()=>{
  const p=createPaper(config,undefined,{allowShort:true});
  p.step([0,100,100,100,100],{side,risk:2});
  p.step([300000,100,100,100,100]);
  const before=p.snapshot();
  assert.ok(before.position);
  const event={time:300000,markPrice:100,rate};
  const expected=before.position.qty*100*rate*(side==='short'?1:-1);
  near(p.applyFunding(event),expected);
  near(p.snapshot().equity,before.equity+expected);
  const restored=createPaper(config,p.save(),{allowShort:true});
  assert.equal(restored.applyFunding(event),0);
  near(restored.snapshot().equity,before.equity+expected);
  restored.finish();
  near(restored.journal()[0].funding,expected);
  near(restored.journal()[0].pnl,restored.snapshot().cash-50);
 });
}
test('funding without position is zero',()=>{
 const p=createPaper(config);
 p.step([0,100,100,100,100]);
 assert.equal(p.applyFunding({time:0,markPrice:100,rate:.001}),0);
});
