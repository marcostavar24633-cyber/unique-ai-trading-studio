import test from 'node:test';
import assert from 'node:assert/strict';
import {createPaper,defaults} from '../trading/paper.mjs';

const config={...defaults,fee:0,slippage:0};
const candle=[60000,100,101,99,100,10];
const signal={risk:5};

test('rejected entry preserves capital and advances candle checkpoint',()=>{
  const engine=createPaper(config,undefined,{approveEntry:()=>false});
  engine.step(candle,signal);
  assert.equal(engine.snapshot().cash,config.balance);
  assert.equal(engine.snapshot().position,null);
  assert.equal(engine.snapshot().fees,0);
  assert.equal(engine.save().lastTime,candle[0]);
});

test('approval requires an explicit boolean true',()=>{
  for(const value of [undefined,null,1,'true',{},Promise.resolve(true)]){
    const engine=createPaper(config,undefined,{approveEntry:()=>value});
    engine.step(candle,signal);
    assert.equal(engine.snapshot().position,null);
  }
});

test('proposed order is immutable and independent of future candle prices',()=>{
  const proposals=[];
  for(const close of [100,101]){
    const engine=createPaper(config,undefined,{approveEntry:order=>{
      assert.ok(Object.isFrozen(order));
      proposals.push(order);
      return true;
    }});
    engine.step([60000,100,101,99,close,10],signal);
    assert.ok(engine.snapshot().position);
  }
  assert.deepEqual(proposals[0],proposals[1]);
  assert.equal(proposals[0].equity,config.balance);
  assert.equal(proposals[0].time,60000);
});

test('restored position can exit even when approval rejects all new orders',()=>{
  const engine=createPaper(config);
  engine.step(candle,signal);
  assert.ok(engine.snapshot().position);
  let calls=0;
  const restored=createPaper(config,engine.save(),{approveEntry:()=>{calls++;return false;}});
  restored.step([120000,90,91,89,90,10],signal);
  assert.equal(calls,0);
  assert.equal(restored.snapshot().position,null);
  assert.equal(restored.journal().length,1);
  assert.equal(restored.journal()[0].reason,'Стоп с гэпом');
});

test('emergency stop remains authoritative over positive approval',()=>{
  let calls=0;
  const engine=createPaper(config,undefined,{approveEntry:()=>{calls++;return true;}});
  engine.setKillSwitch(true);
  engine.step(candle,signal);
  assert.equal(calls,0);
  assert.equal(engine.snapshot().position,null);
  assert.throws(()=>createPaper(config,undefined,{approveEntry:null}),TypeError);
});
