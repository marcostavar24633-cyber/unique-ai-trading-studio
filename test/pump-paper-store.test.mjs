import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {withPaperCheckpoint} from '../trading/pump-paper-store.mjs';
test('checkpoint recovery and fail-closed persistence',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'pump-paper-')),path=join(dir,'state.json');
 const initial={wallet:1000,positions:[],journal:[],lastTime:0,mode:'paper-only'};
 try{
  await withPaperCheckpoint(path,initial,s=>({...s,wallet:900,lastTime:1,halted:true}));
  const next=await withPaperCheckpoint(path,initial,s=>({...s,lastTime:2}));
  assert.equal(next.wallet,900);
  assert.equal(next.halted,true);
  await assert.rejects(withPaperCheckpoint(path,initial,s=>({...s,lastTime:3,halted:false})),/regression/);
  await writeFile(path+'.lock','busy');
  await assert.rejects(withPaperCheckpoint(path,initial,s=>s),{code:'EEXIST'});
  await rm(path+'.lock');
  await writeFile(path,JSON.stringify({version:1,payload:'{}',sha256:'bad'}));
  await assert.rejects(withPaperCheckpoint(path,initial,s=>s),/Corrupt/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
