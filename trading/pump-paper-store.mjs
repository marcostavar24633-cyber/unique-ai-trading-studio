import {recordPumpEquity} from './pump-equity.mjs';
import {readFile,open,rename,unlink} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
const digest=s=>createHash('sha256').update(s).digest('hex');
function validate(s){
 if(!s||!Number.isFinite(s.wallet)||!Array.isArray(s.positions)||!Array.isArray(s.journal)||
 (s.wallet<0&&!s.halted)||!Number.isSafeInteger(s.lastTime)||s.mode!=='paper-only')
 throw new Error('Invalid paper checkpoint');
 return s;
}
export async function withPaperCheckpoint(path,initial,cycle){
 const lock=await open(path+'.lock','wx',0o600);
 let temp;
 try{
  let state;
  try{
   const envelope=JSON.parse(await readFile(path,'utf8'));
   if(envelope.version!==1||typeof envelope.payload!=='string'||digest(envelope.payload)!==envelope.sha256)
    throw new Error('Corrupt paper checkpoint');
   state=validate(JSON.parse(envelope.payload));
  }catch(e){if(e.code!=='ENOENT')throw e;state=validate(structuredClone(initial));}
  const next=validate(recordPumpEquity(validate(await cycle(structuredClone(state)))));
  if(next.lastTime<=state.lastTime||(state.halted&&!next.halted))throw new Error('Checkpoint regression');
  const payload=JSON.stringify(next);
  temp=path+'.'+randomUUID()+'.tmp';
  const file=await open(temp,'wx',0o600);
  try{await file.writeFile(JSON.stringify({version:1,payload,sha256:digest(payload)}));await file.sync();}
  finally{await file.close();}
  await rename(temp,path);temp=undefined;
  return next;
 }finally{
  try{if(temp)await unlink(temp).catch(()=>{});}
  finally{await lock.close();await unlink(path+'.lock');}
 }
}
