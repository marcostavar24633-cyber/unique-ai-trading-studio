import test from 'node:test';
import assert from 'node:assert/strict';
import {createLiquidationWindow} from '../trading/liquidations.mjs';

const symbol='BTCUSDT';
const event=(T,S='Buy',v='2',p='100')=>({s:symbol,T,S,v,p});

test('liquidation totals use position side and bankruptcy price notional',()=>{
  let at=100000;
  const tape=createLiquidationWindow(symbol,{now:()=>at});
  tape.start();
  at+=30000;
  tape.ingest([event(at),event(at,'Sell','3','110'),event(at)]);
  assert.equal(tape.summary(),null);
  at+=30000;
  assert.deepEqual(tape.summary(),{symbol,category:'linear',windowMs:60000,longCount:2,shortCount:1,longNotional:400,shortNotional:330});
  at+=30000;
  assert.equal(tape.summary().longCount,0);
  assert.equal(tape.summary().shortCount,0);
});

test('healthy observed empty window differs from disconnected or warming stream',()=>{
  let at=100000;
  const tape=createLiquidationWindow(symbol,{now:()=>at});
  assert.equal(tape.summary(),null);
  assert.throws(()=>tape.ingest([event(at)]));
  tape.start();
  at+=59999;
  assert.equal(tape.summary(),null);
  at++;
  assert.equal(tape.summary().longNotional,0);
  tape.reset();
  assert.equal(tape.summary(),null);
  tape.start();
  assert.equal(tape.summary(),null);
});

test('invalid liquidation batch is atomic and wrong markets are rejected',()=>{
  let at=100000;
  const tape=createLiquidationWindow(symbol,{now:()=>at});
  tape.start();
  at+=60000;
  for(const invalid of [{...event(at),s:'ETHUSDT'},event(at,'Other'),event(at,'Buy','0'),event(at,'Buy','1','NaN'),event(at+5001)]){
    assert.throws(()=>tape.ingest([event(at),invalid]));
    assert.equal(tape.summary().longCount,0);
  }
});

test('capacity loss invalidates window until discarded events expire',()=>{
  let at=100000;
  const tape=createLiquidationWindow(symbol,{now:()=>at,maxEntries:1});
  tape.start();
  at+=60000;
  tape.ingest([event(at-1000),event(at)]);
  assert.equal(tape.summary(),null);
  at+=59000;
  assert.equal(tape.summary().longCount,1);
  at+=1000;
  assert.equal(tape.summary().longCount,0);
});

test('liquidation batch rejects non-decimal values atomically',()=>{
 let at=100000;
 const tape=createLiquidationWindow('BTCUSDT',{now:()=>at});tape.start();
 const row={s:'BTCUSDT',S:'Buy',T:at,v:'1',p:'100'};
 assert.throws(()=>tape.ingest([row,{...row,p:'0x10'}]),/Invalid liquidation decimal/);
 at+=60000;assert.equal(tape.summary().longCount,0);
});
