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

test('control window requires enough candles before and after its first execution',()=>{
 for(const startIndex of [49,141,100.5]){
  assert.throws(()=>compareLinear(rows,[],undefined,{startIndex}),/Incomplete linear inputs/);
 }
 assert.equal(compareLinear(rows,[],undefined,{startIndex:140}).length,24);
});

test('control window reads earlier candles without executing their trades',()=>{
 const withBreakout=index=>rows.map((row,i)=>i===index?[row[0],100,111,99,110,10]:row);
 const longBreakout=results=>results.find(result=>result.strategy==='base'&&result.side==='long');
 assert.equal(longBreakout(compareLinear(withBreakout(60),[])).trades,1);
 assert.equal(longBreakout(compareLinear(withBreakout(60),[],undefined,{startIndex:140})).trades,0);
 assert.equal(longBreakout(compareLinear(withBreakout(139),[],undefined,{startIndex:140})).trades,1);
});
