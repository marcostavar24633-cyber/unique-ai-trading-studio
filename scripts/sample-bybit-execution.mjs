import {setTimeout as wait} from 'node:timers/promises';
import {request} from '../trading/bybit-pump-data.mjs';

const [roundsArg='6',...symbols]=process.argv.slice(2);
const rounds=Number(roundsArg);
if(!Number.isInteger(rounds)||rounds<1||rounds>360||!symbols.length||symbols.length>25||
    new Set(symbols).size!==symbols.length||symbols.some(symbol=>!/^[A-Z0-9]+USDT$/.test(symbol))){
  throw Error('Usage: node scripts/sample-bybit-execution.mjs <rounds> <SYMBOL> [...]');
}
const samples=[],errors=[];
for(let round=0;round<rounds;round++){
  await Promise.all(symbols.map(async symbol=>{
    try{
      const book=await request('orderbook',{symbol,limit:1});
      const [bid,bidSize]=(book.b?.[0]??[]).map(Number);
      const [ask,askSize]=(book.a?.[0]??[]).map(Number);
      if(book.s!==symbol||!Number.isSafeInteger(book.ts)||
          ![bid,ask,bidSize,askSize].every(value=>Number.isFinite(value)&&value>0)||ask<bid){
        throw Error('Invalid orderbook snapshot');
      }
      samples.push({symbol,time:book.ts,bid,ask,bidNotional:bid*bidSize,askNotional:ask*askSize,
        spreadBps:10000*(ask-bid)/((bid+ask)/2)});
    }catch(error){
      errors.push({symbol,round,reason:error.message});
    }
  }));
  if(round+1<rounds)await wait(10000);
}
if(errors.length)console.error(JSON.stringify(errors));
if(!samples.length)throw Error('No valid orderbook snapshots');
samples.sort((a,b)=>a.time-b.time||a.symbol.localeCompare(b.symbol));
console.log(JSON.stringify(samples,null,2));
