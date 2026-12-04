import test from 'node:test';
import assert from 'node:assert/strict';
import {portfolioBacktest} from '../trading/portfolio-backtest.mjs';
const duration=60000,start=1700000040000,n=120,symbols=['BTCUSDT','ETHUSDT'];
const make=(length=n)=>Object.fromEntries(symbols.map((symbol,j)=>[symbol,{category:'spot',symbol,rows:Array.from({length},(_,i)=>{
  const close=300+2*i+Math.sin(i*(j+1))*0.2;
  return [start+i*duration,close-0.2,close+0.3,close-0.4,close,10];
})}]));
const evidence=(offset=0)=>({mode:'independent-windows',symbols,duration,windows:Array.from({length:3},(_,i)=>{
  const controlStart=start+(offset+i*10)*duration,controlEnd=controlStart+10*duration;
  return {controlStart,controlEnd,winner:'base',control:{strategy:'base',startTime:controlStart,endTime:controlEnd,returnFraction:0.02,maxDrawdown:0.01,closedTrades:5}};
})});
const options=(length=n,e=evidence())=>({duration,cutoff:start+length*duration,strategy:'adaptive',config:{fee:0,slippage:0},adaptive:{evidence:e}});
test('adaptive candidates pass through portfolio risk and equity accounting',()=>{
  const result=portfolioBacktest(make(),options());
  assert.equal(result.barsProcessed,n-64);
  assert.equal(result.series.length,n-64);
  assert.equal(result.routing.candidates+result.routing.blocked,2*(n-64));
  assert.ok(result.routing.candidates>0);
  assert.ok(result.audit.accepted>0);
  assert.equal(result.audit.accepted,result.portfolio.positions.length+result.portfolio.journal.length);
  assert.equal(result.history.equity,result.portfolio.equity);
});
test('future evidence never permits historical entries',()=>{
  const result=portfolioBacktest(make(),options(n,evidence(150)));
  assert.equal(result.routing.candidates,0);
  assert.equal(result.audit.accepted,0);
  assert.equal(result.portfolio.journal.length,0);
  assert.equal(result.portfolio.positions.length,0);
  assert.equal(result.history.returnFraction,0);
});
test('undated evidence is not silently discarded in favor of valid windows',()=>{
  const report=evidence();
  report.windows.push({controlStart:start+30*duration});
  const result=portfolioBacktest(make(),options(n,report));
  assert.equal(result.routing.candidates,0);
  assert.equal(result.routing.reasons.FUTURE_OR_INVALID_EVIDENCE,2*(n-64));
  assert.equal(result.audit.accepted,0);
});
test('evidence becomes eligible only after its last required window closes',()=>{
  const result=portfolioBacktest(make(),options(n,evidence(50)));
  assert.ok(result.routing.candidates>0);
  assert.ok(result.routing.blocked>=2*(80-64));
  const positions=[...result.portfolio.positions,...result.portfolio.journal];
  assert.ok(positions.length>0);
  assert.ok(positions.every(p=>p.entryTime>=start+80*duration));
});
test('future market prices cannot modify earlier adaptive equity observations',()=>{
  const short=portfolioBacktest(make(90),options(90));
  const full=make();
  for(const item of Object.values(full))for(let i=90;i<n;i++)item.rows[i]=[item.rows[i][0],20,21,19,20,10];
  const long=portfolioBacktest(full,options());
  assert.deepEqual(long.series.slice(0,short.series.length),short.series);
});
test('wrong universe, interval and missing evidence are rejected',()=>{
  for(const e of [{...evidence(),symbols:['BTCUSDT']},{...evidence(),duration:duration*5},null]){
    assert.throws(()=>portfolioBacktest(make(),options(n,e)),RangeError);
  }
});
