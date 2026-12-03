import {runPersistentPumpCycle} from '../trading/pump-paper-cycle.mjs';
import {createPumpQuoteProvider} from '../trading/pump-quotes.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
const path=process.env.PUMP_STATE_PATH;
if(!path||process.env.PAPER_ONLY!=='1')throw new Error('Set PUMP_STATE_PATH and PAPER_ONLY=1');
const initial={wallet:1000,positions:[],journal:[],lastTime:0,mode:'paper-only'};
const getQuotes=createPumpQuoteProvider();
let stopping=false,lastScan=-1;
process.on('SIGINT',()=>{stopping=true;});
process.on('SIGTERM',()=>{stopping=true;});
while(!stopping){
 const bucket=Math.floor(Date.now()/300000),scanEnabled=bucket!==lastScan;
 if(scanEnabled)lastScan=bucket;
 try{
  const state=await runPersistentPumpCycle(path,initial,{getQuotes,scanEnabled});
  console.log(JSON.stringify({time:new Date().toISOString(),mode:state.mode,wallet:state.wallet,
   positions:state.positions.length,events:state.journal.length,halted:state.halted,scanError:state.scanError??null}));
  if(state.halted){process.exitCode=2;break;}
 }catch(error){
  console.error(JSON.stringify({time:new Date().toISOString(),error:String(error.message??error)}));
  if(error.code==='EEXIST'||/checkpoint/i.test(String(error.message))){process.exitCode=1;break;}
 }
 if(!stopping)await sleep(10000);
}
