import test from 'node:test';
import assert from 'node:assert/strict';
import {compareLinear} from '../trading/linear-backtest.mjs';
import {defaults} from '../trading/paper.mjs';
const rows=Array.from({length:160},(_,i)=>[i*300000,100,101,99,100,10]);
test('linear matrix covers all 24 combinations without phantom trades',()=>{
 const results=compareLinear(rows,[]);
 assert.equal(results.length,24);
 assert.equal(new Set(results.map(r=>r.strategy+':'+r.side)).size,24);
 for(const r of results){
  assert.equal(r.equity,50);
  assert.equal(r.trades,0);
  assert.equal(r.funding,0);
  assert.ok(r.limitations.length);
 }
});
test('linear rejects duplicate, unaligned and invalid funding',()=>{
 const e={time:rows[80][0],rate:.001,markPrice:100};
 for(const events of [[e,e],[{...e,time:e.time+1}],[{...e,rate:NaN}],[{...e,markPrice:0}]])
  assert.throws(()=>compareLinear(rows,events),RangeError);
});

test('control window requires enough candles before and after its first execution',()=>{
 for(const startIndex of [49,141,100.5]){
  assert.throws(()=>compareLinear(rows,[],undefined,{startIndex}),/Incomplete linear inputs/);
 }
 assert.equal(compareLinear(rows,[],undefined,{startIndex:140}).length,24);
});

test('control window reads earlier candles without executing their trades',()=>{
 const withBreakout=index=>rows.map((row,i)=>i===index?[row[0],100,111,99,110,10]:row);
 const longBreakout=results=>results.find(result=>result.strategy==='base'&&result.side==='long');
 assert.equal(longBreakout(compareLinear(withBreakout(60),[])).trades,1);
 assert.equal(longBreakout(compareLinear(withBreakout(60),[],undefined,{startIndex:140})).trades,0);
 assert.equal(longBreakout(compareLinear(withBreakout(139),[],undefined,{startIndex:140})).trades,1);
});

test('execution costs and exit reasons reconcile with realized P/L for long and short trades',()=>{
 for(const side of ['long','short']){
  const history=rows.map((row,i)=>i===139
   ? (side==='long'?[row[0],100,111,99,110,10]:[row[0],100,101,89,90,10])
   : row);
  const result=compareLinear(history,[],undefined,{startIndex:140})
   .find(row=>row.strategy==='base'&&row.side===side);
  const {grossPnl,fees,slippage,funding,marginAdjustment,exits}=result.execution;
  assert.equal(result.trades,1);
  assert.ok(slippage>0);
  assert.ok(Math.abs(fees-result.fees)<1e-10);
  assert.ok(Math.abs(grossPnl-fees-slippage+funding+marginAdjustment-result.metrics.netProfit)<1e-10);
  assert.equal(Object.values(exits)[0].netPnl,result.metrics.netProfit);
 }
});

test('execution breakdown includes funding and isolated margin adjustment after a gap',()=>{
 const history=rows.map((row,i)=>{
  if(i===139)return [row[0],100,101,89,90,10];
  if(i===141)return [row[0],500,501,499,500,10];
  return row;
 });
 const events=[{time:history[141][0],rate:0.001,markPrice:100}];
 const result=compareLinear(history,events,undefined,{startIndex:140})
  .find(row=>row.strategy==='base'&&row.side==='short');
 const {grossPnl,fees,slippage,funding,marginAdjustment,exits}=result.execution;
 assert.ok(funding>0);
 assert.ok(marginAdjustment>0);
 assert.equal(exits['Ликвидация с гэпом'].trades,1);
 assert.ok(Math.abs(grossPnl-fees-slippage+funding+marginAdjustment-result.metrics.netProfit)<1e-10);
});

test('target filter blocks costly entries and preserves wider targets in both directions',()=>{
 for(const side of ['long','short']){
  const history=rows.map((row,i)=>i===139
   ? (side==='long'?[row[0],100,111,99,110,10]:[row[0],100,101,89,90,10])
   : row);
  const run=minTargetCostMultiple=>compareLinear(history,[],undefined,{startIndex:140,minTargetCostMultiple})
   .find(row=>row.strategy==='base'&&row.side===side);
  assert.equal(run(0).trades,1);
  assert.equal(run(1).trades,1);
  const blocked=run(100);
  assert.equal(blocked.trades,0);
  assert.equal(blocked.blockedByTargetCost,1);
  assert.equal(blocked.equity,50);
  assert.equal(blocked.fees,0);
 }
 assert.throws(()=>compareLinear(rows,[],undefined,{minTargetCostMultiple:-1}),/Invalid target cost multiple/);
});

test('stop cooldown blocks eligible reentries through the last paused candle',()=>{
 const prices=new Map([
  [139,[100,111,99,110,10]],
  [140,[100,121,70,120,10]],
  [145,[100,141,99,140,10]],
  [146,[100,151,99,150,10]]
 ]);
 const history=rows.map((row,index)=>prices.has(index)?[row[0],...prices.get(index)]:row);
 const run=stopCooldownCandles=>compareLinear(history,[],undefined,{startIndex:140,stopCooldownCandles})
  .find(row=>row.strategy==='base'&&row.side==='long');
 assert.equal(run(0).trades,4);
 const sixCandles=run(6);
 assert.equal(sixCandles.blockedByStopCooldown,2);
 assert.equal(sixCandles.trades,2);
 assert.equal(sixCandles.execution.exits['Стоп'].trades,1);
 assert.equal(sixCandles.execution.exits['Конец периода'].trades,1);
 assert.equal(run(7).trades,1);
 assert.throws(()=>run(1.5),/Invalid stop cooldown/);
});

test('a gap through the stop starts the same cooldown',()=>{
 const history=rows.map((row,index)=>{
  if(index===139)return [row[0],100,111,99,110,10];
  if(index===141)return [row[0],95,121,95,120,10];
  return row;
 });
 const run=stopCooldownCandles=>compareLinear(history,[],undefined,{startIndex:140,stopCooldownCandles})
  .find(row=>row.strategy==='base'&&row.side==='long');
 assert.equal(run(0).trades,2);
 const paused=run(6);
 assert.equal(paused.blockedByStopCooldown,1);
 assert.equal(paused.trades,1);
 assert.equal(paused.execution.exits['Стоп с гэпом'].trades,1);
});

test('changing execution costs can change which entries clear the target filter',()=>{
 const history=rows.map((row,index)=>index===139?[row[0],100,111,99,110,10]:row);
 const run=fee=>compareLinear(history,[],{...defaults,balance:50,fee},{
  startIndex:140,minTargetCostMultiple:2
 }).find(row=>row.strategy==='base'&&row.side==='long');
 assert.equal(run(0.00055).trades,1);
 const costly=run(0.05);
 assert.equal(costly.trades,0);
 assert.equal(costly.blockedByTargetCost,1);
});

test('15-minute signals wait for the full candle and execute once on the next 5-minute candle',()=>{
 const history=spike=>Array.from({length:180},(_,index)=>{
  const time=index*300000;
  if(index===spike)return [time,100,111,99,110,10];
  if(index===153)return [time,100,101,80,100,10];
  return [time,100,101,99,100,10];
 });
 const run=(spike,signalIntervalMinutes)=>compareLinear(history(spike),[],undefined,{
  startIndex:150,signalIntervalMinutes
 }).find(row=>row.strategy==='base'&&row.side==='long');
 assert.equal(run(151,5).trades,1);
 assert.equal(run(151,15).trades,0);
 const closed=run(152,15);
 assert.equal(closed.trades,1);
 assert.equal(closed.execution.exits['Стоп'].trades,1);
 assert.throws(()=>compareLinear(history(152).filter((_,index)=>index!==149),[],undefined,{
  startIndex:150,signalIntervalMinutes:15
 }),/require contiguous 5-minute candles/);
});

test('pullback diagnostics exclude post-exit extremes and flag a dual-hit candle',()=>{
 const prices=new Map([
  [149,[100,111,99,110,10]],
  [152,[100,101,84,85,10]],
  [153,[100,135,60,100,10]]
 ]);
 const history=Array.from({length:180},(_,index)=>[
  index*300000,...(prices.get(index)??[100,101,99,100,10])
 ]);
 const [result]=compareLinear(history,[],undefined,{
  startIndex:150,signalIntervalMinutes:15,diagnosePullback:true
 });
 const [trade]=result.tradeExcursions;
 assert.equal(result.trades,1);
 assert.equal(trade.entryTime,trade.exitTime);
 assert.equal(trade.favorableR,0);
 assert.equal(trade.favorableCloseR,0);
 assert.ok(Math.abs(trade.adverseR-1)<1e-10);
 assert.equal(trade.stopType,'initial');
 assert.equal(trade.stopAndTargetTouched,true);
});

test('pullback confirmation requires the closed signal price below the previous candle low',()=>{
 const run=(previousLow,requirePullbackBreakdown)=>{
  const prices=new Map([
   [149,[100,111,previousLow,110,10]],
   [152,[100,101,84,85,10]]
  ]);
  const history=Array.from({length:180},(_,index)=>[
   index*300000,...(prices.get(index)??[100,101,99,100,10])
  ]);
  return compareLinear(history,[],undefined,{
   startIndex:150,signalIntervalMinutes:15,diagnosePullback:true,requirePullbackBreakdown
  })[0].trades;
 };
 assert.equal(run(85,false),1);
 assert.equal(run(85,true),0);
 assert.equal(run(80,true),0);
 assert.equal(run(86,true),1);
});

test('minute confirmation uses a closed candle, including the last minute of the window',()=>{
 const run=(confirmationIndex,minuteEntry,recoveringMacd=false)=>{
  const closes=new Map([[749,110],[764,85],[confirmationIndex,83]]);
  const history=Array.from({length:810},(_,index)=>{
   const close=closes.get(index)??(recoveringMacd&&index>=758&&index<764?86:100);
   return [index*60000,100,Math.max(101,close+1),Math.min(99,close-1),close,10];
  });
  return compareLinear(history,[],undefined,{
   signalIntervalMinutes:15,diagnosePullback:true,minuteEntry
  })[0].tradeExcursions.map(trade=>trade.entryTime/60000);
 };
 assert.deepEqual(run(765,'immediate'),[765]);
 for(const mode of ['price','macd']){
  assert.deepEqual(run(765,mode),[766]);
  assert.deepEqual(run(769,mode),[770]);
  assert.deepEqual(run(770,mode),[]);
 }
 assert.deepEqual(run(765,'price',true),[766]);
 assert.deepEqual(run(765,'macd',true),[]);
});
