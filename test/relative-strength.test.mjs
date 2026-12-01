import test from 'node:test';
import assert from 'node:assert/strict';
import {compareMarkets} from '../trading/relative-strength.mjs';

const duration=60000,cutoff=5*duration;
const options={duration,cutoff,periods:4};
const candles=prices=>prices.map((p,i)=>[i*duration,p,p,p,p,10]);
const benchmark=candles([100,110,100,120,125]);
const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-10);

test('relative strength measures price ratio change and proportional returns correlate positively',()=>{
  const asset=candles([200,220,200,240,250]);
  const result=compareMarkets(asset,benchmark,options);
  near(result.relativeStrength,0);
  near(result.assetReturn,0.25);
  near(result.benchmarkReturn,0.25);
  near(result.correlation,1);
  assert.equal(result.asOf,cutoff);
});

test('inverse prices have negative log-return correlation and correct relative strength',()=>{
  const asset=candles(benchmark.map(row=>10000/row[4]));
  const result=compareMarkets(asset,benchmark,options);
  near(result.correlation,-1);
  near(result.assetReturn,-0.2);
  near(result.relativeStrength,-0.36);
});

test('constant series has undefined correlation rather than a fabricated zero',()=>{
  const result=compareMarkets(candles([100,100,100,100,100]),benchmark,options);
  assert.equal(result.correlation,null);
  near(result.relativeStrength,-0.2);
});

test('unclosed and future candles cannot affect historical calculations',()=>{
  const asset=candles([100,105,110,115,150]);
  const expected=compareMarkets(asset,benchmark,options);
  const future=(rows,p)=>[...rows,[cutoff,p,p,p,p,10],[cutoff+duration,p,p,p,p,10]];
  assert.deepEqual(compareMarkets(future(asset,9999),future(benchmark,1),{...options,cutoff:cutoff+1}),expected);
});

test('missing, stale, duplicate and misaligned candles reject comparison',()=>{
  for(const invalid of [
    benchmark.slice(1),
    benchmark.slice(0,-1),
    benchmark.filter((_,i)=>i!==2),
    [...benchmark.slice(0,2),benchmark[1],...benchmark.slice(2)],
    benchmark.map(row=>[row[0]+1,...row.slice(1)])
  ])assert.throws(()=>compareMarkets(invalid,benchmark,options),RangeError);
  for(const periods of [0,1,1001,2.5])assert.throws(()=>compareMarkets(benchmark,benchmark,{...options,periods}),RangeError);
});
