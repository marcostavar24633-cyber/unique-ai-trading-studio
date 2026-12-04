import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {H4,evaluateSpotH4Signal,advanceSpotH4Paper} from '../trading/spot-h4-paper.mjs';

const [directory,...dates]=process.argv.slice(2);
if(!directory||!dates.length||dates.length%2){
  throw Error('Usage: replay-spot-h4.mjs DATA_DIR START END [START END ...]');
}
const symbols=['BTCUSDT','SOLUSDT'];
const warmup=1000;
const times=dates.map(date=>Date.parse(date));
if(times.some(time=>!Number.isSafeInteger(time)||time<=0||time%H4)){
  throw Error('Each date must be aligned with a UTC H4 boundary');
}
const windows=[];
for(let i=0;i<times.length;i+=2){
  if(times[i]>=times[i+1])throw Error('Replay start must precede end');
  windows.push({start:times[i],end:times[i+1]});
}

const histories=new Map(await Promise.all(symbols.map(async symbol=>{
  const rows=JSON.parse(await readFile(join(directory,symbol+'.json'),'utf8'));
  const byTime=new Map();
  for(const row of rows){
    if(!Array.isArray(row)||!Number.isSafeInteger(row[0])||row[0]%H4||
       ![row[1],row[4]].every(price=>Number.isFinite(price)&&price>0)||byTime.has(row[0])){
      throw Error('Invalid H4 data for '+symbol);
    }
    byTime.set(row[0],row);
  }
  return [symbol,byTime];
})));

for(const {start,end} of windows){
  for(const [symbol,history] of histories){
    for(let time=start-warmup*H4;time<end;time+=H4){
      if(!history.has(time))throw Error('Missing H4 for '+symbol+' at '+new Date(time).toISOString());
    }
  }
}

const results=[];
for(const {start,end} of windows){
  let state={version:1,startedAt:start,cash:50,equity:50,position:null,lastCutoff:0,trades:[],missedCandles:0};
  for(let cutoff=start;cutoff<end;cutoff+=H4){
    const signals=symbols.map(symbol=>{
      const history=histories.get(symbol);
      const closed=Array.from({length:warmup},(_,i)=>history.get(cutoff-(warmup-i)*H4));
      return evaluateSpotH4Signal(symbol,closed,state.lastCutoff||cutoff-H4);
    });
    state=await advanceSpotH4Paper({
      state,cutoff,signals,now:()=>cutoff,
      quote:async symbol=>{
        const open=histories.get(symbol).get(cutoff)[1];
        return {bid:open,ask:open};
      },
    });
  }
  const closed=state.trades.filter(trade=>trade.side==='SELL');
  const weekly=state.weekly.slice(1).map((mark,i)=>{
    const prior=state.weekly[i];
    return {weekEnded:new Date(mark.cutoff),returnPct:100*(mark.equity/prior.equity-1),
      benchmarkReturnPct:100*(mark.benchmarkEquity/prior.benchmarkEquity-1)};
  });
  results.push({start:new Date(start),endExclusive:new Date(end),asOf:new Date(state.lastCutoff),
    cash:state.cash,equity:state.equity,returnPct:100*(state.equity/50-1),
    maxDrawdownPct:state.performance.maxDrawdownPct,benchmarkReturnPct:state.benchmark.returnPct,
    position:state.position,closedTrades:closed.length,profitableTrades:closed.filter(t=>t.pnl>0).length,
    weeksInProfit:weekly.filter(w=>w.returnPct>0).length,completedWeeks:weekly.length,weeklyReturns:weekly});
}
console.log(JSON.stringify(results,null,2));
