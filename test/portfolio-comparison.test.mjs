import test from 'node:test';
import assert from 'node:assert/strict';
import {comparePortfolioAlgorithms} from '../trading/portfolio-comparison.mjs';
import {strategies} from '../trading/strategies.mjs';
const duration=60000,start=1700000040000,n=240,calibrationBars=210;
const make=()=>Object.fromEntries(['BTCUSDT','ETHUSDT'].map((symbol,j)=>[symbol,{category:'spot',symbol,rows:Array.from({length:n},(_,i)=>{
  const close=300+2*i+Math.sin(i*(j+1))*0.2;
  return [start+i*duration,close-0.2,close+0.3,close-0.4,close,10];
})}]));
const options={duration,cutoff:start+n*duration,calibrationBars,config:{balance:10000,fee:0,slippage:0},
  walkForward:{minTrades:1},adaptive:{stabilityOptions:{minWindows:1,minTrades:1}}};
test('all nine algorithms share identical execution windows and initial capital',()=>{
  const result=comparePortfolioAlgorithms(make(),options);
  assert.equal(result.mode,'research-comparison');
  assert.deepEqual(result.results.map(r=>r.strategy).sort(),[...Object.keys(strategies),'adaptive'].sort());
  assert.equal(result.splitTime,start+calibrationBars*duration);
  for(const row of result.results){
    assert.equal(row.startTime,result.splitTime);
    assert.equal(row.endTime,options.cutoff);
    assert.equal(row.barsProcessed,n-calibrationBars);
    assert.equal(row.series.length,n-calibrationBars);
    assert.equal(row.series[0].time,result.splitTime);
    assert.equal(row.series.at(-1).equity,row.equity);
    assert.ok(Math.abs(row.returnFraction-(row.equity/10000-1))<1e-10);
  }
  assert.ok(result.results.every((r,i,a)=>i===0||a[i-1].returnFraction>=r.returnFraction));
});
test('holdout price shocks cannot change calibration evidence',()=>{
  const baseline=comparePortfolioAlgorithms(make(),options),series=make();
  for(const item of Object.values(series))for(let i=calibrationBars;i<n;i++)
    item.rows[i]=[item.rows[i][0],20,21,19,20,10];
  const changed=comparePortfolioAlgorithms(series,options);
  assert.deepEqual(changed.evidenceSummary,baseline.evidenceSummary);
  assert.equal(changed.evidenceEnd,baseline.evidenceEnd);
});
test('insufficient evidence keeps adaptive algorithm flat without excluding fixed baselines',()=>{
  const result=comparePortfolioAlgorithms(make(),{...options,walkForward:{minTrades:10000}});
  const row=result.results.find(r=>r.strategy==='adaptive');
  assert.equal(result.results.length,9);
  assert.equal(row.audit.accepted,0);
  assert.equal(row.routing.candidates,0);
  assert.equal(row.returnFraction,0);
  assert.equal(row.equity,10000);
});
test('invalid split and mismatched histories reject the comparison',()=>{
  for(const changes of [{calibrationBars:50},{calibrationBars:230},{periods:0},{cutoff:options.cutoff-duration}]){
    assert.throws(()=>comparePortfolioAlgorithms(make(),{...options,...changes}),RangeError);
  }
  const series=make();series.ETHUSDT.rows.splice(225,1);
  assert.throws(()=>comparePortfolioAlgorithms(series,options),RangeError);
});
