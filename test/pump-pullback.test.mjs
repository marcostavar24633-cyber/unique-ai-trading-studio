import test from 'node:test';
import assert from 'node:assert/strict';
import {HOUR, STEP, detectImpulses, depth, confirmPullback, trailAfterClose, marginAccount} from '../trading/pump-pullback.mjs';
import {replayPump} from '../trading/pump-portfolio.mjs';

test('closed impulse uses quote turnover before its start and ignores future volume',()=>{
  const rows=Array.from({length:25},(_,i)=>[i*HOUR,100,105,98,100,10,250000]);
  rows[24]=[24*HOUR,100,114,97,111,10,25_000_000];
  const [event]=detectImpulses(rows,25*HOUR);
  assert.equal(event.turnover,6_000_000);
  assert.equal(detectImpulses(rows,25*HOUR,false,20_000_000).length,0);
  assert.equal(detectImpulses(rows,25*HOUR,false,6_000_000).length,1);
  assert.equal(event.base,100);
  assert.equal(event.peak,114);
  assert.equal(depth(event,107),0.5);
  for(const row of rows.slice(0,24))row[6]=100_000;
  assert.equal(detectImpulses(rows,25*HOUR).length,0);
});

test('pullback confirms after a closed break and requires a contiguous next bar',()=>{
  const e={time:0,base:100,peak:120};
  const bars=[[0,116,117,108,109],[STEP,110,119,109,118],[2*STEP,118,120,117,119]];
  assert.deepEqual(confirmPullback(e,bars,0.5),{index:2,depth:0.6,signalTime:2*STEP});
  assert.equal(confirmPullback(e,bars,0.618),null);
  assert.equal(confirmPullback(e,[...bars.slice(0,2),[3*STEP,...bars[2].slice(1)]],0.5),null);
});

test('trailing activates at the threshold and only moves up',()=>{
  const variant={activation:0.05,distance:0.05};
  const position={entry:100,peak:100,stop:-Infinity};
  assert.equal(trailAfterClose(position,104,variant).stop,-Infinity);
  const updated=trailAfterClose(position,120,variant);
  assert.equal(updated.stop,114);
  assert.equal(trailAfterClose({...position,...updated},107,variant).stop,114);
});

test('cash and maintenance are shared across positions with risk deductions',()=>{
  const position={qty:10,entry:100,mark:80,mmr:0.05,fee:0.001,tiers:[{limit:1000,rate:0.06,deduction:5}]};
  const account=marginAccount(500,[position,position]);
  assert.equal(account.equity,100);
  assert.equal(account.initial,400);
  assert.ok(Math.abs(account.maintenance-87.6)<1e-8);
  assert.equal(account.liquidated,false);
  assert.equal(marginAccount(480,[position,position]).liquidated,true);
});

test('stop raised by an intrabar high is effective on the following bar',()=>{
  const bars=new Map([[-STEP,[-STEP,100,100,99,100,100,100000]],
    [0,[0,100,120,99,117,100,100000]],[STEP,[STEP,113,115,111,112,100,100000]]]);
  const replay=replayPump([{symbol:'TEST',time:0,base:90,peak:125,bars,marks:bars,funding:new Map(),mmr:0.01}],
    {slippage:0,activation:0.05,distance:0.05},2*STEP);
  assert.equal(replay.trades.length,1);
  assert.equal(replay.trades[0].exitTime,STEP);
  assert.equal(replay.trades[0].exit,113);
});

test('rolling detection counts overlapping pump windows once',()=>{
  const length=HOUR/STEP;
  const rows=Array.from({length:25*length+2},(_,i)=>[i*STEP,100,103,99,100,10,25000]);
  for(const row of rows.slice(-3)){row[2]=115;row[4]=111;}
  assert.equal(detectImpulses(rows,25*HOUR,true).length,1);
});

test('paper replay restores an open position and deduplicates confirmations',async()=>{
  const {pumpPaperCheckpoint}=await import('../trading/pump-paper-session.mjs');
  const bars=new Map([[-STEP,[-STEP,100,101,99,100,100,100000]],
    [0,[0,100,110,99,109,100,100000]],[STEP,[STEP,103,104,101,102,100,100000]]]);
  const c={symbol:'TEST',time:0,impulse:0,base:90,peak:120,bars,marks:bars,funding:new Map(),mmr:0.01};
  const input={start:0,variant:{level:0.382,activation:0.05,distance:0.05,slippage:0},
    candidates:[c,c],events:[{symbol:'TEST',time:0,mode:'H1'}]};
  const previous=pumpPaperCheckpoint({...input,cutoff:STEP});
  assert.equal(previous.result.open.length,1);
  assert.equal(previous.journal.filter(event=>event.state==='ENTRY CONFIRMED').length,1);
  const resumed=pumpPaperCheckpoint({...input,cutoff:2*STEP,previous});
  assert.deepEqual(resumed,pumpPaperCheckpoint({...input,cutoff:2*STEP}));
  assert.equal(resumed.result.trades[0].reason,'stop');
  assert.throws(()=>pumpPaperCheckpoint({...input,cutoff:2*STEP,previous:{...previous,checksum:'bad'}}),/changed/);
});

test('paper risk settings size a 50 USDT account and execute a pending timeout at next open',()=>{
  const bars=new Map([[-STEP,[-STEP,100,101,99,100,100,100000]],
    [0,[0,100,101,99,100,100,100000]],[STEP,[STEP,98,110,94,105,100,100000]]]);
  const c={symbol:'TEST',time:0,impulse:0,base:90,peak:120,bars,marks:bars,funding:new Map(),mmr:0.01};
  const v={startingBalance:50,allocation:0.25,activation:0.05,distance:0.03,activationTimeout:STEP,sl:0.03,slippage:0};
  const pending=replayPump([c],v,STEP,{keepOpen:true});
  assert.equal(pending.open[0].margin,12.5);
  const closed=replayPump([c],v,2*STEP);
  assert.equal(closed.starting,50);
  assert.equal(closed.trades[0].reason,'activation-timeout');
  assert.equal(closed.trades[0].exit,98);
  assert.throws(()=>replayPump([c],{...v,activationTimeout:123},2*STEP),/risk settings/);
});

test('reaching activation on the last eligible candle cancels the entry timer',()=>{
  const bars=new Map([[-STEP,[-STEP,100,101,99,100,100,100000]],
    [0,[0,100,110,99,109,100,100000]],[STEP,[STEP,108,109,107,108,100,100000]]]);
  const c={symbol:'TEST',time:0,impulse:0,base:90,peak:120,bars,marks:bars,funding:new Map(),mmr:0.01};
  const r=replayPump([c],{startingBalance:50,activation:0.05,distance:0.03,activationTimeout:STEP,
    sl:0.03,slippage:0},2*STEP,{keepOpen:true});
  assert.equal(r.trades.length,0);
  assert.equal(r.open[0].stop,106.7);
});

test('risk cap includes execution costs and requires an initial stop',()=>{
  const bars=new Map([[-STEP,[-STEP,100,101,99,100,100,100000]],
    [0,[0,100,101,96,98,100,100000]]]);
  const c={symbol:'TEST',time:0,impulse:0,base:90,peak:120,bars,marks:bars,funding:new Map(),mmr:0.01};
  const v={startingBalance:50,allocation:0.25,sl:0.03,riskPerTrade:0.01};
  const r=replayPump([c],v,STEP);
  assert.equal(r.trades[0].reason,'stop');
  assert.ok(Math.abs(r.trades[0].pnl+0.5)<1e-10);
  assert.throws(()=>replayPump([c],{...v,sl:0},STEP),/risk settings/);
});

test('daily limit counts fills across symbols and resets at midnight in Baku',()=>{
  const midnight=Date.parse('2026-11-10T20:00:00Z');
  const candidate=(symbol,time,peak=120)=>{
    const bars=new Map([[time-STEP,[time-STEP,100,101,99,100,100,100000]],
      [time,[time,100,101,96,98,100,100000]]]);
    return {symbol,time,impulse:time,base:90,peak,bars,marks:bars,funding:new Map(),mmr:0.01};
  };
  const fills=[candidate('REJECT',midnight-3*STEP,100),candidate('FIRST',midnight-2*STEP),
    candidate('SKIP',midnight-STEP),candidate('NEXT',midnight)];
  const variant={startingBalance:50,allocation:0.25,sl:0.03,maxEntriesPerDay:1};
  const events=[];
  const replay=replayPump(fills,{...variant,logRejectedEntries:true},midnight+STEP,{onEvent:e=>events.push(e)});
  assert.deepEqual(replay,replayPump(fills,variant,midnight+STEP));
  assert.deepEqual(events.filter(e=>e.state==='ENTRY REJECTED').map(e=>[e.symbol,e.reason]),
    [['REJECT','outside-impulse'],['SKIP','daily-entry-limit']]);
  assert.deepEqual(replay.trades.map(t=>t.symbol),['FIRST','NEXT']);
  assert.throws(()=>replayPump(fills,{...variant,maxEntriesPerDay:0},midnight+STEP),/risk settings/);
});

test('session loss blocks later entries while existing positions can still exit',()=>{
  const candidate=(symbol,time,rows)=>{
    const bars=new Map(rows.map(([offset,...row])=>[time+offset*STEP,[time+offset*STEP,...row]]));
    return {symbol,time,impulse:time,base:90,peak:120,bars,marks:bars,funding:new Map(),mmr:0.01};
  };
  const normal=[100,101,99,100,100,100000];
  const held=candidate('HELD',STEP,[[-1,...normal],[0,...normal],[1,99,100,98,98,100,100000],
    [2,98,99,96,97,100,100000]]);
  const next=candidate('NEXT',3*STEP,[[-1,...normal],[0,...normal]]);
  const events=[];
  const variant={startingBalance:50,allocation:0.25,sl:0.03,sessionLossLimit:0.02,logRejectedEntries:true};
  const replay=replayPump([held,next],variant,4*STEP,{onEvent:e=>events.push(e)});
  assert.equal(replay.admission,1);
  assert.equal(replay.trades[0].reason,'stop');
  assert.equal(events.filter(e=>e.state==='SESSION LOSS LIMIT').length,1);
  assert.equal(events.find(e=>e.state==='ENTRY REJECTED').reason,'session-loss-limit');
  assert.throws(()=>replayPump([held],{...variant,sessionLossLimit:1},4*STEP),/risk settings/);
});

test('retest enters only after a later closed M5 holds the breakout level',()=>{
  const event={time:0,base:100,peak:120};
  const bars=[
    [0,116,117,108,109],
    [STEP,110,119,109,118],
    [2*STEP,118,119,116,118],
    [3*STEP,118,119,117,118],
  ];
  assert.equal(confirmPullback(event,bars.slice(0,3),0.5,true),null);
  assert.equal(confirmPullback(event,bars,0.5,true).signalTime,3*STEP);
  const failed=bars.map(row=>[...row]);
  failed[2][4]=117;
  assert.equal(confirmPullback(event,failed,0.5,true),null);
  const noTouch=bars.slice(0,2);
  for(let i=2;i<=7;i++)noTouch.push([i*STEP,118,119,118,118]);
  noTouch.push([8*STEP,118,119,116,118], [9*STEP,118,119,117,118]);
  assert.equal(confirmPullback(event,noTouch,0.5,true),null);
});
