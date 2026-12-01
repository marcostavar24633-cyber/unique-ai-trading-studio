import test from 'node:test';
import assert from 'node:assert/strict';
import {scoreSignal} from '../trading/signal-score.mjs';
import {strategies} from '../trading/strategies.mjs';
const duration=60000,start=1700000040000,n=100;
const options={duration,cutoff:start+n*duration};
const rows=()=>Array.from({length:n},(_,i)=>{
  const close=100+2*i+Math.sin(i)*0.2;
  return [start+i*duration,close-0.2,close+0.3,close-0.4,close,10];
});
test('score is the sum of bounded explainable components',()=>{
  const result=scoreSignal(rows(),options);
  assert.ok(Number.isFinite(result.score));
  assert.equal(result.score,result.components.reduce((s,c)=>s+c.points,0));
  assert.equal(result.components.reduce((s,c)=>s+c.max,0),100);
  assert.ok(result.components.every(c=>c.points>=0&&c.points<=c.max));
  assert.equal(result.qualified,result.score>=70);
  assert.equal(result.asOf,options.cutoff);
  assert.ok(result.signal.risk>0);
});
test('future or unfinished candle cannot change the closed snapshot score',()=>{
  const original=scoreSignal(rows(),options),extended=rows();
  extended.push([options.cutoff,10,10000,1,9000,1000000]);
  assert.deepEqual(scoreSignal(extended,{...options,cutoff:options.cutoff+duration/2}),original);
});
test('qualification follows configured score threshold without changing components',()=>{
  const low=scoreSignal(rows(),{...options,minimumScore:0});
  const high=scoreSignal(rows(),{...options,minimumScore:100});
  assert.equal(low.qualified,true);
  assert.equal(high.qualified,false);
  assert.deepEqual(high.reasons,['SCORE_BELOW_THRESHOLD']);
  assert.equal(low.score,high.score);
  assert.deepEqual(low.components,high.components);
});
test('stale, missing and invalid closed candle data block scoring',()=>{
  const gap=rows();gap.splice(80,1);
  const invalid=rows();invalid[80][3]=-1;
  for(const input of [rows().slice(0,99),rows().slice(-20),gap,invalid,null]){
    const result=scoreSignal(input,options);
    assert.equal(result.score,null);
    assert.equal(result.qualified,false);
    assert.deepEqual(result.reasons,['CANDLE_DATA_UNAVAILABLE']);
  }
});
test('no setup or unavailable volume cannot qualify even at zero threshold',()=>{
  const flat=rows().map(r=>[r[0],100,101,99,100,10]);
  const noSetup=scoreSignal(flat,{...options,minimumScore:0});
  assert.deepEqual(noSetup.reasons,['NO_STRATEGY_SETUP']);
  assert.equal(noSetup.qualified,false);
  const zeroVolume=rows().map(r=>[...r.slice(0,5),0]);
  const missing=scoreSignal(zeroVolume,{...options,minimumScore:0});
  assert.deepEqual(missing.reasons,['INDICATOR_DATA_UNAVAILABLE']);
  assert.equal(missing.qualified,false);
});
test('all supported strategies return bounded scores or explicit blocked results',()=>{
  for(const strategy of Object.keys(strategies)){
    const result=scoreSignal(rows(),{...options,strategy});
    assert.equal(result.strategy,strategy);
    if(result.score===null){assert.equal(result.qualified,false);assert.ok(result.reasons.length);}
    else assert.ok(result.score>=0&&result.score<=100);
  }
  for(const change of [{strategy:'unknown'},{minimumScore:-1},{minimumScore:101},{minimumScore:NaN}])
    assert.throws(()=>scoreSignal(rows(),{...options,...change}),RangeError);
});
