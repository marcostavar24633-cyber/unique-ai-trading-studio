import test from 'node:test';
import assert from 'node:assert/strict';
import {createPortfolioSession} from '../trading/portfolio-session.mjs';
const config={fee:0,slippage:0};
const time=1700000000000;
const batch=(t,price=100)=>({time:t,bars:{BTCUSDT:[t,price,price+1,price-1,price,10]},signals:{BTCUSDT:{risk:5}},allowEntry:true});
test('session automatically records each processed batch and resumes exactly',()=>{
  const session=createPortfolioSession(config,{maxPoints:2});
  session.step(batch(time));
  session.setKillSwitch(true);
  const restored=createPortfolioSession(config,{maxPoints:2,checkpoint:JSON.parse(JSON.stringify(session.save()))});
  assert.deepEqual(restored.snapshot(),session.snapshot());
  for(const [t,price] of [[time+60000,90],[time+120000,100]]){
    assert.deepEqual(restored.step(batch(t,price)),session.step(batch(t,price)));
  }
  assert.deepEqual(restored.save(),session.save());
  const state=restored.snapshot();
  assert.equal(state.portfolio.positions.length,0);
  assert.equal(state.portfolio.journal.length,1);
  assert.equal(state.history.equity,state.portfolio.equity);
  assert.equal(state.history.netProfit,-100);
  assert.equal(state.history.observations,3);
  assert.equal(state.series.length,2);
});
test('valid checkpoints from different sessions cannot be mixed',()=>{
  const a=createPortfolioSession(config),b=createPortfolioSession(config);
  a.step(batch(time));
  b.step({...batch(time),allowEntry:false});
  const checkpoint=a.save();
  checkpoint.history=b.save().history;
  assert.throws(()=>createPortfolioSession(config,{checkpoint}),/disagree/);
  const other=createPortfolioSession(config);
  other.step(batch(time+60000));
  checkpoint.history=other.save().history;
  assert.throws(()=>createPortfolioSession(config,{checkpoint}),/disagree/);
});
test('failed batch blocks further use until recovery from a consistent checkpoint',()=>{
  const session=createPortfolioSession(config);
  session.step(batch(time));
  const checkpoint=session.save();
  assert.throws(()=>session.step(batch(time)),RangeError);
  assert.throws(()=>session.save(),/requires recovery/);
  assert.throws(()=>session.snapshot(),/requires recovery/);
  assert.throws(()=>session.step(batch(time+60000)),/requires recovery/);
  const restored=createPortfolioSession(config,{checkpoint});
  restored.step(batch(time+60000));
  assert.equal(restored.snapshot().history.observations,2);
});
test('empty session round trip and malformed envelope rejection',()=>{
  const session=createPortfolioSession(config);
  assert.deepEqual(createPortfolioSession(config,{checkpoint:session.save()}).snapshot(),session.snapshot());
  for(const checkpoint of [null,{}, {version:2}, {version:1,portfolio:session.save().portfolio}])
    assert.throws(()=>createPortfolioSession(config,{checkpoint}),RangeError);
});
