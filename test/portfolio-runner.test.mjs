import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openPortfolioRunner} from '../trading/portfolio-runner.mjs';
const config={fee:0,slippage:0},time=1700000000000;
const linux={skip:process.platform!=='linux'};
const batch=(t,p=100)=>({time:t,bars:{BTCUSDT:[t,p,p+1,p-1,p,10]},signals:{BTCUSDT:{risk:5}},allowEntry:true});
async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'portfolio-runner-')),path=join(dir,'session.json'),runners=[];
  t.after(async()=>{for(const runner of runners)await runner.close();await rm(dir,{recursive:true,force:true});});
  return {path,async open(){const runner=await openPortfolioRunner(path,config,{maxPoints:2});runners.push(runner);return runner;}};
}
test('committed portfolio and history survive restart with emergency stop',linux,async t=>{
  const f=await fixture(t),runner=await f.open();
  await runner.step(batch(time));
  await runner.setKillSwitch(true);
  const before=runner.snapshot();
  const persisted=JSON.parse(await readFile(f.path,'utf8'));
  assert.equal(persisted.portfolio.lastTime,time);
  assert.equal(persisted.history.count,1);
  assert.equal(persisted.portfolio.killSwitch,true);
  await runner.close();
  const next=await f.open();
  assert.deepEqual(next.snapshot(),before);
  await next.step(batch(time+60000,90));
  assert.equal(next.snapshot().portfolio.positions.length,0);
  assert.equal(next.snapshot().history.netProfit,-100);
  assert.equal(next.snapshot().history.observations,2);
});
test('concurrent execution and second process lock are rejected',linux,async t=>{
  const f=await fixture(t),runner=await f.open();
  await assert.rejects(f.open(),/already locked/);
  const pending=runner.step(batch(time));
  await assert.rejects(runner.step(batch(time+60000)),/busy/);
  assert.throws(()=>runner.snapshot(),/busy/);
  await pending;
  assert.equal(runner.snapshot().history.observations,1);
});
test('invalid batch requires recovery without changing last durable state',linux,async t=>{
  const f=await fixture(t),runner=await f.open();
  await runner.step(batch(time));
  const before=runner.snapshot();
  await assert.rejects(runner.step(batch(time)),RangeError);
  assert.throws(()=>runner.snapshot(),/requires recovery/);
  await runner.close();
  const next=await f.open();
  assert.deepEqual(next.snapshot(),before);
  await next.step(batch(time+60000));
  assert.equal(next.snapshot().history.observations,2);
});
test('storage failure blocks result publication and refuses corrupt restart',linux,async t=>{
  const f=await fixture(t),runner=await f.open();
  await runner.step(batch(time));
  const good=await readFile(f.path,'utf8');
  await writeFile(f.path,'{broken');
  await assert.rejects(runner.step(batch(time+60000)),SyntaxError);
  assert.throws(()=>runner.snapshot(),/requires recovery/);
  await assert.rejects(runner.setKillSwitch(true),/requires recovery/);
  assert.equal(await readFile(f.path,'utf8'),'{broken');
  await runner.close();
  await assert.rejects(f.open(),SyntaxError);
  await writeFile(f.path,good);
  const restored=await f.open();
  assert.equal(restored.snapshot().portfolio.lastTime,time);
});
