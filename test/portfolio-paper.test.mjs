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
  assert.throws(()=>engine.step({time:next,bars:bars(next),openingLiquidity:{BTCUSDT:-1}}),/opening liquidity/);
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

test('slipped entries cannot open with a stop already reached at the market open',()=>{
  const engine=createPortfolioPaper({...config,slippage:0.01});
  const decisions=engine.step({time,bars:bars(time),signals:{BTCUSDT:{risk:0.5},ETHUSDT:{risk:3}},allowEntry:true});
  assert.equal(decisions[0].allowed,false);
  assert.deepEqual(decisions[0].reasons,['STOP_REACHED_AT_OPEN']);
  assert.equal(decisions[1].allowed,true);
  const state=engine.snapshot();
  assert.deepEqual(state.journal,[]);
  assert.equal(state.positions[0].symbol,'ETHUSDT');
});

test('a gapped stop blocks new orders before sizing and releases the gate on the next bar',()=>{
  const slippage=0.01;
  const engine=createPortfolioPaper({...config,slippage});
  engine.step({time,bars:bars(time),signals:{BTCUSDT:{risk:5}},allowEntry:true});
  const next=time+60000;
  const gapOpen=95.5;
  const decisions=engine.step({time:next,bars:{...bars(next),BTCUSDT:[next,gapOpen,96,95,gapOpen,10]},
    signals:{ETHUSDT:{risk:0.5}},allowEntry:true});
  assert.deepEqual(decisions,[{symbol:'ETHUSDT',allowed:false,reasons:['PENDING_PROTECTIVE_EXIT']}]);
  const state=engine.snapshot();
  assert.deepEqual(state.positions,[]);
  assert.equal(state.journal[0].reason,'STOP_GAP');
  assert.equal(state.journal[0].exitPrice,gapOpen*(1-slippage));
  const later=next+60000;
  const retry=engine.step({time:later,bars:bars(later),signals:{ETHUSDT:{risk:3}},allowEntry:true});
  assert.deepEqual(retry,[{symbol:'ETHUSDT',allowed:true,reasons:[]}]);
});

test('portfolio loss limits reset independently and preserve protective stops',()=>{
  const settings={...config,dailyLoss:0.002,weeklyLoss:0.002};
  const start=Date.UTC(2026,10,24,23,50); // Tuesday, UTC.
  const engine=createPortfolioPaper(settings);
  engine.step({time:start,bars:bars(start),signals:{BTCUSDT:{risk:5}},allowEntry:true});
  const next=start+300000;
  const decisions=engine.step({time:next,bars:{...bars(next),BTCUSDT:[next,97,98,94,96,10]},
    signals:{ETHUSDT:{risk:5}},allowEntry:true});
  assert.deepEqual(decisions,[{symbol:'ETHUSDT',allowed:false,reasons:['ENTRY_BLOCKED','DAILY_LOSS_LIMIT','WEEKLY_LOSS_LIMIT']}]);
  assert.equal(engine.snapshot().journal[0].reason,'STOP');
  assert.equal(engine.snapshot().journal[0].exitPrice,95);

  const restored=createPortfolioPaper(settings,JSON.parse(JSON.stringify(engine.save())));
  assert.equal(restored.snapshot().dailyHalted,true);
  assert.equal(restored.snapshot().weeklyHalted,true);
  const wednesday=next+300000;
  const overnight=restored.step({time:wednesday,bars:bars(wednesday),signals:{ETHUSDT:{risk:5}},allowEntry:true});
  assert.deepEqual(overnight,[{symbol:'ETHUSDT',allowed:false,reasons:['ENTRY_BLOCKED','WEEKLY_LOSS_LIMIT']}]);
  assert.equal(restored.snapshot().dailyHalted,false);
  assert.equal(restored.snapshot().weeklyHalted,true);
  assert.equal(restored.save().dayStart,restored.snapshot().equity);
  assert.equal(restored.save().weekStart,10000);

  const monday=Date.UTC(2026,10,30);
  const retry=restored.step({time:monday,bars:bars(monday),signals:{ETHUSDT:{risk:5}},allowEntry:true});
  assert.deepEqual(retry,[{symbol:'ETHUSDT',allowed:true,reasons:[]}]);
  assert.equal(restored.snapshot().dailyHalted,false);
  assert.equal(restored.snapshot().weeklyHalted,false);
});


test('JSON checkpoint restores positions, risk limits and deterministic continuation',()=>{
  const engine=createPortfolioPaper(config);
  engine.step({time,bars:bars(time),signals,correlations:correlations(time),allowEntry:true});
  engine.setKillSwitch(true);
  const saved=JSON.parse(JSON.stringify(engine.save()));
  const restored=createPortfolioPaper(config,saved);
  assert.deepEqual(restored.snapshot(),engine.snapshot());
  const next=time+60000;
  const batch={time:next,bars:{BTCUSDT:[next,90,91,89,90,10],ETHUSDT:bars(next).ETHUSDT},signals,allowEntry:true};
  assert.deepEqual(restored.step(batch),engine.step(batch));
  assert.deepEqual(restored.save(),engine.save());
  const again=createPortfolioPaper(config,JSON.parse(JSON.stringify(restored.save())));
  assert.deepEqual(again.snapshot(),restored.snapshot());
  assert.equal(again.snapshot().journal.length,1);
  assert.equal(again.snapshot().killSwitch,true);
  assert.throws(()=>again.step(batch),RangeError);
});

test('checkpoint corruption or changed execution settings fail closed',()=>{
  const engine=createPortfolioPaper(config);
  engine.step({time,bars:bars(time),signals,correlations:correlations(time),allowEntry:true});
  const original=engine.save();
  for(const corrupt of [
    s=>s.version=2,
    s=>s.cash+=100,
    s=>s.positions.push({...s.positions[0]}),
    s=>s.positions[0].cost+=10,
    s=>s.positions[0].stop=s.positions[0].entry,
    s=>s.positions[0].entryTime=s.lastTime+1,
    s=>s.killSwitch='false',
    s=>s.peak=1,
    s=>s.dayStart=-1
  ]){
    const state=structuredClone(original);
    corrupt(state);
    assert.throws(()=>createPortfolioPaper(config,state),RangeError);
  }
  assert.throws(()=>createPortfolioPaper({...config,fee:0.001},original),RangeError);
  assert.deepEqual(engine.save(),original);
});

test('saved and restored records do not alias the running portfolio',()=>{
  const engine=createPortfolioPaper(config);
  engine.step({time,bars:bars(time),signals,correlations:correlations(time),allowEntry:true});
  const saved=engine.save(),restored=createPortfolioPaper(config,saved),before=restored.snapshot();
  saved.positions[0].qty=999;
  saved.cash=0;
  assert.deepEqual(restored.snapshot(),before);
  assert.deepEqual(engine.snapshot(),before);
});
