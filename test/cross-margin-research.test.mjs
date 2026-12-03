import test from 'node:test';
import assert from 'node:assert/strict';
import {crossMarginSnapshot} from '../trading/cross-margin-research.mjs';
const position=(symbol,side,mark=100)=>({symbol,side,entry:100,mark,qty:20});
test('shared collateral aggregates long and short exposure',()=>{
 const s=crossMarginSnapshot({wallet:1000,positions:[position('BTCUSDT','long',110),position('ETHUSDT','short',110)],fee:0});
 assert.equal(s.equity,1000);
 assert.equal(s.notional,4400);
 assert.equal(s.initialMargin,880);
 assert.equal(s.available,120);
 assert.equal(s.liquidatable,false);
});
test('correlated losses can exhaust shared collateral',()=>{
 const s=crossMarginSnapshot({wallet:1000,positions:[position('BTCUSDT','long',70),position('ETHUSDT','long',70)]});
 assert.equal(s.equity,-200);
 assert.equal(s.available,0);
 assert.equal(s.liquidatable,true);
 assert.equal(s.marginRatio,null);
});
test('duplicate symbols and unsupported leverage fail closed',()=>{
 assert.throws(()=>crossMarginSnapshot({wallet:1000,positions:[position('BTCUSDT','long'),position('BTCUSDT','short')]}),RangeError);
 assert.throws(()=>crossMarginSnapshot({wallet:1000,positions:[],leverage:10}),RangeError);
});
