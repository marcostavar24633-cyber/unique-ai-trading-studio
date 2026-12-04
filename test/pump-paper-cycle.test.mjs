import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runPersistentPumpCycle} from '../trading/pump-paper-cycle.mjs';
test('scan, virtual entry, restart and target exit',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'pump-cycle-')),path=join(dir,'state.json');
 const initial={wallet:1000,positions:[],journal:[],lastTime:0,mode:'paper-only'};
 let now=1800000,price=100;
 const clock=()=>now++;
 const getQuotes=async symbols=>Object.fromEntries(symbols.map(s=>[s,{price,time:now}]));
 const scanner={universe:async()=>['BTCUSDT'],scan:async({cutoff})=>({
 cutoff,total:1,attempted:1,nextOffset:null,errors:[],
 signals:[{symbol:'BTCUSDT',side:'long',signalTime:cutoff,referencePrice:100,pumpPct:12}]
 })};
 try{
  const a=await runPersistentPumpCycle(path,initial,{getQuotes,clock,scanner});
  assert.equal(a.positions.length,1);
  assert.equal(a.journal[0].type,'entry');
  price=105;now+=10000;
  const b=await runPersistentPumpCycle(path,initial,{getQuotes,clock,scanEnabled:false});
  assert.equal(b.positions.length,0);
  assert.equal(b.journal.at(-1).reason,'target');
  assert.ok(b.wallet>1000);
 }finally{await rm(dir,{recursive:true,force:true});}
});
