import test from 'node:test';
import assert from 'node:assert/strict';
import {compareLinear} from '../trading/linear-backtest.mjs';
const rows=Array.from({length:160},(_,i)=>[i*300000,100,101,99,100,10]);
test('linear matrix covers all 24 combinations without phantom trades',()=>{
 const results=compareLinear(rows,[]);
 assert.equal(results.length,24);
 assert.equal(new Set(results.map(r=>r.strategy+':'+r.side)).size,24);
 for(const r of results){
  assert.equal(r.equity,50);
  assert.equal(r.trades,0);
  assert.equal(r.funding,0);
  assert.ok(r.limitations.length);
 }
});
test('linear rejects duplicate, unaligned and invalid funding',()=>{
 const e={time:rows[80][0],rate:.001,markPrice:100};
 for(const events of [[e,e],[{...e,time:e.time+1}],[{...e,rate:NaN}],[{...e,markPrice:0}]])
  assert.throws(()=>compareLinear(rows,events),RangeError);
});
