import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,stat,writeFile,readFile,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openPortfolioStore} from '../trading/portfolio-store.mjs';
import {createPortfolioPaper} from '../trading/portfolio-paper.mjs';

const config={fee:0,slippage:0},time=1700000000000;
const linux={skip:process.platform!=='linux'};
async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'portfolio-store-'));
  const stores=[];
  t.after(async()=>{for(const store of stores)await store.close();await rm(dir,{recursive:true,force:true});});
  const path=join(dir,'state.json');
  return {path,async open(){const store=await openPortfolioStore(path,config);stores.push(store);return store;}};
}
function advance(engine,t){
  engine.step({time:t,bars:{BTCUSDT:[t,100,101,99,100,10]},signals:{BTCUSDT:{risk:5}},allowEntry:true});
}
test('portfolio state survives store close and reopen with private file permissions',linux,async t=>{
  const f=await fixture(t),store=await f.open();
  assert.equal(await store.load(),null);
  const engine=createPortfolioPaper(config);
  advance(engine,time);
  await store.save(engine.save());
  assert.equal((await stat(f.path)).mode&0o777,0o600);
  await store.close();
  const restarted=await f.open();
  assert.deepEqual(await restarted.load(),engine.save());
  const restored=createPortfolioPaper(config,await restarted.load());
  assert.deepEqual(restored.snapshot(),engine.snapshot());
});
test('exclusive lock prevents competing writers and is released on close',linux,async t=>{
  const f=await fixture(t),store=await f.open();
  await assert.rejects(f.open(),/already locked/);
  await store.close();
  const next=await f.open();
  assert.equal(await next.load(),null);
  await assert.rejects(store.load(),/closed/);
});
test('older or conflicting checkpoints cannot overwrite current state',linux,async t=>{
  const f=await fixture(t),store=await f.open(),engine=createPortfolioPaper(config);
  const initial=engine.save();
  advance(engine,time);
  const current=engine.save();
  await store.save(current);
  const {ino}=await stat(f.path);
  await store.save(structuredClone(current));
  assert.equal((await stat(f.path)).ino,ino);
  await assert.rejects(store.save(initial),/regression/);
  const different=createPortfolioPaper(config);
  different.step({time,bars:{BTCUSDT:[time,100,101,99,100,10]}});
  await assert.rejects(store.save(different.save()),/Conflicting/);
  assert.deepEqual(await store.load(),current);
  engine.setKillSwitch(true);
  await store.save(engine.save());
  assert.equal((await store.load()).killSwitch,true);
  assert.notEqual((await stat(f.path)).ino,ino);
});
test('corrupt state is rejected without silent reset or overwrite',linux,async t=>{
  const f=await fixture(t),store=await f.open();
  await writeFile(f.path,'{broken');
  await assert.rejects(store.load(),SyntaxError);
  await assert.rejects(store.save(createPortfolioPaper(config).save()),SyntaxError);
  assert.equal(await readFile(f.path,'utf8'),'{broken');
});
test('symbolic link state paths are not followed',linux,async t=>{
  const f=await fixture(t),store=await f.open();
  const other=f.path+'.other';
  await writeFile(other,'untouched');
  await symlink(other,f.path);
  await assert.rejects(store.load());
  await assert.rejects(store.save(createPortfolioPaper(config).save()));
  assert.equal(await readFile(other,'utf8'),'untouched');
});
