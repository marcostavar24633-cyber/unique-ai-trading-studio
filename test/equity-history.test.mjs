import test from 'node:test';
import assert from 'node:assert/strict';
import {createEquityHistory} from '../trading/equity-history.mjs';
import {createPortfolioPaper} from '../trading/portfolio-paper.mjs';
const point=(lastTime,equity,cash=equity)=>({lastTime,equity,cash});
test('empty history starts at initial balance without invented observations',()=>{
  const history=createEquityHistory({initialBalance:5000});
  assert.deepEqual(history.series(),[]);
  assert.equal(history.summary().equity,5000);
  assert.equal(history.summary().maxDrawdown,0);
  assert.equal(history.summary().lastTime,null);
});
test('return and drawdown use initial capital and running peak respectively',()=>{
  const history=createEquityHistory();
  history.record(point(1,12000));
  history.record(point(2,9000));
  history.record(point(3,11000));
  const result=history.summary();
  assert.equal(result.netProfit,1000);
  assert.equal(result.returnFraction,0.1);
  assert.equal(result.maxDrawdown,0.25);
  assert.equal(result.currentDrawdown,1000/12000);
  assert.equal(result.peak,12000);
});
test('bounded retention preserves lifetime peak and drawdown',()=>{
  const history=createEquityHistory({maxPoints:2});
  [12000,6000,9000,10000].forEach((v,i)=>history.record(point(i+1,v)));
  assert.deepEqual(history.series().map(p=>p.time),[3,4]);
  const result=history.summary();
  assert.equal(result.observations,4);
  assert.equal(result.truncated,true);
  assert.equal(result.peak,12000);
  assert.equal(result.maxDrawdown,0.5);
});
test('invalid and duplicate observations leave history unchanged',()=>{
  const history=createEquityHistory();
  history.record(point(10,10000));
  const before=history.series();
  for(const p of [point(10,9000),point(9,9000),point(11,NaN),point(11,-1),point(11,9000,10000),point(11,9000,-1),null])
    assert.throws(()=>history.record(p),RangeError);
  assert.deepEqual(history.series(),before);
  const copy=history.series();copy[0].equity=1;
  assert.deepEqual(history.series(),before);
});
test('portfolio closing snapshots produce realized loss observations',()=>{
  const engine=createPortfolioPaper({fee:0,slippage:0});
  const history=createEquityHistory();
  const time=1700000000000;
  engine.step({time,bars:{BTCUSDT:[time,100,101,99,100,10]},signals:{BTCUSDT:{risk:5}},allowEntry:true});
  history.record(engine.snapshot());
  const next=time+60000;
  engine.step({time:next,bars:{BTCUSDT:[next,90,91,89,90,10]}});
  history.record(engine.snapshot());
  assert.equal(history.summary().netProfit,-100);
  assert.equal(history.summary().maxDrawdown,0.01);
  assert.equal(history.summary().equity,engine.snapshot().equity);
});

test('JSON history checkpoint preserves retained and lifetime metrics',()=>{
  for(const maxPoints of [2,10]){
    const options={maxPoints},history=createEquityHistory(options);
    [12000,6000,9000,10000].forEach((v,i)=>history.record(point(i+1,v)));
    const restored=createEquityHistory(options,JSON.parse(JSON.stringify(history.save())));
    assert.deepEqual(restored.summary(),history.summary());
    assert.deepEqual(restored.series(),history.series());
    restored.record(point(5,13000));history.record(point(5,13000));
    assert.deepEqual(restored.save(),history.save());
    assert.equal(restored.summary().maxDrawdown,0.5);
  }
});
test('invalid history checkpoints fail closed',()=>{
  const history=createEquityHistory();
  history.record(point(1,12000));history.record(point(2,9000));
  for(const corrupt of [
    s=>s.version=2,s=>s.count=3,s=>s.peak=10000,
    s=>s.maxDrawdown=0,s=>s.points[1].time=1,
    s=>s.points[1].cash=10000,s=>s.points[1].returnFraction=0,
    s=>s.points[1].drawdown=0.1
  ]){
    const state=history.save();corrupt(state);
    assert.throws(()=>createEquityHistory({},state),RangeError);
  }
  assert.throws(()=>createEquityHistory({initialBalance:5000},history.save()),RangeError);
});
test('empty and detached history checkpoints round trip',()=>{
  const history=createEquityHistory();
  assert.deepEqual(createEquityHistory({},history.save()).summary(),history.summary());
  history.record(point(1,10000));
  const saved=history.save(),restored=createEquityHistory({},saved);
  saved.points[0].equity=0;
  assert.deepEqual(restored.summary(),history.summary());
  assert.throws(()=>restored.record(point(1,10000)),RangeError);
});
