import test from 'node:test';
import assert from 'node:assert/strict';
import {marketMatrix} from '../trading/market-matrix.mjs';

const duration=60000,cutoff=5*duration;
const options={duration,cutoff,periods:4};
const prices=[100,110,100,120,125];
const item=(symbol,values,category='spot')=>({symbol,category,rows:values.map((p,i)=>[i*duration,p,p,p,p,10])});
const fixture=()=>({
  BTCUSDT:item('BTCUSDT',prices),
  ETHUSDT:item('ETHUSDT',prices.map(p=>p*p/100)),
  SOLUSDT:item('SOLUSDT',prices.map(p=>10000/p)),
  XRPUSDT:item('XRPUSDT',[100,100,100,100,100])
});
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-10);

test('matrix is symmetric and ranking uses benchmark-relative price change',()=>{
  const result=marketMatrix(fixture(),options);
  assert.deepEqual(result.symbols,['BTCUSDT','ETHUSDT','SOLUSDT','XRPUSDT']);
  for(let i=0;i<4;i++)for(let j=0;j<4;j++)assert.equal(result.matrix[i][j],result.matrix[j][i]);
  near(result.matrix[0][0],1);
  near(result.matrix[0][1],1);
  near(result.matrix[0][2],-1);
  assert.equal(result.matrix[3][3],null);
  assert.deepEqual(result.ranking.map(x=>x.symbol),['ETHUSDT','XRPUSDT','SOLUSDT']);
  near(result.ranking[0].relativeStrength,0.25);
  assert.deepEqual(result.unavailable,[]);
  assert.equal(result.asOf,cutoff);
});

test('invalid or mixed-category markets cannot produce correlations or ranks',()=>{
  const series=fixture();
  series.ETHUSDT.category='linear';
  series.SOLUSDT.rows.pop();
  series.XRPUSDT.symbol='OTHERUSDT';
  const result=marketMatrix(series,options);
  assert.deepEqual(result.unavailable,['ETHUSDT','SOLUSDT','XRPUSDT']);
  assert.deepEqual(result.ranking,[]);
  for(let i=1;i<4;i++)assert.deepEqual(result.matrix[i],[null,null,null,null]);
});

test('missing benchmark blocks ranking but preserves valid pairwise comparisons',()=>{
  const series=fixture();
  series.BTCUSDT=null;
  const result=marketMatrix(series,options);
  assert.equal(result.benchmarkAvailable,false);
  assert.deepEqual(result.ranking,[]);
  assert.deepEqual(result.matrix[0],[null,null,null,null]);
  near(result.matrix[1][2],-1);
});

test('future closed or open prices cannot change an earlier matrix',()=>{
  const series=fixture(),expected=marketMatrix(series,options);
  for(const entry of Object.values(series))entry.rows.push([cutoff,999,999,999,999,1]);
  assert.deepEqual(marketMatrix(series,{...options,cutoff:cutoff+1}),expected);
});

test('invalid options and oversized universe fail explicitly',()=>{
  for(const change of [{category:'inverse'},{periods:1},{duration:0},{cutoff:0},{benchmark:'UNKNOWN'}])
    assert.throws(()=>marketMatrix(fixture(),{...options,...change}),RangeError);
  const series=fixture();
  for(let i=0;i<30;i++)series['ASSET'+i+'USDT']=null;
  assert.throws(()=>marketMatrix(series,options),RangeError);
});
