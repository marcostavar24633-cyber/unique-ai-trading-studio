import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {H4} from '../trading/spot-h4-paper.mjs';

const cli=fileURLToPath(new URL('../scripts/replay-spot-h4.mjs',import.meta.url));
test('spot replay processes a batch and fills only after the signal candle has closed',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'replay-spot-h4-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const start=Date.UTC(2026,1,1);
  const rows=Array.from({length:1002},(_,i)=>[start+(i-1000)*H4,100,100,100,100,0,0]);
  rows[1000]=[start,100,120,100,120,0,0];
  rows[1001][1]=200;
  for(const symbol of ['BTCUSDT','SOLUSDT'])await writeFile(join(dir,symbol+'.json'),JSON.stringify(rows));
  const iso=t=>new Date(t).toISOString();
  const result=spawnSync(process.execPath,[cli,dir,iso(start),iso(start+H4),iso(start),iso(start+2*H4)],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const [before,after]=JSON.parse(result.stdout);
  assert.equal(before.position,null);
  assert.equal(before.equity,50);
  assert.equal(after.position.symbol,'BTCUSDT');
  assert.equal(after.position.time,start+H4);
  assert.ok(Math.abs(after.position.price-200.10)<1e-10);
  assert.equal(after.closedTrades,0);

  const missing=spawnSync(process.execPath,[cli,dir,iso(start),iso(start+H4),iso(start),iso(start+3*H4)],{encoding:'utf8'});
  assert.equal(missing.status,1);
  assert.equal(missing.stdout,'');
  assert.match(missing.stderr,/Missing H4 for BTCUSDT/);
});
