import test from 'node:test';
import assert from 'node:assert/strict';
import {assessPortfolio} from '../trading/portfolio-risk.mjs';

const now=1700000000000;
const position=(symbol,qty=5)=>({category:'spot',symbol,price:100,stop:90,qty});
const matrix=(value=0.8,asOf=now)=>({category:'spot',asOf,symbols:['BTCUSDT','ETHUSDT'],matrix:[[1,value],[value,1]]});
const assess=(change={})=>assessPortfolio({equity:10000,positions:[position('ETHUSDT')],candidate:position('BTCUSDT'),correlations:matrix(),now,...change});

test('correlated stop risk at configured limit is permitted',()=>{
  const result=assess();
  assert.equal(result.allowed,true);
  assert.equal(result.totalRisk,100);
  assert.equal(result.correlatedRisk,100);
  assert.equal(result.correlatedRiskFraction,0.01);
  assert.deepEqual(result.related,['ETHUSDT']);
});

test('concentrated positions exceed correlated limit independently of total limit',()=>{
  const result=assess({candidate:position('BTCUSDT',6)});
  assert.equal(result.allowed,false);
  assert.deepEqual(result.reasons,['CORRELATED_STOP_RISK']);
});

test('negative correlation never offsets gross stop risk',()=>{
  const result=assess({positions:[position('ETHUSDT',20)],correlations:matrix(-0.9)});
  assert.equal(result.totalRisk,250);
  assert.equal(result.correlatedRisk,50);
  assert.deepEqual(result.reasons,['TOTAL_STOP_RISK']);
});

test('unavailable stale future or asymmetric correlations fail closed',()=>{
  const asymmetric=matrix();asymmetric.matrix[1][0]=0.2;
  for(const correlations of [null,matrix(null),matrix(0.5,now-900001),matrix(0.5,now+1),asymmetric,{...matrix(),category:'linear'},matrix(1.1)]){
    const result=assess({correlations});
    assert.equal(result.allowed,false);
    assert.ok(result.reasons.includes('CORRELATION_UNAVAILABLE'));
    assert.equal(result.correlatedRisk,100);
    assert.deepEqual(result.unknown,['ETHUSDT']);
  }
});

test('same-symbol exposures are concentrated even without a matrix',()=>{
  const result=assess({positions:[position('BTCUSDT',6)],correlations:null});
  assert.deepEqual(result.reasons,['CORRELATED_STOP_RISK']);
  assert.deepEqual(result.related,['BTCUSDT']);
  assert.deepEqual(result.unknown,[]);
});

test('first position does not require correlations but still obeys risk limits',()=>{
  assert.equal(assess({positions:[],correlations:null}).allowed,true);
  assert.equal(assess({positions:[],candidate:position('BTCUSDT',11),correlations:null}).allowed,false);
});

test('invalid equity, limits and exposures are rejected',()=>{
  for(const change of [{equity:0},{equity:NaN},{threshold:1.1},{maxRisk:0},{now:NaN},{candidate:{...position('BTCUSDT'),category:'linear'}},{candidate:{...position('BTCUSDT'),stop:100}},{positions:[{...position('ETHUSDT'),qty:-1}]}])
    assert.throws(()=>assess(change),RangeError);
});
