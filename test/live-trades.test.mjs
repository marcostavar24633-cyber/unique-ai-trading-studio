import test from 'node:test';
import assert from 'node:assert/strict';
import {createLiveTrades} from '../trading/live-trades.mjs';
const trade=(i,T,S='Buy',v='2')=>({s:'BTCUSDT',i,T,S,v,p:'100'});
test('rolling delta deduplicates trades and expires old records',()=>{
  let time=100000;
  const tape=createLiveTrades('BTCUSDT',{now:()=>time});
  const a=trade('a',time-1000),b=trade('b',time-500,'Sell','1');
  tape.ingest([a,b,a]);tape.ingest([a]);
  assert.deepEqual(tape.summary(),{buy:2,sell:1,delta:1,count:2,last:99500,windowMs:60000});
  time+=60000;assert.equal(tape.summary(),null);
});
test('invalid batch is atomic and conflicting duplicate rejected',()=>{
  const tape=createLiveTrades('BTCUSDT',{now:()=>100000});
  tape.ingest([trade('a',99000)]);
  assert.throws(()=>tape.ingest([trade('b',99500),trade('a',99000,'Sell')]));
  assert.equal(tape.summary().count,1);
  assert.throws(()=>tape.ingest([{...trade('c',99500),s:'ETHUSDT'}]));
  tape.reset();assert.equal(tape.summary(),null);
});
test('capacity loss blocks incomplete delta',()=>{
  const tape=createLiveTrades('BTCUSDT',{now:()=>100000,maxEntries:1});
  tape.ingest([trade('a',99000),trade('b',99500)]);
  assert.equal(tape.summary(),null);
  assert.equal(tape.summary({includeFootprint:true}),null);
});

test('footprint groups exact prices, deduplicates executions and keeps the five busiest levels',()=>{
  let time=100000;
  const tape=createLiveTrades('BTCUSDT',{now:()=>time});
  const buy=trade('a',time,'Buy','2');
  tape.ingest([buy,{...buy,p:'0100.00'},{...trade('b',time,'Sell','1'),p:'100.0'},
    {...trade('c',time,'Buy','4'),p:'100.000000000000001'},
    ...[101,102,103,104].map(price=>({...trade(String(price),time,'Buy','1'),p:String(price)}))]);
  const result=tape.summary({includeFootprint:true});
  assert.equal(result.count,7);
  assert.equal(result.footprint.length,5);
  assert.deepEqual(result.footprint.slice(0,2),[
    {price:'100.000000000000001',buy:4,sell:0,delta:4},
    {price:'100',buy:2,sell:1,delta:1}
  ]);
  time+=60001;
  assert.equal(tape.summary({includeFootprint:true}),null);
});

test('public trades reject hexadecimal and exponent strings',()=>{
 const tape=createLiveTrades('BTCUSDT',{now:()=>10000});
 for(const v of ['0x10','1e2',' 1 '])assert.throws(()=>tape.ingest([{s:'BTCUSDT',i:'x',S:'Buy',T:10000,v,p:'100'}]),/Invalid trade decimal/);
 assert.equal(tape.summary(),null);
});
