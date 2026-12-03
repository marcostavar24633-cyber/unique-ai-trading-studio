import test from 'node:test';
import assert from 'node:assert/strict';
import {executePumpPaper} from '../trading/pump-paper-execution.mjs';
const state={wallet:1000,positions:[],journal:[]};
const plan={accepted:[{symbol:'BTCUSDT',qty:5,signalTime:1000}]};
const quotes=(price,time)=>({BTCUSDT:{price,time}});
const opts=now=>({now,fee:0,slippage:0});
test('entry then target exit accounts for realized profit',()=>{
 const a=executePumpPaper(state,plan,quotes(100,1000),opts(1000));
 assert.equal(a.positions.length,1);
 const b=executePumpPaper(a,plan,quotes(105,2000),opts(2000));
 assert.equal(b.wallet,1025);
 assert.equal(b.positions.length,0);
 assert.equal(b.journal.at(-1).reason,'target');
});
test('trailing exit after activation',()=>{
 const a=executePumpPaper(state,plan,quotes(100,1000),opts(1000));
 const b=executePumpPaper(a,{accepted:[]},quotes(103,2000),opts(2000));
 const c=executePumpPaper(b,{accepted:[]},quotes(100,3000),opts(3000));
 assert.equal(c.journal.at(-1).reason,'trailing');
});
test('halt persists and blocks new entry',()=>{
 const a=executePumpPaper({...state,halted:true},plan,quotes(100,1000),opts(1000));
 assert.equal(a.positions.length,0);
 assert.equal(a.halted,true);
});
test('stale quotes fail without mutation',()=>{
 assert.throws(()=>executePumpPaper(state,{accepted:[{...plan.accepted[0],signalTime:40000}]},quotes(100,1000),opts(40000)),/stale quote/);
 assert.equal(state.positions.length,0);
});
