import test from 'node:test';
import assert from 'node:assert/strict';
import {settlePumpFunding} from '../trading/pump-funding.mjs';
const state=side=>({wallet:1000,positions:[{symbol:'BTCUSDT',side,qty:2}],journal:[{type:'entry',symbol:'BTCUSDT',time:100}]});
const event={symbol:'BTCUSDT',time:200,rate:.001,mark:100};
test('positive funding debits longs and credits shorts',()=>{
 assert.equal(settlePumpFunding(state('long'),[event],{now:300}).wallet,999.8);
 assert.equal(settlePumpFunding(state('short'),[event],{now:300}).wallet,1000.2);
});
test('replay is idempotent and conflicting settlement fails',()=>{
 const s=settlePumpFunding(state('long'),[event],{now:300});
 assert.deepEqual(settlePumpFunding(s,[event],{now:300}),s);
 assert.throws(()=>settlePumpFunding(s,[{...event,rate:.002}],{now:300}),/Conflicting/);
});
test('events before entry ignored and future events rejected',()=>{
 assert.equal(settlePumpFunding(state('long'),[{...event,time:99}],{now:300}).wallet,1000);
 assert.throws(()=>settlePumpFunding(state('long'),[event],{now:199}),/Invalid funding event/);
});
