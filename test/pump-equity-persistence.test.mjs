import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {withPaperCheckpoint} from '../trading/pump-paper-store.mjs';
import {executePumpPaper} from '../trading/pump-paper-execution.mjs';
test('equity history survives execution and checkpoint reload',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'pump-equity-'));
 try{
  const path=join(dir,'state.json');
  const initial={wallet:1000,positions:[],journal:[],lastTime:0,mode:'paper-only'};
  for(const now of [60000,120000,180000]){
   const state=await withPaperCheckpoint(path,initial,s=>executePumpPaper(s,{accepted:[]},{},{now}));
   assert.equal(state.equityHistory.length,now/60000);
   assert.equal(state.equityPeak,1000);
   assert.equal(state.equityMaxDrawdown,0);
  }
 }finally{await rm(dir,{recursive:true,force:true});}
});
