import test from 'node:test';
import assert from 'node:assert/strict';
import {portfolioBacktest} from '../trading/portfolio-backtest.mjs';
const duration=60000,start=1700000040000;
const make=(n=100)=>Object.fromEntries(['BTCUSDT','ETHUSDT'].map((symbol,j)=>[symbol,{category:'spot',symbol,rows:Array.from({length:n},(_,i)=>{
  const close=100+i*2+Math.sin(i*(j+1))*0.2;
  return [start+i*duration,close-0.2,close+0.3,close-0.4,close,10];
})}]));
const opts=n=>({duration,cutoff:start+n*duration,config:{fee:0,slippage:0}});
test('portfolio backtest returns synchronized equity and trade audit',()=>{
  const result=portfolioBacktest(make(),opts(100));
  assert.equal(result.barsProcessed,50);
  assert.equal(result.series.length,50);
  assert.equal(result.startTime,start+50*duration);
  assert.equal(result.endTime,start+100*duration);
  assert.equal(result.history.equity,result.portfolio.equity);
  assert.ok(result.audit.accepted>0);
  assert.equal(result.audit.accepted,result.portfolio.positions.length+result.portfolio.journal.length);
});
test('future candles cannot change equity history for earlier execution bars',()=>{
  const short=portfolioBacktest(make(80),opts(80));
  const full=make(100);
  for(const item of Object.values(full))for(let i=80;i<100;i++){
    const t=item.rows[i][0];item.rows[i]=[t,10,11,9,10,10];
  }
  const long=portfolioBacktest(full,opts(100));
  assert.deepEqual(long.series.slice(0,short.series.length),short.series);
});
test('opening liquidity uses previous candle volume and reports partial fills',()=>{
  const series=make();
  const options={...opts(100),volumeParticipation:0.01};
  const result=portfolioBacktest(series,options);
  assert.ok(result.execution.partialFills>0);
  assert.ok(result.execution.fillFraction>0&&result.execution.fillFraction<1);
  assert.deepEqual(Object.keys(result.execution.byMarket),['BTCUSDT','ETHUSDT']);
  const markets=Object.values(result.execution.byMarket);
  for(const field of ['requestedNotional','filledNotional','fullFills','partialFills','noLiquidity']){
    assert.equal(markets.reduce((sum,market)=>sum+market[field],0),result.execution[field]);
  }
  for(const [symbol,market] of Object.entries(result.execution.byMarket)){
    const filled=[...result.portfolio.positions,...result.portfolio.journal]
      .filter(entry=>entry.symbol===symbol).reduce((sum,entry)=>sum+entry.qty*entry.entry,0);
    assert.ok(Math.abs(market.filledNotional-filled)<1e-8);
  }
  const entries=[...result.portfolio.positions,...result.portfolio.journal];
  const filled=entries.reduce((sum,entry)=>sum+entry.qty*entry.entry,0);
  assert.ok(Math.abs(result.execution.filledNotional-filled)<1e-8);
  assert.equal(result.execution.partialFills+result.execution.fullFills,result.audit.accepted);
  for(const entry of [...result.portfolio.positions,...result.portfolio.journal])assert.ok(entry.qty<=0.1);
  for(const item of Object.values(series))item.rows.at(-1)[5]=1e6;
  assert.deepEqual(portfolioBacktest(series,options),result);

  const noLiquidity=portfolioBacktest(series,{...options,volumeParticipation:0});
  assert.equal(noLiquidity.audit.accepted,0);
  assert.ok(noLiquidity.execution.noLiquidity>0);
  assert.equal(noLiquidity.execution.filledNotional,0);
  assert.ok(noLiquidity.execution.requestedNotional>0);
  assert.equal(noLiquidity.execution.fillFraction,0);
  assert.throws(()=>portfolioBacktest(series,{...options,volumeParticipation:1.01}),RangeError);
});
test('missing misaligned wrong-market and unclosed histories fail validation',()=>{
  for(const mutate of [
    s=>s.ETHUSDT.rows.splice(30,1),
    s=>s.ETHUSDT.rows.shift(),
    s=>s.ETHUSDT.category='linear',
    s=>s.ETHUSDT.symbol='SOLUSDT',
    s=>delete s.BTCUSDT,
    s=>s.ETHUSDT.rows.push([start+100*duration,100,101,99,100,10])
  ]){
    const series=make();mutate(series);
    assert.throws(()=>portfolioBacktest(series,opts(100)),RangeError);
  }
});
test('insufficient history and unknown strategy are rejected',()=>{
  assert.throws(()=>portfolioBacktest(make(69),opts(69)),RangeError);
  assert.throws(()=>portfolioBacktest(make(),{...opts(100),strategy:'unknown'}),RangeError);
});
test('same input gives deterministic result independent of input symbol order',()=>{
  const series=make();
  assert.deepEqual(portfolioBacktest(series,opts(100)),portfolioBacktest({ETHUSDT:series.ETHUSDT,BTCUSDT:series.BTCUSDT},opts(100)));
});
