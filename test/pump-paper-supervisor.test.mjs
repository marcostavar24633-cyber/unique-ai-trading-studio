import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPumpSupervisor} from '../trading/pump-paper-supervisor.mjs';
test('pending discovery does not block target exit',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'pump-supervisor-'));
 let release;
 const wait=new Promise(resolve=>{release=resolve;});
 const scanner={universe:async()=>{await wait;return ['BTCUSDT'];},scan:async({cutoff})=>({cutoff,total:1,attempted:1,nextOffset:null,signals:[],errors:[]})};
 let now=1800000;
 const initial={wallet:999,positions:[{symbol:'BTCUSDT',side:'long',entry:100,mark:100,qty:5,high:100,entryFee:1}],journal:[],lastTime:0,mode:'paper-only'};
 const supervisor=createPumpSupervisor({path:join(dir,'state.json'),initial,scanner,clock:()=>now++,getQuotes:async()=>({BTCUSDT:{price:105,time:now}})});
 try{
  supervisor.discover();
  const result=await supervisor.tick();
  assert.equal(result.positions.length,0);
  assert.equal(result.journal.at(-1).reason,'target');
 }finally{release();await supervisor.drain();await rm(dir,{recursive:true,force:true});}
});
