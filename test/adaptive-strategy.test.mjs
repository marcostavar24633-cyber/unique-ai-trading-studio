import test from 'node:test';
import assert from 'node:assert/strict';
import {adaptiveStrategy} from '../trading/adaptive-strategy.mjs';
const duration=60000,start=1700000040000,n=100,cutoff=start+n*duration;
const rows=(direction=1)=>Array.from({length:n},(_,i)=>{
  const close=300+direction*(2*i+Math.sin(i)*0.2);
  return [start+i*duration,close-0.2,close+0.3,close-0.4,close,10];
});
const evidence=(strategy='base')=>({mode:'independent-windows',windows:Array.from({length:3},(_,i)=>{
  const controlStart=start+(i*10)*duration,controlEnd=controlStart+10*duration;
  return {controlStart,controlEnd,winner:strategy,control:{strategy,startTime:controlStart,endTime:controlEnd,returnFraction:0.02,maxDrawdown:0.01,closedTrades:5}};
})});
const opts={duration,cutoff,evidence:evidence()};
test('stable trend strategy with sufficient score is a research candidate only',()=>{
  const result=adaptiveStrategy(rows(),opts);
  assert.equal(result.mode,'research-only');
  assert.equal(result.decision,'PAPER_CANDIDATE');
  assert.equal(result.strategy,'base');
  assert.ok(result.score>=70);
  assert.ok(result.signal.risk>0);
  assert.equal(result.regime.asOf,cutoff);
});
test('downtrend and transition block purchases regardless of evidence',()=>{
  for(const result of [adaptiveStrategy(rows(-1),opts),adaptiveStrategy(rows(),{...opts,regimeOptions:{minSeparation:0.9}})]){
    assert.equal(result.decision,'NO_TRADE');
    assert.deepEqual(result.reasons,['REGIME_NOT_SUPPORTED']);
    assert.equal(result.signal,null);
  }
});
test('high volatility blocks entries before selection',()=>{
  const volatile=rows().map((r,i)=>i<86?r:[r[0],r[1],r[4]+20,r[4]-20,r[4],r[5]]);
  const result=adaptiveStrategy(volatile,opts);
  assert.equal(result.decision,'NO_TRADE');
  assert.deepEqual(result.reasons,['HIGH_VOLATILITY']);
});
test('missing, future, inconsistent or insufficient evidence blocks selection',()=>{
  const future=evidence();future.windows[2].controlEnd=cutoff+duration;
  const invalid=evidence();invalid.windows[0].control.strategy='adx';
  const offGrid=evidence();offGrid.windows[0].controlStart++;
  const cases=[[undefined,'STABILITY_UNAVAILABLE'],[future,'FUTURE_OR_INVALID_EVIDENCE'],[offGrid,'FUTURE_OR_INVALID_EVIDENCE'],[invalid,'STABILITY_UNAVAILABLE'],[evidence('meanReversion'),'NO_STABLE_STRATEGY']];
  for(const [e,reason] of cases){
    const result=adaptiveStrategy(rows(),{...opts,evidence:e});
    assert.equal(result.decision,'NO_TRADE');
    assert.deepEqual(result.reasons,[reason]);
  }
  assert.deepEqual(adaptiveStrategy(rows(),{...opts,stabilityOptions:{minWindows:4}}).reasons,['NO_STABLE_STRATEGY']);
});
test('score threshold rejects otherwise stable candidates',()=>{
  const result=adaptiveStrategy(rows(),{...opts,minimumScore:100});
  assert.equal(result.decision,'NO_TRADE');
  assert.deepEqual(result.reasons,['NO_QUALIFIED_SIGNAL']);
  assert.equal(result.candidates.length,1);
});
test('unclosed candles cannot affect decision and stale data block it',()=>{
  const baseline=adaptiveStrategy(rows(),opts);
  const extended=[...rows(),[cutoff,10,10000,1,9000,10000]];
  assert.deepEqual(adaptiveStrategy(extended,{...opts,cutoff:cutoff+duration/2}),baseline);
  assert.deepEqual(adaptiveStrategy(rows().slice(0,-1),opts).reasons,['REGIME_UNAVAILABLE']);
});
