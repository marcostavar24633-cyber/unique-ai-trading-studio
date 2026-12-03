import {createPumpFundingSource} from '../trading/pump-funding-source.mjs';
import {createPumpSupervisor} from '../trading/pump-paper-supervisor.mjs';
import {createPumpQuoteProvider} from '../trading/pump-quotes.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
const path=process.env.PUMP_STATE_PATH;
if(!path||process.env.PAPER_ONLY!=='1')throw new Error('Set PUMP_STATE_PATH and PAPER_ONLY=1');
const initial={wallet:1000,positions:[],journal:[],lastTime:0,mode:'paper-only'};
const getQuotes=createPumpQuoteProvider();
const getFunding=process.env.PUMP_FUNDING==='1'?createPumpFundingSource():undefined;
const supervisor=createPumpSupervisor({path,initial,getQuotes,getFunding});
let stopping=false;
process.on('SIGINT',()=>{stopping=true;});
process.on('SIGTERM',()=>{stopping=true;});
while(!stopping){
 supervisor.discover();
 try{
  const state=await supervisor.tick();
  console.log(JSON.stringify({time:new Date().toISOString(),mode:state.mode,wallet:state.wallet,
   positions:state.positions.length,events:state.journal.length,halted:state.halted,scanError:state.scanError??null,fundingEnabled:!!getFunding,fundingError:state.fundingError??null,equityMaxDrawdown:state.equityMaxDrawdown??null}));
  if(state.halted){process.exitCode=2;break;}
 }catch(error){
  console.error(JSON.stringify({time:new Date().toISOString(),error:String(error.message??error)}));
  if(error.code==='EEXIST'||/checkpoint/i.test(String(error.message))){process.exitCode=1;break;}
 }
 if(!stopping)await sleep(10000);
}
