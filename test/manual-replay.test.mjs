import test from 'node:test';
import assert from 'node:assert/strict';
import {createManualReplay} from '../trading/manual-replay.mjs';
import {defaults} from '../trading/paper.mjs';

const duration=60000;
const rows=[
 [0,100,101,99,100,10],
 [60000,100,101,99,100,10],
 [120000,100,103,99,102,10],
 [180000,102,115,98,110,10]
];

test('replay reveals candles only up to the cursor and fast-forward stops on the exit',()=>{
 for(const [side,stop,target,reason] of [['long',98,102,'Цель'],['short',102,98,'Стоп']]){
  const replay=createManualReplay(rows,duration,0,defaults);
  assert.deepEqual(replay.view().rows,rows.slice(0,1));
  assert.equal(replay.runToExit(),'idle');
  replay.queue(side,stop,target);
  assert.deepEqual(replay.view().rows,rows.slice(0,1));
  assert.equal(replay.step(),'step');
  assert.equal(replay.view().state.position.side??'long',side);
  assert.equal(replay.runToExit(),'exit');
  assert.deepEqual(replay.view().rows,rows.slice(0,3));
  assert.equal(replay.view().journal[0].reason,reason);
 }
});

test('replay cancels a queued entry if the next open gaps through its target',()=>{
 const gap=[rows[0],[60000,104,105,103,104,10],rows[2],rows[3]];
 const replay=createManualReplay(gap,duration,0,defaults);
 replay.queue('long',98,102);
 assert.equal(replay.runToExit(),'rejected');
 assert.equal(replay.view().journal.length,0);
 assert.deepEqual(replay.view().rows,gap.slice(0,2));
});

test('funding is applied before a time-based exit and net R includes it',()=>{
 const replay=createManualReplay(rows,duration,0,{...defaults,fee:0,slippage:0},{
  maxHoldMinutes:2,fundingEvents:[{time:120000,markPrice:100,rate:0.01}]
 });
 replay.queue('long',98,104);
 assert.equal(replay.runToExit(),'exit');
 const [trade]=replay.view().journal;
 assert.equal(trade.reason,'Лимит времени');
 assert.equal(trade.exitTime,120000);
 assert.ok(trade.funding<0);
 assert.equal(trade.favorableR,1.5);
 assert.equal(trade.netR,0.5);
 assert.equal(replay.view().rows.length,3);
});

test('break-even starts after a candle closes at 1R and a target wins over the time limit',()=>{
 const rebound=[rows[0],[60000,100,103,99,102,10],[120000,102,103,99,101,10],rows[3]];
 const replay=createManualReplay(rebound,duration,0,{...defaults,fee:0,slippage:0},{breakEven:true});
 replay.queue('long',98,104);
 assert.equal(replay.step(),'step');
 assert.equal(replay.view().state.position.stop,100);
 assert.equal(replay.runToExit(),'exit');
 const [trade]=replay.view().journal;
 assert.equal(trade.reason,'Стоп');
 assert.equal(trade.pnl,0);
 assert.equal(trade.favorableR,1.5);

 const timed=createManualReplay(rows,duration,0,defaults,{maxHoldMinutes:2});
 timed.queue('long',98,102);
 assert.equal(timed.runToExit(),'exit');
 assert.equal(timed.view().journal[0].reason,'Цель');
});
