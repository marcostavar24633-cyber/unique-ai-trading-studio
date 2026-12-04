import {withPaperCheckpoint} from './pump-paper-store.mjs';
import {runPumpCycle} from './pump-pipeline.mjs';
import {executePumpPaper} from './pump-paper-execution.mjs';

// One serialized virtual cycle. Quote provider must supply fresh market observations.
export async function runPersistentPumpCycle(path,initial,{getQuotes,clock=Date.now,scanner,scanEnabled=true}={}){
 if(typeof getQuotes!=='function')throw new TypeError('Quote provider required');
 return withPaperCheckpoint(path,initial,async state=>{
  const symbols=state.positions.map(p=>p.symbol);
  const existingQuotes=symbols.length?await getQuotes(symbols):{};
  const managed=executePumpPaper(state,{accepted:[]},existingQuotes,{now:clock()});
  if(managed.halted||!scanEnabled)return managed;
  let result;
  try{
   result=await runPumpCycle({wallet:managed.wallet,positions:managed.positions},{clock,scanner});
  }catch(error){
   return {...managed,scanError:String(error.message??error)};
  }
  if(!result.plan.accepted.length)return {...managed,scanError:result.scan.errors.length?'Incomplete scan':null};
  try{
   const requested=[...new Set([...managed.positions.map(p=>p.symbol),...result.plan.accepted.map(p=>p.symbol)])];
   const quotes=await getQuotes(requested);
   const now=clock();
   if(now<=managed.lastTime)return {...managed,scanError:'Non-increasing clock; entry deferred'};
   return {...executePumpPaper(managed,result.plan,quotes,{now}),scanError:null};
  }catch(error){return {...managed,scanError:String(error.message??error)};}
 });
}
