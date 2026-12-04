import test from 'node:test';
import assert from 'node:assert/strict';
import {createPumpQuoteProvider} from '../trading/pump-quotes.mjs';
const provider=(list,time=100000)=>createPumpQuoteProvider(async()=>({ok:true,json:async()=>({retCode:0,time,result:{category:'linear',list}})}),{clock:()=>100000});
test('valid mark quote',async()=>{
 const q=await provider([{symbol:'BTCUSDT',markPrice:'100'}])(['BTCUSDT']);
 assert.equal(q.BTCUSDT.price,100);
});
test('missing and stale quotes rejected',async()=>{
 await assert.rejects(provider([])(['BTCUSDT']),/Incomplete/);
 await assert.rejects(provider([{symbol:'BTCUSDT',markPrice:'100'}],60000)(['BTCUSDT']),/stale/);
});
test('duplicate quote rejected',async()=>{
 const row={symbol:'BTCUSDT',markPrice:'100'};
 await assert.rejects(provider([row,row])(['BTCUSDT']),/Invalid mark/);
});
