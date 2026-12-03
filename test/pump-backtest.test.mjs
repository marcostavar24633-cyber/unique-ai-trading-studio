import test from 'node:test';
import assert from 'node:assert/strict';
import {backtestPump} from '../trading/pump-backtest.mjs';
const duration=300000;
const rows=[99,99,100,101,102,110,106,108,109,115].map((p,i)=>[i*duration,p-.5,p+.5,p-1,p,10]);
const opts={duration,pumpBars:3,correctionBars:2,fee:0,slippage:0};
test('enters at next open and accounts for target',()=>{
 const result=backtestPump(rows,opts);
 assert.equal(result.trades.length,1);
 const trade=result.trades[0];
 assert.equal(trade.entryTime,8*duration);
 assert.equal(trade.entry,108.5);
 assert.equal(trade.reason,'target');
 assert.ok(Math.abs(result.net-20)<1e-8);
});
test('no future fill at end of history',()=>{
 assert.equal(backtestPump(rows.slice(0,8),opts).trades.length,0);
});
test('rejects gaps and excessive leverage',()=>{
 assert.throws(()=>backtestPump(rows.filter((_,i)=>i!==3),opts),RangeError);
 assert.throws(()=>backtestPump(rows,{...opts,leverage:10}),RangeError);
});
