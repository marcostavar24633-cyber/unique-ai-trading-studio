import test from 'node:test';
import assert from 'node:assert/strict';
import {stressPortfolio} from '../trading/portfolio-stress.mjs';
import {comparePortfolioAlgorithms} from '../trading/portfolio-comparison.mjs';
const duration=60000,start=1700000040000,n=240,calibrationBars=210;
const make=()=>Object.fromEntries(['BTCUSDT','ETHUSDT'].map((symbol,j)=>[symbol,{category:'spot',symbol,rows:Array.from({length:n},(_,i)=>{
  const close=300+2*i+Math.sin(i*(j+1))*0.2;
  return [start+i*duration,close-0.2,close+0.3,close-0.4,close,10];
})}]));
const options={duration,cutoff:start+n*duration,calibrationBars,config:{balance:10000,fee:0.001,slippage:0.0005},
  walkForward:{minTrades:1},adaptive:{stabilityOptions:{minWindows:1,minTrades:1}}};
test('default scenarios preserve input and report deltas for all algorithms',()=>{
  const input=make(),copy=structuredClone(input);
  const result=stressPortfolio(input,options);
  assert.deepEqual(input,copy);
  assert.equal(result.mode,'hypothetical-stress');
  assert.equal(result.costPolicy,'recalibrate-per-scenario');
  assert.equal(result.scenarios.length,3);
  assert.equal(result.summary.length,9);
  assert.equal(result.scenarios[1].shockTime,start+(calibrationBars+5)*duration);
  assert.equal(result.scenarios[1].recoveryTime,null);
  assert.deepEqual(result.scenarios[1].evidenceSummary,result.baseline.evidenceSummary);
  const [effects]=result.combinedEffects;
  assert.equal(result.combinedEffects.length,1);
  assert.deepEqual([effects.costsId,effects.gapId,effects.combinedId],['higher-costs','market-gap','combined']);
  for(const row of effects.results){
    const [cost,gap,combined]=result.scenarios.map(s=>s.results.find(r=>r.strategy===row.strategy));
    assert.equal(row.costReturnDelta,cost.returnDelta);
    assert.equal(row.gapReturnDelta,gap.returnDelta);
    assert.equal(row.returnInteraction,combined.returnDelta-cost.returnDelta-gap.returnDelta);
    assert.equal(row.drawdownInteraction,combined.drawdownDelta-cost.drawdownDelta-gap.drawdownDelta);
  }
  for(const scenario of result.scenarios){
    assert.equal(scenario.results.length,9);
    for(const row of scenario.results){
      const base=result.baseline.results.find(r=>r.strategy===row.strategy);
      assert.equal(row.returnDelta,row.returnFraction-base.returnFraction);
      assert.equal(row.drawdownDelta,row.maxDrawdown-base.maxDrawdown);
    }
  }
  for(const row of result.summary){
    const variants=result.scenarios.map(s=>s.results.find(r=>r.strategy===row.strategy));
    assert.equal(row.worstScenarioReturn,Math.min(...variants.map(r=>r.returnFraction)));
    assert.equal(row.worstScenarioDrawdown,Math.max(...variants.map(r=>r.maxDrawdown)));
    assert.equal(row.profitableScenarios,variants.filter(r=>r.returnFraction>0).length);
  }
});
test('neutral scenario exactly reproduces baseline metrics',()=>{
  const result=stressPortfolio(make(),options,{scenarios:[{id:'neutral'}]});
  assert.ok(result.scenarios[0].results.every(r=>r.returnDelta===0&&r.drawdownDelta===0));
  assert.deepEqual(result.combinedEffects,[]);
});
test('cost scenario matches independent recalibration with higher execution costs',()=>{
  const result=stressPortfolio(make(),options,{scenarios:[{id:'cost',feeMultiplier:2,slippageMultiplier:3}]});
  const expected=comparePortfolioAlgorithms(make(),{...options,config:{...options.config,fee:0.002,slippage:0.0015}});
  assert.deepEqual(result.scenarios[0].evidenceSummary,expected.evidenceSummary);
  for(const row of result.scenarios[0].results){
    assert.equal(row.equity,expected.results.find(r=>r.strategy===row.strategy).equity);
  }
});
test('fixed calibration keeps baseline evidence while applying higher costs in the holdout',()=>{
  const result=stressPortfolio(make(),options,{costPolicy:'fixed-calibration',scenarios:[{id:'cost',feeMultiplier:2,slippageMultiplier:3}]});
  assert.equal(result.costPolicy,'fixed-calibration');
  const [scenario]=result.scenarios;
  assert.deepEqual(scenario.evidenceSummary,result.baseline.evidenceSummary);
  const baseline=scenario.results.find(row=>row.strategy==='base');
  assert.notEqual(baseline.returnDelta,0);
  assert.throws(()=>stressPortfolio(make(),options,{costPolicy:'unknown'}),/cost policy/);
});
test('a temporary targeted gap matches only the same markets and recovery duration',()=>{
  const input=make(),expectedInput=structuredClone(input);
  const shock={shockFraction:0.1,shockOffset:5,shockBars:3};
  const first=calibrationBars+shock.shockOffset;
  for(const row of expectedInput.ETHUSDT.rows.slice(first,first+shock.shockBars)){
    for(let i=1;i<=4;i++)row[i]*=0.9;
  }
  const expected=comparePortfolioAlgorithms(expectedInput,options);
  const result=stressPortfolio(input,options,{scenarios:[
    {id:'eth-gap',...shock,shockSymbols:['ETHUSDT']},
    {id:'costs',feeMultiplier:2},
    {id:'btc-combined',...shock,shockSymbols:['BTCUSDT'],feeMultiplier:2},
    {id:'longer-combined',...shock,shockBars:4,shockSymbols:['ETHUSDT'],feeMultiplier:2},
    {id:'eth-combined',...shock,shockSymbols:['ETHUSDT'],feeMultiplier:2},
  ]});
  assert.deepEqual(input,make());
  assert.deepEqual(result.scenarios[0].scenario.shockSymbols,['ETHUSDT']);
  assert.equal(result.scenarios[0].recoveryTime,start+(first+shock.shockBars)*duration);
  assert.deepEqual(result.scenarios[0].results.map(row=>[row.strategy,row.equity]),
    expected.results.map(row=>[row.strategy,row.equity]));
  assert.deepEqual(result.combinedEffects.map(row=>[row.gapId,row.combinedId]),[['eth-gap','eth-combined']]);
  for(const shockSymbols of [[],['UNKNOWNUSDT'],['ETHUSDT','ETHUSDT']]){
    assert.throws(()=>stressPortfolio(input,options,{scenarios:[{id:'bad-market',...shock,shockSymbols}]}),/shock markets/);
  }
});
test('invalid scenarios fail before simulation',()=>{
  for(const scenarios of [[],[{id:'baseline'}],[{id:'x'},{id:'x'}],[{id:'x',feeMultiplier:100}],[{id:'x',slippageMultiplier:0.5}],[{id:'x',shockFraction:0.9}],[{id:'x',shockFraction:0.1,shockOffset:30}],[{id:'x',shockOffset:-1}]]){
    assert.throws(()=>stressPortfolio(make(),options,{scenarios}),RangeError);
  }
  for(const scenario of [{shockBars:1},{shockFraction:0.1,shockBars:0},{shockFraction:0.1,shockOffset:29,shockBars:1}]){
    assert.throws(()=>stressPortfolio(make(),options,{scenarios:[{id:'bad-duration',...scenario}]}),/shock duration/);
  }
});

test('liquidity stress changes holdout fills while preserving calibration',()=>{
  const result=stressPortfolio(make(),options,{scenarios:[{id:'dry-market',volumeParticipation:0}]});
  const [scenario]=result.scenarios;
  assert.deepEqual(scenario.evidenceSummary,result.baseline.evidenceSummary);
  for(const row of scenario.results){
    assert.equal(row.equity,options.config.balance);
    assert.equal(row.execution.fullFills+row.execution.partialFills,0);
  }
  assert.ok(scenario.results.find(row=>row.strategy==='base').execution.noLiquidity>0);
  assert.throws(()=>stressPortfolio(make(),{...options,volumeParticipation:0.1},{scenarios:[{id:'increase',volumeParticipation:0.2}]}),/volume participation/);
});
