import test from 'node:test';
import assert from 'node:assert/strict';
import {portfolioMonteCarlo,monteCarloComparison} from '../trading/portfolio-monte-carlo.mjs';
const duration=60000,start=1700000040000;
const equity=Array.from({length:60},(_,i)=>({time:start+i*duration,equity:10000*(1+(i%7===0?-0.01:0.002))}));
const report={mode:'research-comparison',duration,results:[{strategy:'base',startTime:equity[0].time,endTime:equity.at(-1).time+duration,barsProcessed:equity.length,series:equity}]};
test('block bootstrap is deterministic and returns ordered quantiles',()=>{
  const a=portfolioMonteCarlo(equity,{duration,paths:500,seed:123,blockSize:4});
  const b=portfolioMonteCarlo(equity,{duration,paths:500,seed:123,blockSize:4});
  assert.deepEqual(a,b);
  assert.equal(a.mode,'conditional-block-bootstrap');
  assert.ok(a.returnQuantiles.p05<=a.returnQuantiles.p50);
  assert.ok(a.returnQuantiles.p50<=a.returnQuantiles.p95);
  assert.ok(a.drawdownQuantiles.p05<=a.drawdownQuantiles.p50);
  assert.ok(a.drawdownQuantiles.p50<=a.drawdownQuantiles.p95);
  assert.ok(a.lossFrequency>=0&&a.lossFrequency<=1);
  assert.ok(a.drawdownBreachFrequency>=0&&a.drawdownBreachFrequency<=1);
});
test('block size one resamples single observations and custom horizon is honored',()=>{
  const result=portfolioMonteCarlo(equity,{duration,paths:100,blockSize:1,horizon:25,seed:7});
  assert.equal(result.blockSize,1);
  assert.equal(result.horizon,25);
  assert.equal(result.paths,100);
});
test('longest loss streak spans adjacent sampled blocks and resets on flat equity',()=>{
  let value=10000;
  const series=Array.from({length:30},(_,index)=>{
    if(index<2||index>=27)value*=0.99;
    return {time:start+index*duration,equity:value};
  });
  const single=portfolioMonteCarlo(series,{duration,paths:3,blockSize:30,horizon:30});
  const repeated=portfolioMonteCarlo(series,{duration,paths:3,blockSize:30,horizon:60});
  assert.deepEqual(single.lossStreakQuantiles,{p05:3,p50:3,p95:3});
  assert.deepEqual(repeated.lossStreakQuantiles,{p05:5,p50:5,p95:5});
});
test('comparison applies identical simulation options to every algorithm',()=>{
  const result=monteCarloComparison(report,{duration,paths:100,seed:11,initialBalance:10000});
  assert.equal(result.mode,'research-monte-carlo');
  assert.equal(result.results.length,1);
  assert.equal(result.results[0].strategy,'base');
  assert.equal(result.results[0].seed,11);
  assert.equal(result.results[0].paths,100);
});
test('incomplete, irregular and invalid equity history is rejected',()=>{
  for(const series of [equity.slice(0,29),equity.map((p,i)=>i===20?{...p,equity:0}:p),
    equity.map((p,i)=>i===20?{...p,time:p.time+1}:p),equity.map((p,i)=>i===20?{...p,equity:NaN}:p)]){
    assert.throws(()=>portfolioMonteCarlo(series,{duration}),RangeError);
  }
});
test('invalid budgets, seeds and comparison truncation fail closed',()=>{
  for(const options of [{paths:0},{paths:10001},{blockSize:0},{seed:-1},{drawdownLimit:0},{horizon:0},{paths:10000,horizon:10000}]){
    assert.throws(()=>portfolioMonteCarlo(equity,{duration,...options}),RangeError);
  }
  assert.throws(()=>monteCarloComparison({...report,results:[{...report.results[0],barsProcessed:10}]}),RangeError);
});
