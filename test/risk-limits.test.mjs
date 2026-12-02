import test from 'node:test';
import assert from 'node:assert/strict';
import { createPaper, defaults } from '../trading/paper.mjs';

const settings = { ...defaults, fee: 0, slippage: 0, risk: .02, drawdown: .5 };
const monday = Date.UTC(2026, 10, 30);
const day = 86400000;
const signal = { risk: 5 };
const stop = time => [time, 100, 101, 94, 98, 1];
const quiet = time => [time, 100, 101, 99, 100, 1];

test('daily loss resets at UTC midnight, weekly loss only at Monday midnight', () => {
  const engine = createPaper(settings);
  engine.step(stop(monday), signal);
  assert.equal(engine.snapshot().dailyHalted, true);
  assert.equal(engine.canEnter(monday + day - 1), false);
  assert.equal(engine.canEnter(monday + day), true);
  engine.step(stop(monday + 1), signal);
  assert.equal(engine.snapshot().trades, 1);
  engine.step(stop(monday + day), signal);
  assert.equal(engine.snapshot().weeklyHalted, true);
  const restored = createPaper(settings, JSON.parse(JSON.stringify(engine.save())));
  assert.equal(restored.canEnter(monday + 7 * day - 1), false);
  assert.equal(restored.canEnter(monday + 7 * day), true);
  restored.step(quiet(monday + 7 * day), signal);
  assert.ok(restored.snapshot().position);
  assert.equal(restored.snapshot().weeklyHalted, false);
});

test('overnight opening gap counts against the new day', () => {
  const engine = createPaper(settings);
  engine.step(quiet(monday), signal);
  engine.step([monday + day, 90, 92, 85, 89, 1], null);
  assert.ok(Math.abs(engine.snapshot().dailyLoss - .04) < 1e-10);
  assert.equal(engine.snapshot().dailyHalted, true);
});

test('manual stop survives restore and allows protective exits', () => {
  const engine = createPaper(settings);
  engine.step(quiet(monday), signal);
  engine.setKillSwitch(true);
  const restored = createPaper(settings, engine.save());
  restored.step(stop(monday + 1), signal);
  assert.equal(restored.snapshot().trades, 1);
  restored.step(quiet(monday + 7 * day), signal);
  assert.equal(restored.snapshot().position, null);
  assert.equal(restored.snapshot().killSwitch, true);
  restored.setKillSwitch(false);
  restored.step(quiet(monday + 7 * day + 1), signal);
  assert.ok(restored.snapshot().position);
});

test('older sessions begin measuring period losses at their restored equity', () => {
  const engine = createPaper(settings);
  engine.step(stop(monday), signal);
  const legacy = engine.save();
  delete legacy.limits;
  const { dailyLoss, weeklyLoss, ...oldConfig } = settings;
  const restored = createPaper(oldConfig, legacy);
  assert.equal(restored.snapshot().equity, 9800);
  assert.equal(restored.snapshot().dailyLoss, 0);
  assert.equal(restored.snapshot().weeklyLoss, 0);
  assert.throws(() => createPaper(settings, { ...legacy, limits: {} }), RangeError);
  assert.throws(() => createPaper({ ...settings, dailyLoss: 0 }), RangeError);
});

test('position sizing rejects invalid and overflowing inputs', async () => {
  const { sizeLong, validateConfig } = await import('../trading/risk.mjs');
  assert.throws(() => validateConfig({...settings, fee:'0'}), RangeError);
  for (const args of [[100,100,NaN],[Infinity,100,5],[100,100,-5],[100,Number.MAX_VALUE,Number.MAX_VALUE/2]]) {
    assert.equal(sizeLong(...args,settings),null);
  }
  assert.equal(sizeLong(100,100,5,{...settings,risk:Infinity}),null);
  const position=sizeLong(100,100,5,settings);
  assert.ok(position && Number.isFinite(position.cost));
  assert.ok(position.cost <= 100 * settings.exposure + 1e-10);
});
