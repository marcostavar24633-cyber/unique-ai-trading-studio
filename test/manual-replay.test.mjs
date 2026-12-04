import test from 'node:test';
import assert from 'node:assert/strict';
import {createManualReplay,randomReplayStart} from '../trading/manual-replay.mjs';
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

test('manual Pump long uses next open for sizing and trails only on following candle',()=>{
 const candles=[
  [0,90,91,89,90,10],
  [duration,100,106,98,105,10],
  [2*duration,105,106,101,103,10],
  [3*duration,103,105,101,103,10],
 ];
 const replay=createManualReplay(candles,duration,0,{...defaults,slippage:0},{pump:true});
 assert.throws(()=>replay.queue('short'),/лонга/);
 replay.queue('long');
 assert.equal(replay.view().rows.length,1);
 assert.equal(replay.step(),'step');
 assert.equal(replay.view().state.position.initialStop,97);
 assert.deepEqual(replay.view().exitPlan,{trailingActive:true,timeoutPending:false,minutesRemaining:null});
 assert.equal(replay.runToExit(),'exit');
 const [trade]=replay.view().journal;
 assert.equal(trade.reason,'Трейлинг-стоп');
 assert.equal(trade.exitTime,2*duration);
 assert.ok(Math.abs(trade.exitPrice-102.82)<1e-10);
 assert.equal(replay.view().rows.length,3);
});

test('manual Pump activation timer exits at next open after three hours',()=>{
 const five=5*duration;
 const candles=Array.from({length:39},(_,i)=>[i*five,100,101,99,100,10]);
 candles[37]=[37*five,98,115,95,101,10];
 const replay=createManualReplay(candles,five,0,{...defaults,slippage:0},{pump:true});
 replay.queue('long');
 assert.equal(replay.step(),'step');
 assert.equal(replay.view().exitPlan.minutesRemaining,175);
 for(let i=0;i<35;i++)assert.equal(replay.step(),'step');
 assert.deepEqual(replay.view().exitPlan,{trailingActive:false,timeoutPending:true,minutesRemaining:0});
 assert.equal(replay.runToExit(),'exit');
 assert.equal(replay.view().exitPlan,null);
 const [trade]=replay.view().journal;
 assert.equal(trade.reason,'Таймер активации');
 assert.equal(trade.exitTime-trade.entryTime,180*duration);
 assert.equal(trade.exitPrice,98);
 assert.equal(replay.view().rows.length,38);
});

test('manual exit queues without revealing the next candle and uses its opening price',()=>{
 const candles=[
  [0,100,101,99,100,10],
  [duration,100,101,99,100,10],
  [2*duration,101,110,95,95,10],
  [3*duration,95,96,94,95,10],
 ];
 const replay=createManualReplay(candles,duration,0,{...defaults,slippage:0},{pump:true});
 assert.throws(()=>replay.queueExit(),/открытая позиция/);
 replay.queue('long');
 assert.equal(replay.step(),'step');
 replay.queueExit();
 assert.equal(replay.view().exitQueued,true);
 assert.equal(replay.view().rows.length,2);
 assert.throws(()=>replay.queueExit(),/выхода/);
 assert.equal(replay.runToExit(),'exit');
 const [trade]=replay.view().journal;
 assert.equal(trade.reason,'Ручной выход');
 assert.equal(trade.exitTime,2*duration);
 assert.equal(trade.exitPrice,101);
 assert.equal(replay.view().rows.length,3);
 assert.equal(replay.view().exitQueued,false);
});

test('CSV export contains settled replay trades only and preserves the replay cursor',()=>{
 const replay=createManualReplay(rows,duration,0,{...defaults,slippage:0});
 assert.throws(()=>replay.journalCsv('=INVALID'),/символ/);
 replay.queue('long',98,102);
 const empty=replay.journalCsv('ESPORTSUSDT').trim().split('\r\n');
 assert.equal(empty.length,1);
 assert.equal(replay.view().rows.length,1);
 assert.equal(replay.runToExit(),'exit');
 const csv=replay.journalCsv('ESPORTSUSDT');
 assert.equal(csv.trim().split('\r\n').length,2);
 assert.match(csv,/"ESPORTSUSDT",1,"manual-levels","long"/);
 assert.match(csv,/"1970-01-01T00:02:00.000Z"/);
 assert.match(csv,/"Цель"\r\n$/);
 assert.equal(replay.view().rows.length,3);
});

test('Pump comparison uses the same position and waits for subsequent visible candles',()=>{
 const candles=[
  [0,100,101,99,100,10],
  [duration,100,101,99,100,10],
  [2*duration,101,105,99,104,10],
  [3*duration,104,107,103,106,10],
  [4*duration,106,107,100,102,10],
  [5*duration,102,103,101,102,10],
 ];
 const replay=createManualReplay(candles,duration,0,{...defaults,slippage:0},{pump:true});
 replay.queue('long');
 replay.step();
 replay.queueExit();
 assert.equal(replay.view().rows.length,2);
 assert.equal(replay.view().comparison,null);
 assert.equal(replay.runToExit(),'exit');
 const first=replay.view();
 assert.equal(first.comparison.manual.exitPrice,101);
 assert.equal(first.comparison.automatic,null);
 assert.deepEqual(first.comparisonSummary,{completed:0,pending:1,manualPnl:0,automaticPnl:0,difference:0});
 assert.equal(first.rows.length,3);
 const partialCsv=replay.journalCsv('TESTUSDT');
 assert.match(partialCsv,/"auto_exit_utc"/);
 assert.match(partialCsv,/"Ручной выход",3,5,3,180,,,,,\r\n$/);
 assert.equal(replay.view().rows.length,3);
 assert.equal(replay.runToComparisonExit(),'exit');
 const final=replay.view();
 assert.equal(final.rows.length,5);
 assert.equal(final.comparison.automatic.entry,final.comparison.manual.entry);
 assert.equal(final.comparison.automatic.qty,final.comparison.manual.qty);
 assert.equal(final.comparison.automatic.reason,'Трейлинг-стоп');
 assert.equal(final.state.equity,first.state.equity);
 assert.equal(final.journal.length,1);
 const csv=replay.journalCsv('TESTUSDT');
 assert.match(csv,/"1970-01-01T00:04:00.000Z"/);
 assert.match(csv,/"Трейлинг-стоп"/);
 assert.equal(Number(csv.trim().split(',').at(-1)),final.comparison.manual.pnl-final.comparison.automatic.pnl);
});

test('CSV retains an earlier automatic comparison when another manual exit happens first',()=>{
 const candles=[
  [0,100,101,99,100,10],
  [duration,100,101,99,100,10],
  [2*duration,101,102,100,101,10],
  [3*duration,101,102,100,101,10],
  [4*duration,102,103,101,102,10],
  [5*duration,102,108,101,107,10],
  [6*duration,107,108,100,104,10],
 ];
 const replay=createManualReplay(candles,duration,0,{...defaults,slippage:0},{pump:true});
 for(let i=0;i<2;i++){
   replay.queue('long');
   assert.equal(replay.step(),'step');
   replay.queueExit();
   assert.equal(replay.step(),'exit');
 }
 assert.equal(replay.runToComparisonExit(),'exit');
 const exported=replay.journalCsv('TESTUSDT').trim().split('\r\n').slice(1);
 assert.equal(exported.length,2);
 assert.ok(exported.every(row=>row.includes('"Трейлинг-стоп"')));
 const view=replay.view();
 assert.equal(view.journal.length,2);
 assert.equal(view.comparisonSummary.completed,2);
 assert.equal(view.comparisonSummary.pending,0);
 const totalDifference=exported.reduce((sum,row)=>sum+Number(row.split(',').at(-1)),0);
 assert.ok(Math.abs(totalDifference-view.comparisonSummary.difference)<1e-10);
});

test('random Pump start reserves the entry and the full timer exit on both sample edges',()=>{
 const five=5*duration;
 const candles=Array.from({length:100},(_,i)=>[i*five,100,101,99,100,10]);
 assert.equal(randomReplayStart(candles,five,{pump:true,random:()=>0}),49*five);
 assert.equal(randomReplayStart(candles,five,{pump:true,random:()=>0.999}),62*five);
 assert.throws(()=>randomReplayStart(candles.slice(0,37),five,{pump:true}),/с запасом/);
 assert.equal(randomReplayStart(candles.slice(0,38),five,{pump:true,random:()=>0.5}),0);
 const start=randomReplayStart(candles,five,{pump:true,random:()=>0.999});
 const replay=createManualReplay(candles,five,start,{...defaults,slippage:0},{pump:true});
 assert.equal(replay.view().rows.at(-1)[0],start);
 replay.queue('long');
 assert.equal(replay.runToExit(),'exit');
 assert.equal(replay.view().journal[0].reason,'Таймер активации');
 assert.equal(replay.view().rows.at(-1)[0],candles.at(-1)[0]);
});

test('cancelled manual orders preserve the visible candle and leave the automatic stop active',()=>{
 const candles=[
  [0,100,101,99,100,10],
  [duration,100,101,99,100,10],
  [2*duration,100,101,96,98,10],
 ];
 const replay=createManualReplay(candles,duration,0,{...defaults,slippage:0},{pump:true});
 assert.equal(replay.cancelQueuedOrder(),null);
 replay.queue('long');
 const before=replay.view().state;
 assert.equal(replay.cancelQueuedOrder(),'entry');
 assert.equal(replay.view().rows.length,1);
 assert.deepEqual(replay.view().state,before);
 assert.equal(replay.view().canEnter,true);
 replay.queue('long');
 assert.equal(replay.step(),'step');
 replay.queueExit();
 assert.equal(replay.cancelQueuedOrder(),'exit');
 assert.equal(replay.view().rows.length,2);
 assert.equal(replay.view().comparison,null);
 assert.equal(replay.runToExit(),'exit');
 assert.equal(replay.view().journal[0].reason,'Стоп');
 assert.equal(replay.view().comparisonSummary.completed,0);
});

test('Pump risk preview uses visible close and shows actual fill risk without reading the next candle early',()=>{
 const settings={...defaults,balance:50,risk:0.01};
 const fixture=open=>[
  [0,100,101,99,100,10],
  [duration,open,open+1,open-1,open,10],
  [2*duration,open,open+1,open-1,open,10],
 ];
 const replay=createManualReplay(fixture(120),duration,0,settings,{pump:true});
 const preview=replay.view().riskEstimate;
 assert.deepEqual(preview,createManualReplay(fixture(80),duration,0,settings,{pump:true}).view().riskEstimate);
 assert.equal(preview.estimated,true);
 assert.ok(Math.abs(preview.lossAtStop-0.5)<1e-10);
 replay.queue('long');
 assert.deepEqual(replay.view().riskEstimate,preview);
 replay.step();
 const actual=replay.view().riskEstimate;
 assert.equal(actual.estimated,false);
 assert.equal(actual.entry,120*(1+settings.slippage));
 assert.notEqual(actual.qty,preview.qty);
 assert.ok(Math.abs(actual.lossAtStop-0.5)<1e-10);
});

test('replay summary separates open mark-to-market PnL from CSV closed trades',()=>{
 const settings={...defaults,balance:50,slippage:0,risk:0.01,dailyLoss:1,weeklyLoss:1,drawdown:1};
 const candles=[
  [0,100,101,99,100,10],
  [duration,100,101,99,100,10],
  [2*duration,101,102,100,101,10],
  [3*duration,101,104,101,103,10],
  [4*duration,103,104,102,103,10],
 ];
 const replay=createManualReplay(candles,duration,0,settings,{pump:true});
 assert.deepEqual(replay.view().summary,{closedTrades:0,closedPnl:0,winRate:null,openPnl:null});
 replay.queue('long');
 replay.step();
 assert.ok(replay.view().summary.openPnl<0);
 assert.equal(replay.view().summary.closedPnl,0);
 replay.queueExit();
 replay.runToExit();
 const first=replay.view().summary;
 assert.equal(first.closedTrades,1);
 assert.equal(first.openPnl,null);
 assert.equal(first.winRate,1);
 replay.queue('long');
 replay.step();
 const open=replay.view().summary;
 assert.equal(open.closedPnl,first.closedPnl);
 assert.ok(open.openPnl>0);
 const csv=replay.journalCsv('TESTUSDT').trim().split('\r\n');
 assert.equal(csv.length,2);
 assert.equal(Number(csv[1].split(',')[10]),open.closedPnl);
});

test('custom Pump settings apply to the entry, timer, random start and CSV',()=>{
 const five=5*duration;
 const candles=Array.from({length:6},(_,i)=>[i*five,100,101,99,100,10]);
 const pumpSettings={sl:0.04,activation:0.06,distance:0.025,activationTimeout:15*duration};
 const options={pump:true,pumpSettings};
 const start=randomReplayStart(candles,five,{...options,random:()=>0});
 assert.equal(start,five);
 const replay=createManualReplay(candles,five,start,{...defaults,slippage:0},options);
 replay.queue('long');
 replay.step();
 assert.equal(replay.view().state.position.initialStop,96);
 assert.equal(replay.view().exitPlan.minutesRemaining,10);
 assert.equal(replay.runToExit(),'exit');
 const trade=replay.view().journal[0];
 assert.equal(trade.exitTime-trade.entryTime,15*duration);
 assert.match(replay.journalCsv('TESTUSDT'),/"Таймер активации",4,6,2.5,15,,,,,/);
 assert.throws(()=>randomReplayStart(candles,five,{pump:true,pumpSettings:{...pumpSettings,sl:0}}),/параметры/);
});

test('Pump holding limit closes after trailing activation and is applied to the automatic comparison',()=>{
 const candles=[
  rows[0], [60000,100,106,99,105,10], [120000,105,106,104,105,10],
  [180000,105,107,104,106,10], [240000,106,107,104,105,10],
 ];
 const settings={...defaults,fee:0,slippage:0};
 for(const manualExit of [false,true]){
  const replay=createManualReplay(candles,duration,0,settings,{pump:true,maxHoldMinutes:3});
  replay.queue('long');
  assert.equal(replay.step(),'step');
  assert.equal(replay.view().exitPlan.trailingActive,true);
  assert.equal(replay.view().exitPlan.holdMinutesRemaining,2);
  if(manualExit){
   replay.queueExit();
   assert.equal(replay.step(),'exit');
   assert.equal(replay.view().journal[0].reason,'Ручной выход');
   assert.equal(replay.runToComparisonExit(),'exit');
  }else{
   assert.equal(replay.runToExit(),'exit');
  }
  const view=replay.view();
  const exit=manualExit?view.comparison.automatic:view.journal[0];
  assert.equal(exit.reason,'Лимит времени');
  assert.equal(exit.exitTime,180000);
  assert.equal(exit.reportedExitTime,240000);
  assert.equal(exit.exitPrice,106);
  const [header,record]=replay.journalCsv('TESTUSDT').trim().split('\r\n');
  assert.match(header,/"pump_max_hold_minutes"$/);
  assert.match(record,/,3$/);
  assert.match(record,/"1970-01-01T00:04:00.000Z"/);
 }
});

test('daily replay limit counts fills and resets at the next UTC day',()=>{
 const midnight=86400000;
 const candles=Array.from({length:6},(_,i)=>[midnight+(i-4)*duration,100,103,99,100,10]);
 const replay=createManualReplay(candles,duration,candles[0][0],defaults,{oneEntryPerDay:true});
 replay.queue('long',98,104);
 replay.cancelQueuedOrder();
 assert.equal(replay.view().canEnter,true);
 replay.queue('long',98,102);
 assert.equal(replay.step(),'exit');
 assert.equal(replay.view().dailyEntryBlocked,true);
 assert.equal(replay.view().canEnter,false);
 assert.throws(()=>replay.queue('long',98,102),/один исполненный вход/);
 assert.equal(replay.view().canAdvanceToNextDay,true);
 assert.equal(replay.runToNextDay(),true);
 assert.equal(replay.view().rows.at(-1)[0],midnight-duration);
 assert.equal(replay.runToNextDay(),false);
 assert.equal(replay.view().canEnter,true);
 replay.queue('long',98,102);
 assert.equal(replay.step(),'exit');
 assert.equal(replay.view().journal.length,2);
 assert.equal(replay.view().canAdvanceToNextDay,false);
 assert.equal(replay.runToNextDay(),false);
 assert.equal(replay.view().rows.at(-1)[0],midnight);
 assert.match(replay.journalCsv('TESTUSDT'),/"max_entries_per_utc_day"/);
});

test('research replay can skip a day without a fill while keeping the next opening hidden',()=>{
 const midnight=86400000;
 const candles=Array.from({length:6},(_,i)=>[midnight+(i-4)*duration,100,103,99,100,10]);
 const replay=createManualReplay(candles,duration,candles[0][0],defaults,{oneEntryPerDay:true});
 replay.queue('long',98,104);
 assert.equal(replay.runToNextDay(),false);
 replay.cancelQueuedOrder();
 assert.equal(replay.view().canAdvanceToNextDay,true);
 assert.equal(replay.runToNextDay(),true);
 const view=replay.view();
 assert.equal(view.rows.at(-1)[0],midnight-duration);
 assert.equal(view.skippedDays,1);
 assert.deepEqual(view.dailyJournal,[{day:0,status:'skipped'}]);

 assert.equal(view.journal.length,0);
 assert.equal(view.state.equity,defaults.balance);
 assert.equal(view.canEnter,true);
 assert.equal(replay.runToNextDay(),false);
 replay.queue('long',98,104);
 replay.step();
 assert.deepEqual(replay.view().dailyJournal[1],{day:midnight,status:'open',entryTime:midnight});
 replay.queueExit();
 replay.step();
 assert.equal(replay.view().dailyJournal[1].status,'closed');
 assert.equal(replay.view().dailyJournal[1].reason,'Ручной выход');
});
