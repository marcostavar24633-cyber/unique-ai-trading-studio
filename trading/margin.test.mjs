import test from 'node:test';
import assert from 'node:assert/strict';
import { isolatedMargin } from './margin.mjs';
import { createPaper, defaults } from './paper.mjs';

test('short liquidation threshold and funding sensitivity', () => {
  const p={side:'short',entry:100,qty:1,cost:100};
  const m=isolatedMargin(p,100);
  assert.equal(m.equity,100);
  assert.ok(m.liquidationPrice>190 && m.liquidationPrice<200);
  assert.equal(isolatedMargin(p,200).liquidatable,true);
  assert.ok(isolatedMargin({...p,funding:-10},100).liquidationPrice<m.liquidationPrice);
});
test('unleveraged long and negative funding', () => {
  const p={entry:100,qty:1,cost:100};
  assert.equal(isolatedMargin(p,100).liquidationPrice,0);
  assert.equal(isolatedMargin({...p,funding:-10},5).liquidatable,true);
});
test('short gap liquidation preserves isolated free cash', () => {
  const engine=createPaper({...defaults,balance:50,fee:0,slippage:0},undefined,{allowShort:true,futuresMargin:true});
  engine.step([1,100,100,100,100],{side:'short',risk:10});
  const before=engine.snapshot();
  assert.ok(before.usedMargin>0);
  engine.step([2,250,250,250,250]);
  const after=engine.snapshot();
  assert.equal(after.position,null);
  assert.equal(after.cash,before.freeMargin);
  assert.match(engine.journal()[0].reason,/Ликвидация/);
});
test('invalid margin input rejected', () => {
  assert.throws(()=>isolatedMargin({entry:100,qty:1,cost:100},0),RangeError);
});
