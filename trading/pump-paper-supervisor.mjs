import {runPumpCycle} from './pump-pipeline.mjs';
import {withPaperCheckpoint} from './pump-paper-store.mjs';
import {executePumpPaper} from './pump-paper-execution.mjs';
import {planPumpEntries} from './pump-portfolio-gate.mjs';

// Discovery never holds the account lock. Re-evaluate risk against current marks.
export function createPumpSupervisor({path,initial,getQuotes,clock=Date.now,scanner}){
 let pending=null,ready=null,lastBucket=-1;
 function discover(){
  const bucket=Math.floor(clock()/300000);
  if(pending||bucket===lastBucket)return;
  lastBucket=bucket;
  pending=runPumpCycle({wallet:1000,positions:[]},{clock,scanner})
   .then(result=>{ready={scan:result.scan};},error=>{ready={error:String(error.message??error)};})
   .finally(()=>{pending=null;});
 }
 async function tick(batch){
  const result=await withPaperCheckpoint(path,initial,async state=>{
   const symbols=[...new Set([...state.positions.map(p=>p.symbol),...(batch?.scan?.signals??[]).map(s=>s.symbol)])];
   // Existing positions are always managed even if candidate quotes fail.
   const existing=state.positions.map(p=>p.symbol);
   const marks=existing.length?await getQuotes(existing):{};
   const managed={...executePumpPaper(state,{accepted:[]},marks,{now:clock()}),scanError:state.scanError??null};
   if(!batch||managed.halted)return managed;
   if(batch.error)return {...managed,scanError:batch.error};
   try{
    const quotes=symbols.length?await getQuotes(symbols):{};
    const now=clock();
    if(now<=managed.lastTime)return managed;
    const scan={...batch.scan,signals:batch.scan.signals.map(s=>({...s,referencePrice:quotes[s.symbol].price}))};
    const positions=managed.positions.map(p=>({...p,mark:quotes[p.symbol].price}));
    const plan=planPumpEntries(scan,{wallet:managed.wallet,positions},{now});
    return {...executePumpPaper(managed,plan,quotes,{now}),scanError:scan.errors.length?'Incomplete scan':null};
   }catch(error){return {...managed,scanError:String(error.message??error)};}
  });
  // Only consume the batch observed before this tick, not one arriving during it.
  return result;
 }
 return {discover,async tick(){
  const observed=ready;
  const result=await tick(observed);
  if(ready===observed)ready=null;
  return result;
 },async drain(){await pending;}};
}
