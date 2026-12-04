import {mkdir, readdir, readFile, rename, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {candles, pumpFundingHistory} from '../trading/bybit-pump-data.mjs';
import {DAY, HOUR, detectImpulses} from '../trading/pump-pullback.mjs';
import {manualPumpExit} from '../trading/manual-replay.mjs';
import {createPaper, defaults} from '../trading/paper.mjs';

const [hourlyDirectory, cacheDirectory] = process.argv.slice(2);
if (!hourlyDirectory || !cacheDirectory) {
  throw Error('Usage: node scripts/research-manual-pump-exits.mjs <hourly-directory> <minute-cache>');
}
const read = async file => JSON.parse(await readFile(file, 'utf8'));
const manifest = await read(join(hourlyDirectory, 'manifest.json'));
const start = Math.ceil(manifest.start / DAY) * DAY;
const end = Math.floor(manifest.end / DAY) * DAY;
const split = start + Math.floor((end-start)/DAY*2/3)*DAY;
const minute = 60000;
const account = {...defaults, balance:50, risk:.01};
const offers = new Map();
let instruments = 0;
for (const name of (await readdir(hourlyDirectory)).sort()) {
  if (!name.endsWith('USDT.json')) continue;
  const {instrument, rows} = await read(join(hourlyDirectory, name));
  if (instrument.contractType !== 'LinearPerpetual' || !['','innovation'].includes(instrument.symbolType??'') || instrument.underlyingTicker) continue;
  instruments++;
  for (const event of detectImpulses(rows, start)) {
    const day = Math.floor(event.time / DAY) * DAY;
    if (day >= end || event.time-day < HOUR || event.time-day > 18*HOUR) continue;
    const candidate = {...event, day, symbol:instrument.symbol};
    const previous = offers.get(day);
    if (!previous || candidate.time < previous.time ||
        (candidate.time === previous.time && candidate.turnover > previous.turnover)) {
      offers.set(day, candidate);
    }
  }
}

await mkdir(cacheDirectory, {recursive:true});
const candidates = [...offers.values()].sort((a,b)=>a.day-b.day);
const entries = [], skipped = [];
let next = 0;
await Promise.all(Array.from({length:6}, async ()=>{
  while (next < candidates.length) {
    const candidate = candidates[next++];
    const {day, time, symbol} = candidate;
    const to = day + DAY;
    const path = join(cacheDirectory, symbol+'-'+time+'.json');
    try {
      let history;
      try {
        history = await read(path);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        const [bars, rates] = await Promise.all([
          candles('kline', symbol, 1, time, to),
          pumpFundingHistory(symbol, time, to),
        ]);
        if (bars.length !== (to-time)/minute || bars.some((bar,i)=>bar[0] !== time+i*minute)) {
          throw Error('incomplete minute candles');
        }
        const funding = [];
        for (const [at,rate] of rates) {
          const [mark] = await candles('mark-price-kline',symbol,1,at,at+minute);
          if (!mark || mark[0] !== at) throw Error('missing funding mark price');
          funding.push({time:at,rate,markPrice:mark[1]});
        }
        history = {bars,funding};
        const temporary = path+'.'+process.pid+'.tmp';
        await writeFile(temporary, JSON.stringify(history));
        await rename(temporary,path);
      }
      const {bars,funding} = history;
      if (bars.length !== (to-time)/minute || bars.some((bar,i)=>bar[0] !== time+i*minute)) {
        throw Error('incomplete minute candles');
      }
      const signal = bars.slice(0,60).findIndex((bar,i)=>
        i>0 && bar[4]>bar[1] && bar[4]>bars[i-1][2]);
      if (signal<0) {
        skipped.push({day,symbol,reason:'no minute confirmation'});
        continue;
      }
      entries.push({...candidate, bars:bars.slice(signal+1), funding:new Map(funding.map(event=>[event.time,event]))});
    } catch (error) {
      skipped.push({day,symbol,reason:error.message});
    }
  }
}));
entries.sort((a,b)=>a.day-b.day);
skipped.sort((a,b)=>a.day-b.day);

const profiles = [
  {name:'База', ...manualPumpExit},
  {name:'База + выход через 3 ч', ...manualPumpExit, hardLimit:180},
  {name:'Стоп 2%', ...manualPumpExit, sl:.02},
  {name:'Стоп 4%', ...manualPumpExit, sl:.04},
  {name:'Активация 4%', ...manualPumpExit, activation:.04},
  {name:'Активация 6%', ...manualPumpExit, activation:.06},
  {name:'Отступ 2%', ...manualPumpExit, distance:.02},
  {name:'Отступ 4%', ...manualPumpExit, distance:.04},
];
function simulate({day,symbol,bars,funding}, profile) {
  const engine = createPaper(account, undefined, {futuresMargin:true,pumpExit:{...profile,duration:minute}});
  const stop = bars[0][1]*(1+account.slippage)*(1-profile.sl);
  const levels = {side:'long',stop,target:Number.MAX_VALUE};
  const points = [];
  for (const [i,bar] of bars.entries()) {
    engine.step(bar,i===0?{side:'long',risk:Math.abs(bar[1]-stop),levels}:null,funding.get(bar[0]));
    let state = engine.snapshot();
    if (state.position && i+1===profile.hardLimit) {
      engine.finish('Лимит 180 минут');
      state = engine.snapshot();
    } else if (state.position && i+1===bars.length) {
      engine.finish('Конец дня');
      state = engine.snapshot();
    }
    points.push(state.equity-account.balance);
    if (!state.position) break;
  }
  const [trade] = engine.journal();
  if (!trade) throw Error('Rejected common entry: '+symbol+' '+new Date(bars[0][0]).toISOString());
  return {day,symbol,points,...trade};
}
function summarize(trades) {
  let pnl=0, peak=account.balance, drawdown=0;
  const reasons={};
  for (const trade of trades) {
    for (const point of trade.points) {
      const equity=account.balance+pnl+point;
      peak=Math.max(peak,equity);
      drawdown=Math.max(drawdown,(peak-equity)/peak);
    }
    pnl+=trade.pnl;
    reasons[trade.reason]=(reasons[trade.reason]??0)+1;
  }
  const best=trades.length?trades.reduce((a,b)=>a.pnl>b.pnl?a:b):null;
  return {count:trades.length,pnl,drawdown,initialStops:trades.filter(trade=>trade.stop===trade.initialStop&&['Стоп','Стоп с гэпом'].includes(trade.reason)).length,
    withoutBest:best?pnl-best.pnl:null,best:best?{symbol:best.symbol,day:best.day,pnl:best.pnl}:null,reasons};
}
const results=profiles.map(profile=>{
  const trades=entries.map(entry=>simulate(entry,profile));
  return {profile, train:summarize(trades.filter(trade=>trade.day<split)),
    holdout:summarize(trades.filter(trade=>trade.day>=split)),
    trades:trades.map(({points,...trade})=>trade)};
});
const baseline=results[0];
const ranked=results.slice(1).sort((a,b)=>b.train.pnl-a.train.pnl);
const candidate=ranked.find(row=>row.train.pnl>baseline.train.pnl&&row.train.drawdown<=baseline.train.drawdown);
const promoted=!!(candidate && baseline.holdout.count>=20 && candidate.holdout.pnl>0 &&
  candidate.holdout.pnl>baseline.holdout.pnl && candidate.holdout.drawdown<=baseline.holdout.drawdown &&
  candidate.holdout.withoutBest>0);
console.log(JSON.stringify({start,end,split,instruments,candidateDays:candidates.length,account,skipped,
  selected:candidate?.profile.name??null,promoted,results},null,2));
