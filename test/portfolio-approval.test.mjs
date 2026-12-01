import test from 'node:test';
import assert from 'node:assert/strict';
import {createPortfolioApproval} from '../trading/portfolio-approval.mjs';
import {createPaper,defaults} from '../trading/paper.mjs';
const time=1700000000000;
const order={time,entry:100,stop:90,qty:5,cost:500.5};
const context={asOf:time,category:'spot',equity:10000,positions:[]};
function check(change={},options={}){
  const decisions=[];
  const approve=createPortfolioApproval({symbol:'BTCUSDT',getContext:()=>({...context,...change}),onDecision:d=>decisions.push(d),...options});
  return {allowed:approve(order),decision:decisions[0]};
}
test('approval includes modeled entry costs and exit fees and slippage',()=>{
  const {allowed,decision}=check();
  assert.equal(allowed,true);
  const expected=order.cost-order.qty*order.stop*(1-0.0005)*(1-0.001);
  assert.ok(Math.abs(decision.candidateRisk-expected)<1e-9);
  assert.ok(decision.candidateRisk>50);
});
test('costs can push candidate above concentration limit',()=>{
  const {allowed,decision}=check({equity:5000});
  assert.equal(allowed,false);
  assert.ok(decision.reasons.includes('CORRELATED_STOP_RISK'));
});
test('missing future stale and mixed-market contexts deny approval',()=>{
  for(const change of [{asOf:time-1},{asOf:time+1},{category:'linear'},{positions:null},{equity:0}]){
    const result=check(change);
    assert.equal(result.allowed,false);
    assert.deepEqual(result.decision.reasons,['PORTFOLIO_CONTEXT_INVALID']);
  }
});
test('missing correlation denies a second distinct asset',()=>{
  const {allowed,decision}=check({positions:[{symbol:'ETHUSDT',category:'spot',price:100,stop:90,qty:2}]});
  assert.equal(allowed,false);
  assert.ok(decision.reasons.includes('CORRELATION_UNAVAILABLE'));
});
test('context and audit callback failures fail closed',()=>{
  for(const options of [{getContext:()=>{throw Error('offline');}},{onDecision:()=>{throw Error('audit');}}])
    assert.equal(check({},options).allowed,false);
});
test('paper engine obeys portfolio approval and preserves rejected capital',()=>{
  const config={...defaults,fee:0,slippage:0};
  const approval=createPortfolioApproval({symbol:'BTCUSDT',fee:0,slippage:0,getContext:()=>({...context,maxCorrelatedRisk:0.001})});
  const engine=createPaper(config,undefined,{approveEntry:approval});
  engine.step([time,100,101,99,100,10],{risk:5});
  assert.equal(engine.snapshot().position,null);
  assert.equal(engine.snapshot().cash,config.balance);
});
