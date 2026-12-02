import test from 'node:test';
import assert from 'node:assert/strict';
import {optimizeWalkForward} from '../trading/walk-forward-optimizer.mjs';
const rows=Array.from({length:180},(_,i)=>({time:i,value:i}));
const candidates=[{period:5},{period:10},{period:20}];
test('optimizer evaluates candidates on chronological train and validation windows',()=>{
  const calls=[];
  const result=optimizeWalkForward(rows,{candidates,trainBars:60,validationBars:20,stepBars:20,minTrades:2,
    evaluate:(sample,p,{phase,window})=>{
      calls.push({phase,window,start:sample[0].time,end:sample.at(-1).time});
      return {returnFraction:p.period===10?0.03:0.01,maxDrawdown:0.01,closedTrades:5};
    }});
  assert.equal(result.mode,'walk-forward-parameter-research');
  assert.equal(result.results.length,3);
  assert.equal(result.winner.period,10);
  assert.equal(result.windows.length,6);
  for(let i=0;i<result.windows.length;i++){
    const w=result.windows[i];
    assert.equal(w.trainEnd,w.validationEnd-20);
    assert.equal(w.trainStart,w.trainEnd-60);
  }
  assert.ok(calls.every(c=>c.phase==='train'||c.phase==='validation'));
});
test('only the selected candidate sees the final holdout and its result cannot affect selection',()=>{
  const calls=[];
  const options={candidates,trainBars:60,validationBars:20,stepBars:20,holdoutBars:20};
  const evaluate=(sample,parameters,{phase})=>{
    calls.push({phase,period:parameters.period,first:sample[0].time,last:sample.at(-1).time});
    const returnFraction=phase==='holdout'?sample.at(-1).value/1000:parameters.period===10?0.03:0.01;
    return {returnFraction,maxDrawdown:0.01,closedTrades:5};
  };
  const baseline=optimizeWalkForward(rows,{...options,evaluate});
  assert.ok(calls.slice(0,-1).every(call=>call.phase!=='holdout'&&call.last<160));
  assert.deepEqual(calls.at(-1),{phase:'holdout',period:10,first:160,last:179});
  assert.deepEqual(baseline.holdout,{startIndex:160,endIndex:180,valid:true,returnFraction:0.179,maxDrawdown:0.01,closedTrades:5});
  const changed=rows.map(row=>row.time>=160?{...row,value:-200}:row);
  const other=optimizeWalkForward(changed,{...options,evaluate});
  assert.deepEqual(other.results,baseline.results);
  assert.deepEqual(other.winner,baseline.winner);
  assert.equal(other.holdout.returnFraction,-0.2);
});
test('unstable and insufficient candidates are not selected',()=>{
  const result=optimizeWalkForward(rows,{candidates,trainBars:60,validationBars:20,stepBars:40,minTrades:10,
    evaluate:(sample,p,{phase,window})=>({returnFraction:phase==='validation'&&window===0?0.2:-0.1,maxDrawdown:0.02,closedTrades:5})});
  assert.equal(result.winner,null);
  assert.ok(result.results.every(r=>!r.eligible));
});
test('evaluation exceptions and malformed metrics fail closed',()=>{
  const result=optimizeWalkForward(rows,{candidates:[{p:1}],trainBars:60,validationBars:20,
    evaluate:()=>{throw new Error('failed');}});
  assert.equal(result.winner,null);
  assert.equal(result.results[0].validWindows,0);
});
test('duplicate candidates, excessive work and invalid configuration are rejected',()=>{
  for(const opts of [
    {candidates:[{p:1},{p:1}]},
    {candidates:Array.from({length:101},(_,p)=>({p}))},
    {maxWindows:1,stepBars:1},
    {trainBars:10},
    {drawdownPenalty:11},
    {holdoutBars:9},
    {holdoutBars:100},
    {evaluate:null}
  ])assert.throws(()=>optimizeWalkForward(rows,{candidates,evaluate:()=>({returnFraction:0.1,maxDrawdown:0.01,closedTrades:10}),...opts}),RangeError);
});

test('mutating evaluator inputs cannot contaminate later candidates or source history',()=>{
  const original=structuredClone(rows),seen=[];
  optimizeWalkForward(rows,{candidates:[{period:5},{period:10}],trainBars:60,validationBars:20,stepBars:60,
    evaluate:(sample,p,{phase,window})=>{
      seen.push({period:p.period,phase,window,first:sample[0].value});
      sample[0].value=-999;
      p.period=-1;
      return {returnFraction:0.02,maxDrawdown:0.01,closedTrades:10};
    }});
  assert.deepEqual(rows,original);
  assert.ok(seen.every(x=>x.first>=0));
  assert.equal(seen.length,8);
});
