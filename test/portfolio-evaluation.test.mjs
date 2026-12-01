import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluatePortfolio} from '../trading/portfolio-evaluation.mjs';
import {strategies} from '../trading/strategies.mjs';
const duration=60000,start=1700000040000,n=150;
const make=()=>Object.fromEntries(['BTCUSDT','ETHUSDT'].map((symbol,j)=>[symbol,{category:'spot',symbol,rows:Array.from({length:n},(_,i)=>{
  const close=100+i*2+Math.sin(i*(j+1))*0.2;
  return [start+i*duration,close-0.2,close+0.3,close-0.4,close,10];
})}]));
const options={duration,cutoff:start+n*duration,minTrades:1,config:{fee:0,slippage:0}};
test('all strategies use identical training windows and winner is selected only from training',()=>{
  const result=evaluatePortfolio(make(),options);
  assert.equal(result.training.length,Object.keys(strategies).length);
  assert.equal(result.splitTime,start+120*duration);
  assert.ok(result.training.every(row=>row.endTime===result.splitTime));
  assert.equal(result.winner,result.training.find(row=>row.closedTrades>=1&&row.returnFraction>0)?.strategy??null);
  assert.ok(result.winner);
  assert.equal(result.control.strategy,result.winner);
  assert.equal(result.control.startTime,result.splitTime);
  assert.equal(result.control.endTime,options.cutoff);
  assert.equal(result.controlSeries.length,30);
});
test('changing holdout prices cannot alter training ranking or winner',()=>{
  const baseline=evaluatePortfolio(make(),options),series=make();
  for(const item of Object.values(series))for(let i=120;i<n;i++){
    const t=item.rows[i][0];item.rows[i]=[t,20,21,19,20,10];
  }
  const changed=evaluatePortfolio(series,options);
  assert.deepEqual(changed.training,baseline.training);
  assert.equal(changed.winner,baseline.winner);
});
test('insufficient trade evidence leaves strategy unselected',()=>{
  const result=evaluatePortfolio(make(),{...options,minTrades:10000});
  assert.equal(result.winner,null);
  assert.equal(result.control,null);
  assert.deepEqual(result.controlSeries,[]);
});
test('invalid evaluation settings and missing history fail closed',()=>{
  for(const change of [{trainFraction:0.99},{minTrades:0},{cutoff:options.cutoff-duration}]){
    assert.throws(()=>evaluatePortfolio(make(),{...options,...change}),RangeError);
  }
  const series=make();series.ETHUSDT.rows.pop();
  assert.throws(()=>evaluatePortfolio(series,options),RangeError);
});
