import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBybit as normalize } from '../trading/bybit-normalize.mjs';
const symbol='BTCUSDT', ts=1700000000000;
const book={s:symbol,ts,b:[['100','2'],['99','1']],a:[['101','3'],['102','1']]};
const trade={symbol,execId:'a',time:String(ts),side:'Buy',price:'100',size:'2'};
test('normalizes orderbook levels',()=>assert.deepEqual(normalize('orderbook',book,'spot',symbol).bids,[{price:100,size:2},{price:99,size:1}]));
test('rejects crossed and unsorted books',()=>{
 assert.throws(()=>normalize('orderbook',{...book,a:[['99','1']]},'spot',symbol));
 assert.throws(()=>normalize('orderbook',{...book,b:[...book.b].reverse()},'spot',symbol));
});
test('rejects invalid price and timestamp',()=>{
 for(const price of ['','NaN','0','-1']) assert.throws(()=>normalize('trades',{list:[{...trade,price}]},'spot',symbol));
 assert.throws(()=>normalize('trades',{list:[{...trade,time:'1.5'}]},'spot',symbol));
});
test('sorts trades and rejects duplicate IDs',()=>{
 const older={...trade,execId:'b',time:String(ts-1)};
 assert.deepEqual(normalize('trades',{list:[trade,older]},'linear',symbol).rows.map(r=>r.id),['b','a']);
 assert.throws(()=>normalize('trades',{list:[trade,trade]},'linear',symbol));
});
test('normalizes derivatives and preserves pagination',()=>{
 const oi=normalize('openInterest',{symbol,list:[{timestamp:String(ts),openInterest:'12.5'}],nextPageCursor:'next'},'linear',symbol);
 assert.equal(oi.rows[0].openInterest,12.5); assert.equal(oi.nextPageCursor,'next');
 const funding=normalize('funding',{symbol,list:[{fundingRateTimestamp:String(ts),fundingRate:'-0.0001'}]},'linear',symbol);
 assert.equal(funding.rows[0].fundingRate,-0.0001);
});
test('rejects mismatched symbols and spot derivatives',()=>{
 assert.throws(()=>normalize('orderbook',{...book,s:'ETHUSDT'},'spot',symbol));
 assert.throws(()=>normalize('funding',{symbol,list:[]},'spot',symbol));
});

test('funding rows must identify the requested symbol when the envelope omits it',()=>{
 const row={fundingRateTimestamp:String(ts),fundingRate:'0.00001'};
 for(const identity of [{},{symbol:'ETHUSDT'}]){
   assert.throws(()=>normalize('funding',{category:'linear',list:[{...row,...identity}]},'linear',symbol));
 }
});

test('rejects non-decimal strings, malformed timestamps and pagination cursors',()=>{
 for(const price of ['0x10','1e2',' 100','100 ']) assert.throws(()=>normalize('trades',{list:[{...trade,price}]},'spot',symbol),/Invalid Bybit/);
 for(const time of ['1e12','100.0','0x10']) assert.throws(()=>normalize('trades',{list:[{...trade,time}]},'spot',symbol),/Invalid Bybit/);
 assert.throws(()=>normalize('trades',{list:[trade],nextPageCursor:42},'spot',symbol),/Invalid Bybit/);
});
