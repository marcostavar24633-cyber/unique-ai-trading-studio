import test from 'node:test';
import assert from 'node:assert/strict';
import {createPortfolioPaper} from '../trading/portfolio-paper.mjs';

const time=1700000000000;
const config={fee:0,slippage:0};
const bars=t=>({BTCUSDT:[t,100,101,99,100,10],ETHUSDT:[t,100,101,99,100,10]});
const signals={BTCUSDT:{risk:5},ETHUSDT:{risk:5}};
const correlations=(t,value=0.2)=>({category:'spot',asOf:t,symbols:['BTCUSDT','ETHUSDT'],matrix:[[1,value],[value,1]]});

test('shared cash supports two positions without creating capital',()=>{
  const engine=createPortfolioPaper(config);
  const decisions=engine.step({time,bars:bars(time),signals,correlations:correlations(time),allowEntry:true});
  assert.equal(decisions.length,2);
  assert.ok(decisions.every(d=>d.allowed));
  const state=engine.snapshot();
  assert.equal(state.positions.length,2);
  assert.equal(state.equity,10000);
  assert.equal(state.cash+state.positions.reduce((sum,p)=>sum+p.cost,0),10000);
});

test('unavailable correlation blocks a second asset but not first',()=>{
  const engine=createPortfolioPaper(config);
  const decisions=engine.step({time,bars:bars(time),signals,allowEntry:true});
  assert.equal(decisions[0].allowed,true);
  assert.equal(decisions[1].allowed,false);
  assert.ok(decisions[1].reasons.includes('CORRELATION_UNAVAILABLE'));
  assert.equal(engine.snapshot().positions.length,1);
});

test('entry permission defaults to denied and kill switch does not prevent stops',()=>{
  const engine=createPortfolioPaper(config);
  engine.step({time,bars:bars(time),signals});
  assert.equal(engine.snapshot().positions.length,0);
  const t=time+60000;
  engine.step({time:t,bars:bars(t),signals,correlations:correlations(t),allowEntry:true});
  engine.setKillSwitch(true);
  const next=t+60000;
  engine.step({time:next,bars:{BTCUSDT:[next,90,91,89,90,10],ETHUSDT:[next,90,91,89,90,10]},signals,allowEntry:true});
  const state=engine.snapshot();
  assert.equal(state.positions.length,0);
  assert.equal(state.journal.length,2);
  assert.ok(state.journal.every(p=>p.reason==='STOP_GAP'));
  assert.ok(state.equity<10000);
});

test('missing open-position bar or mismatched timestamps reject without mutation',()=>{
  const engine=createPortfolioPaper(config);
  engine.step({time,bars:bars(time),signals,correlations:correlations(time),allowEntry:true});
  const before=engine.snapshot(),next=time+60000;
  assert.throws(()=>engine.step({time:next,bars:{BTCUSDT:bars(next).BTCUSDT}}),RangeError);
  assert.throws(()=>engine.step({time:next,bars:bars(time)}),RangeError);
  assert.throws(()=>engine.step({time,bars:bars(time)}),RangeError);
  assert.deepEqual(engine.snapshot(),before);
});

test('ambiguous intrabar stop and target resolves conservatively to stop',()=>{
  const engine=createPortfolioPaper(config);
  engine.step({time,bars:{BTCUSDT:[time,100,120,90,110,10]},signals,allowEntry:true});
  const state=engine.snapshot();
  assert.equal(state.positions.length,0);
  assert.equal(state.journal[0].reason,'STOP');
  assert.equal(state.journal[0].exitPrice,95);
});
