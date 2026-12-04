import {createPumpScanner} from './pump-scanner.mjs';
import {planPumpEntries} from './pump-portfolio-gate.mjs';

export async function runPumpCycle(account,{scanner=createPumpScanner(),clock=Date.now,
 batchSize=30,concurrency=3,options={},risk={}}={}){
 const duration=300000,cutoff=Math.floor(clock()/duration)*duration;
 if(!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>100) throw new RangeError('Invalid batch size');
 const universe=await scanner.universe();
 if(!universe.length||new Set(universe).size!==universe.length) throw new Error('Invalid universe');
 const signals=[],errors=[],seen=new Set();
 let offset=0;
 while(offset<universe.length){
  const batch=await scanner.scan({cutoff,offset,limit:batchSize,concurrency,options});
  const expected=Math.min(batchSize,universe.length-offset);
  if(batch.cutoff!==cutoff||batch.total!==universe.length||batch.attempted!==expected||
   batch.nextOffset!==(offset+expected<universe.length?offset+expected:null))
   throw new Error('Universe or pagination changed');
  for(const item of [...batch.signals,...batch.errors]){
   if(!universe.slice(offset,offset+expected).includes(item.symbol)||seen.has(item.symbol))
    throw new Error('Unexpected or duplicate scan result');
   seen.add(item.symbol);
  }
  signals.push(...batch.signals);errors.push(...batch.errors);
  offset+=expected;
 }
 const finalUniverse=await scanner.universe();
 if(JSON.stringify(finalUniverse)!==JSON.stringify(universe)) throw new Error('Universe changed during scan');
 signals.sort((a,b)=>b.pumpPct-a.pumpPct||a.symbol.localeCompare(b.symbol));
 const scan={cutoff,total:universe.length,attempted:offset,signals,errors,nextOffset:null};
 const now=clock();
 const plan=planPumpEntries(scan,account,{...risk,now});
 return {mode:'research-only',scan,plan,completedAt:now};
}
