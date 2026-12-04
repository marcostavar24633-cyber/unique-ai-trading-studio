import {mkdir,readdir,readFile,rename,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {candles,pumpFundingHistory} from '../trading/bybit-pump-data.mjs';
import {DAY,HOUR,detectImpulses} from '../trading/pump-pullback.mjs';
import {structure,technical} from '../trading/analytics.mjs';
import {extendedIndicators} from '../trading/indicators.mjs';
import {createPaper,defaults} from '../trading/paper.mjs';
import {sizeLong,sizeShort} from '../trading/risk.mjs';
import {manualPumpExit} from '../trading/manual-replay.mjs';

const [hourly,cache,output,mode,quotesPath]=process.argv.slice(2);
if(!hourly||!cache||!output||(mode&&!['--failed-pump','--retest-validation','--batch','--candidate-ablation','--candidate-holdout','--execution-study','--multi-entry','--multi-fetch','--selection-study','--backup-holdout'].includes(mode)))throw Error('Usage: node scripts/research-hype-strategies.mjs <hourly> <minute-cache> <output> [--failed-pump|--retest-validation|--batch|--candidate-ablation|--candidate-holdout|--execution-study|--multi-entry|--multi-fetch|--selection-study|--backup-holdout] [quotes.json]');
const minute=60000;
const read=async file=>JSON.parse(await readFile(file,'utf8'));
const manifest=await read(join(hourly,'manifest.json'));
const start=manifest.start,end=manifest.end;
if(start%DAY||end%DAY||(end-start)/DAY<180)throw Error('Use at least 180 complete UTC days');
const finalStart=end-75*DAY;
const controlStart=finalStart-50*DAY;
const account={...defaults,balance:50,risk:.01,exposure:.25};
const admission={trades:50,drawdown:.10};
const quotesBySymbol=new Map();
for(const quote of quotesPath?await read(quotesPath):[]){
  if(!/^[A-Z0-9]+USDT$/.test(quote.symbol)||!Number.isSafeInteger(quote.time)||
      !Number.isFinite(quote.spreadBps)||quote.spreadBps<0||!(quote.askNotional>0)){
    throw Error('Invalid quote observation');
  }
  if(!quotesBySymbol.has(quote.symbol))quotesBySymbol.set(quote.symbol,[]);
  quotesBySymbol.get(quote.symbol).push(quote);
}
for(const quotes of quotesBySymbol.values())quotes.sort((a,b)=>a.time-b.time);
const date=time=>new Date(time).toISOString();
await mkdir(cache,{recursive:true});
await mkdir(output,{recursive:true});

const daily=new Map();
const multi=mode==='--multi-entry'||mode==='--multi-fetch';
const dailyPicks=new Map();
const backupHoldout=mode==='--backup-holdout';
const selectionStudy=backupHoldout||mode==='--selection-study';
if(backupHoldout&&end>Date.UTC(2024,8,13))throw Error('Backup holdout overlaps a studied archive');
const schedules=new Map();
const compareImpulse=(a,b)=>a.time-b.time||b.turnover-a.turnover||a.symbol.localeCompare(b.symbol);
let instruments=0;
for(const file of (await readdir(hourly)).sort()){
  if(!file.endsWith('USDT.json'))continue;
  const {instrument,rows}=await read(join(hourly,file));
  if(!['','innovation'].includes(instrument.symbolType??'')||instrument.underlyingTicker)continue;
  instruments++;
  const indexByTime=new Map(rows.map(([time],i)=>[time,i]));
  for(const event of detectImpulses(rows,start)){
    const day=Math.floor(event.time/DAY)*DAY;
    if(day>=end||event.time-day<HOUR||event.time-day>18*HOUR)continue;
    const existing=daily.get(day);
    if(!multi&&!selectionStudy&&existing&&(existing.time<event.time||
        (existing.time===event.time&&existing.turnover>=event.turnover)))continue;
    const index=indexByTime.get(event.time-HOUR);
    const history=rows.slice(Math.max(0,index-99),index+1);
    const {e20,e50}=technical(history);
    const candidate={...event,day,symbol:instrument.symbol,lot:instrument.lotSizeFilter,
      tick:Number(instrument.priceFilter?.tickSize),trend:e20>e50,
      volumeRatio:rows[index][6]/(event.turnover/24)};
    if(selectionStudy){
      const candidates=dailyPicks.get(day)??[];
      candidates.push(candidate);
      dailyPicks.set(day,candidates);
    }else if(multi){
      const picks=dailyPicks.get(day)??[];
      if(picks.some(pick=>pick.symbol===candidate.symbol))continue;
      picks.push(candidate);
      picks.sort(compareImpulse);
      if(picks.length>3)picks.pop();
      dailyPicks.set(day,picks);
    }else daily.set(day,candidate);
  }
}

async function windowFor(event){
  const {time,day,symbol}=event;
  const from=time-HOUR,to=day+DAY;
  const file=join(cache,symbol+'-'+time+'.json');
  try{
    return await read(file);
  }catch(error){
    if(error.code!=='ENOENT')throw error;
  }
  const [bars,rates]=await Promise.all([
    candles('kline',symbol,1,from,to),pumpFundingHistory(symbol,from,to),
  ]);
  if(bars.length!==(to-from)/minute||bars.some((bar,i)=>bar[0]!==from+i*minute)){
    throw Error('missing 1m candles');
  }
  const funding=await Promise.all(rates.map(async ([at,rate])=>{
    const [mark]=await candles('mark-price-kline',symbol,1,at,at+minute);
    if(!mark||mark[0]!==at)throw Error('missing funding mark');
    return {time:at,rate,markPrice:mark[1]};
  }));
  const temporary=file+'.'+process.pid+'.tmp';
  await writeFile(temporary,JSON.stringify({bars,funding}));
  await rename(temporary,file);
  return {bars,funding};
}

const selectionKey=event=>JSON.stringify([event.day,event.time,event.symbol]);
const requiredWindows=new Map();
if(selectionStudy){
  for(const [day,picks] of dailyPicks){
    picks.sort(compareImpulse);
    const firstHour=picks[0].time;
    const select=(candidates,relative)=>{
      if(!candidates.length)return undefined;
      const hour=candidates[0].time;
      return relative?candidates.filter(event=>event.time===hour).sort((a,b)=>
        b.volumeRatio-a.volumeRatio||compareImpulse(a,b))[0]:candidates[0];
    };
    const plan=(backupHoldout?[false]:[false,true]).map(relative=>{
      const primary=select(picks,relative);
      const backup=select(picks.filter(event=>event.time>=firstHour+HOUR&&event.symbol!==primary.symbol),relative);
      for(const event of [primary,backup].filter(Boolean))requiredWindows.set(selectionKey(event),event);
      return {primary,backup};
    });
    schedules.set(day,plan);
  }
}
const events=(selectionStudy?[...requiredWindows.values()]:multi?[...dailyPicks.values()].flatMap(picks=>
  picks.map((pick,i)=>({...pick,rank:i+1}))):[...daily.values()]).sort((a,b)=>a.day-b.day||(a.rank??0)-(b.rank??0));
const data=[], missing=[];
let cursor=0;
await Promise.all(Array.from({length:10},async ()=>{
  while(cursor<events.length){
    const event=events[cursor++];
    try{
      const history=await windowFor(event);
      data.push({...event,bars:history.bars,funding:new Map(history.funding.map(item=>[item.time,item]))});
    }catch(error){
      missing.push({day:date(event.day),symbol:event.symbol,reason:error.message});
    }
  }
}));
data.sort((a,b)=>a.day-b.day);
missing.sort((a,b)=>a.day.localeCompare(b.day)||a.symbol.localeCompare(b.symbol));
if(mode==='--multi-fetch'){
  console.log(JSON.stringify({planned:events.length,fetched:data.length,missing},null,2));
  process.exit(0);
}

function findSignal(event,rule){
  const {bars,peak,base}=event;
  if(rule==='range30Retest'){
    const breakout=findSignal(event,'range30');
    if(!breakout)return null;
    const level=Math.max(...bars.slice(breakout.at-6,breakout.at-1).map(bar=>bar[2]));
    for(let i=breakout.at;i<Math.min(120,breakout.at+10);i++){
      const bar=bars[i];
      if(bar[4]<level*.998)return null;
      if(bar[3]<=level*1.002&&bar[4]>level&&bar[4]>bar[1]){
        return {at:i+1,history:breakout.history,low:bar[3]};
      }
    }
    return null;
  }
  let low=Infinity, breakout=false;
  for(let i=60;i<120;i++){
    const bar=bars[i];
    const previous=bars[i-1];
    const bullish=bar[4]>bar[1];
    const previousFive=bars.slice(i-5,i);
    const highest=Math.max(...previousFive.map(item=>item[2]));
    const lowest=Math.min(...previousFive.map(item=>item[3]));
    low=Math.min(low,bar[3]);
    const depth=(peak-low)/(peak-base);
    let valid=false;
    if(rule==='manual')valid=i>60&&bullish&&bar[4]>previous[2];
    if(rule==='retest'){
      valid=breakout&&bullish&&bar[3]<=peak*1.003&&bar[4]>peak;
      breakout||=bar[4]>peak;
    }
    if(rule==='range'||rule==='range30')valid=i>=(rule==='range30'?89:65)&&highest/lowest<=1.015&&bullish&&bar[4]>highest;
    if(rule.startsWith('pullback')){
      const minimum=rule==='pullback236'?.236:rule==='pullback382'?.382:0;
      if(low<=base||bar[2]>peak)return null;
      valid=i>=65&&low<peak&&depth>=minimum&&bullish&&bar[4]>highest;
    }
    if(valid)return {at:i+1,low,history:bars.slice(0,i+1)};
  }
  return null;
}

const filters={
  none:()=>true,
  ema:(_,event)=>event.trend,
  volume:(_,event)=>event.volumeRatio>=2,
  macd:s=>extendedIndicators(s.history).macd?.histogram>0,
  rsi:s=>extendedIndicators(s.history).rsi12>=55,
  kdj:s=>{const value=extendedIndicators(s.history).kdj;return !!value&&value.k>value.d;},
  stoch:s=>{const value=extendedIndicators(s.history).stochRsi14;return !!value&&value.k>value.d;},
  smart:s=>/^(BOS|CHoCH) вверх/.test(structure(s.history)),
};
const rules=['manual','pullback','pullback236','pullback382','retest','range'];
const exits=['base','hard3h','swing','atr','target2r'];
function prepareSignals(events,signalRules=rules){
  for(const event of events){
    event.signals=Object.fromEntries(signalRules.map(rule=>{
      const signal=findSignal(event,rule);
      if(signal){
        signal.atr=technical(signal.history).atr;
        signal.filters=Object.fromEntries(Object.entries(filters).map(([name,filter])=>[name,filter(signal,event)]));
        delete signal.history;
      }
      return [rule,signal];
    }));
  }
}

function fiveMinuteBars(bars,end) {
  const grouped=[];
  for(let i=0;i+4<end;i+=5){
    const block=bars.slice(i,i+5);
    grouped.push([block[0][0],block[0][1],Math.max(...block.map(bar=>bar[2])),
      Math.min(...block.map(bar=>bar[3])),block[4][4]]);
  }
  return grouped;
}

function failedPumpSignal({bars},retest,confirmationMinutes=1) {
  let support, breakdown;
  for(let i=75;i<120;i++){
    const bar=bars[i];
    if(breakdown===undefined){
      const previousLow=Math.min(...bars.slice(i-15,i).map(candle=>candle[3]));
      if(bar[4]>=previousLow)continue;
      support=previousLow;
      breakdown=i;
      if(!retest){
        return {at:i+1,high:Math.max(...bars.slice(i-4,i+1).map(candle=>candle[2])),
          atr:technical(fiveMinuteBars(bars,i+1)).atr,filters:{none:true}};
      }
      continue;
    }
    if(i-breakdown>15)return null;
    const first=i+1-confirmationMinutes;
    if((i+1)%confirmationMinutes||first<=breakdown)continue;
    if(bar[4]>=support)return null;
    const high=Math.max(...bars.slice(first,i+1).map(candle=>candle[2]));
    if(high>=support*.998&&bar[4]<bars[first][1]){
      const atr=technical(fiveMinuteBars(bars,i+1)).atr;
      return {at:i+1,high:Math.max(support,high),atr,filters:{none:true}};
    }
  }
  return null;
}

function structureShortSignal({bars}) {
  for(let i=104;i<180;i+=15){
    const support=Math.min(...bars.slice(i-44,i-14).map(bar=>bar[3]));
    if(bars[i][4]>=support)continue;
    for(let j=i+1;j<=i+15;j++){
      const bar=bars[j];
      if(bar[4]>=support)return null;
      if(bar[2]>=support*.998&&bar[4]<bar[1]){
        return {at:j+1,high:Math.max(support,bar[2]),
          atr:technical(fiveMinuteBars(bars,j+1)).atr,filters:{none:true}};
      }
    }
    return null;
  }
  return null;
}

const pumpVariants={
  stop2:{sl:.02},stop4:{sl:.04},activation4:{activation:.04},activation6:{activation:.06},
  trail2:{distance:.02},trail4:{distance:.04},trail5:{distance:.05},
};

function entryQuote(event,signal){
  const time=event.bars[signal.at][0];
  const quote=quotesBySymbol.get(event.symbol)?.findLast(item=>item.time<time);
  return quote&&time-quote.time<=10000?quote:null;
}

function simulate(event,signal,exit,balance,slippage,requireQuote=false,risk=account.risk){
  const open=event.bars[signal.at][1];
  const short=exit==='short2r'||exit==='shortAtr';
  const entry=open*(short?1-slippage:1+slippage);
  const {tick,lot}=event;
  const step=Number(lot?.qtyStep), minimum=Number(lot?.minOrderQty), minimumNotional=Number(lot?.minNotionalValue);
  if(![tick,step,minimum,minimumNotional].every(v=>Number.isFinite(v)&&v>0))return {skip:'missing_order_limits'};
  const exitSettings={...manualPumpExit,...pumpVariants[exit]};
  let rawStop=entry*(1-exitSettings.sl);
  if(exit==='swing')rawStop=signal.low-tick;
  if(exit==='atr')rawStop=entry-2*signal.atr;
  const shortStop=Math.ceil(signal.high/tick+1e-10)*tick;
  if(exit==='shortAtr'&&!Number.isFinite(signal.atr))return {skip:'missing_atr'};
  const stop=short?(exit==='shortAtr'?Math.ceil((signal.high+signal.atr)/tick+1e-10)*tick:shortStop):
    Math.floor(rawStop/tick+1e-10)*tick;
  if(short&&shortStop<=open)return {skip:'invalid_stop'};
  const distance=Math.abs(entry-stop);
  const target=short?Math.floor((entry-2*(shortStop-entry))/tick+1e-10)*tick:
    exit==='target2r'?Math.ceil((entry+2*distance)/tick-1e-10)*tick:Number.MAX_VALUE;
  const levels={side:short?'short':'long',stop,target};
  const config={...account,balance,slippage,risk};
  const estimate=(short?sizeShort:sizeLong)(balance,open,distance,config,levels);
  if(!estimate)return {skip:'invalid_stop'};
  let qty=Math.floor(estimate.qty/step)*step;
  while(qty>estimate.qty)qty-=step;
  if(qty<minimum||qty*entry<minimumNotional)return {skip:'exchange_minimum'};
  if(requireQuote){
    const quote=entryQuote(event,signal);
    if(!quote)return {skip:'missing_entry_quote'};
    if(quote.spreadBps>10||quote.askNotional<qty*entry)return {skip:'execution_filter'};
  }
  config.exposure=Math.min(account.exposure,qty*entry*(1+account.fee)/balance);
  const engine=createPaper(config,undefined,{
    futuresMargin:true,allowShort:short,pumpExit:short||exit==='target2r'?null:{...exitSettings,duration:minute},
  });
  const hardLimit=short||exit==='hard3h';
  const points=[];
  for(let i=signal.at;i<event.bars.length;i++){
    const bar=event.bars[i];
    engine.step(bar,i===signal.at?{side:levels.side,risk:distance,levels}:null,event.funding.get(bar[0]));
    let state=engine.snapshot();
    if(state.position&&((hardLimit&&i-signal.at===179)||i===event.bars.length-1)){
      engine.finish(hardLimit&&i-signal.at===179?'Лимит 180 минут':'Конец дня');
      state=engine.snapshot();
    }
    points.push(state.equity);
    if(!state.position)break;
  }
  const [trade]=engine.journal();
  if(!trade)throw Error('Order rejected after sizing: '+event.symbol+' '+date(event.day));
  if(Math.abs(trade.qty-qty)>step*1e-6||trade.entry*trade.qty>balance*.25+1e-8)throw Error('Invalid rounded order');
  return {points,trade:{...trade,initialStop:stop,day:date(event.day),symbol:event.symbol,
    netR:trade.pnl/(trade.qty*distance),balanceBefore:balance}};
}

function run(profile,period,slippage=account.slippage){
  let balance=account.balance,peak=balance,drawdown=0;
  const trades=[], skipped=[], skips={}, reasons={}, months={}, symbols={};
  for(const event of period){
    const signal=event.signals[profile.rule];
    const filtered=signal&&!signal.filters[profile.filter];
    const skipReason=filtered&&(mode?.startsWith('--candidate-')||selectionStudy)?'filter_rejected':'no_signal';
    const result=signal?.filters[profile.filter]?simulate(event,signal,profile.exit,balance,slippage,profile.requireQuote):{skip:skipReason};
    if(result.skip){
      skips[result.skip]=(skips[result.skip]??0)+1;
      skipped.push({day:date(event.day),symbol:event.symbol,reason:result.skip});
      continue;
    }
    const {trade,points}=result;
    for(const equity of points){
      peak=Math.max(peak,equity);
      drawdown=Math.max(drawdown,(peak-equity)/peak);
    }
    trades.push(trade);
    balance+=trade.pnl;
    reasons[trade.reason]=(reasons[trade.reason]??0)+1;
    const month=trade.day.slice(0,7);
    for(const [groups,key] of [[months,month],[symbols,trade.symbol]]){
      const group=groups[key]??={count:0,pnl:0};
      group.count++;
      group.pnl+=trade.pnl;
    }
  }
  const pnl=balance-account.balance;
  const best=trades.length?Math.max(...trades.map(t=>t.pnl)):null;
  const bestSymbol=trades.length?Math.max(...Object.values(symbols).map(group=>group.pnl)):null;
  return {trades,skipped,skips,reasons,months,symbols,stats:{count:trades.length,pnl,returnPct:pnl/account.balance*100,drawdown,
    netR:trades.length?trades.reduce((sum,t)=>sum+t.netR,0)/trades.length:null,
    initialStops:trades.filter(t=>['Стоп','Стоп с гэпом'].includes(t.reason)&&t.stop===t.initialStop).length,
    withoutBest:best===null?null:pnl-best,withoutBestSymbol:bestSymbol===null?null:pnl-bestSymbol}};
}

const train=data.filter(e=>e.day<controlStart);
const control=data.filter(e=>e.day>=controlStart&&e.day<finalStart);
const final=data.filter(e=>e.day>=finalStart);
if(selectionStudy){
  const profile={rule:'range30Retest',filter:'smart',exit:'stop4'};
  prepareSignals(data,[profile.rule]);
  const loaded=new Map(data.map(event=>[selectionKey(event),event]));
  const runs=[];
  const variants=[
    ['baseline',false,false],['backup',false,true],
  ];
  if(!backupHoldout)variants.splice(1,0,['relative_volume',true,false]);
  if(!backupHoldout)variants.push(['relative_volume_and_backup',true,true]);
  for(const [name,relative,allowBackup] of variants){
    const selected=[], backupDays=new Set(), backupSchedule=[];
    let unavailablePrimary=0,unavailableBackup=0;
    for(const [day,plan] of [...schedules].sort((a,b)=>a[0]-b[0])){
      const {primary,backup}=plan[Number(relative)];
      const first=loaded.get(selectionKey(primary));
      if(!first){unavailablePrimary++;continue;}
      const confirmed=first.signals[profile.rule]?.filters[profile.filter];
      if(confirmed||!allowBackup||!backup){
        selected.push(first);
        continue;
      }
      const second=loaded.get(selectionKey(backup));
      if(!second){unavailableBackup++;continue;}
      selected.push(second);
      backupDays.add(date(day));
      backupSchedule.push({day:date(day),primary:first.symbol,primaryImpulse:date(first.time),
        firstWindowEnd:date(first.time+HOUR),backup:second.symbol,backupImpulse:date(second.time)});
    }
    const classify=result=>{
      const trades=result.trades.filter(trade=>backupDays.has(trade.day));
      const pnl=trades.reduce((sum,trade)=>sum+trade.pnl,0);
      if(!backupHoldout)return {...result,backup:{count:trades.length,pnl,trades}};
      const bySymbol=new Map();
      for(const trade of trades){
        bySymbol.set(trade.symbol,(bySymbol.get(trade.symbol)??0)+trade.pnl);
      }
      return {...result,backup:{count:trades.length,pnl,trades,
        withoutBest:trades.length?pnl-Math.max(...trades.map(trade=>trade.pnl)):null,
        withoutBestSymbol:trades.length?pnl-Math.max(...bySymbol.values()):null}};

    };
    runs.push({name,unavailablePrimary,unavailableBackup,backupDays:backupDays.size,backupSchedule,
      base:classify(run(profile,selected)),stress:classify(run(profile,selected,account.slippage*2))});
  }
  const summary={start:date(start),end:date(end),profile,account,selected:events.length,
    fetched:data.length,missing,runs};
  if(backupHoldout){
    const [baseline,candidate]=runs;
    const incrementalPnl=candidate.base.stats.pnl-baseline.base.stats.pnl;
    const stressIncrement=candidate.stress.stats.pnl-baseline.stress.stats.pnl;
    const checks={
      totalTrades:candidate.base.stats.count>=50,
      backupTrades:candidate.base.backup.count>=20,
      portfolioPnl:candidate.base.stats.pnl>0&&incrementalPnl>0,
      backupPnl:candidate.base.backup.pnl>0,
      withoutBestBackup:candidate.base.backup.withoutBest>0,
      withoutBestBackupSymbol:candidate.base.backup.withoutBestSymbol>0,
      stress:candidate.stress.stats.pnl>=0&&stressIncrement>0&&candidate.stress.backup.pnl>0,
      drawdown:candidate.base.stats.drawdown<=.10&&candidate.base.stats.drawdown<=baseline.base.stats.drawdown,
    };
    Object.assign(summary,{instruments,minTotalTrades:50,minBackupTrades:20,incrementalPnl,stressIncrement,
      checks,accepted:Object.values(checks).every(Boolean)});
    const header=['run','pricing','day_utc','entry_type','symbol','entry_utc','exit_candle_utc','net_pnl_usdt','reason'];
    const lines=[header.join(',')];
    for(const run of runs){
      for(const pricing of ['base','stress']){
        const sample=run[pricing];
        const fromBackup=new Set(sample.backup.trades.map(trade=>trade.day));
        for(const trade of sample.trades){
          const fields=[run.name,pricing,trade.day.slice(0,10),fromBackup.has(trade.day)?'backup':'primary',
            trade.symbol,date(trade.entryTime),date(trade.exitTime),trade.pnl,trade.reason];
          lines.push(fields.map(value=>typeof value==='number'?value:'"'+value.replaceAll('"','""')+'"').join(','));
        }
      }
    }
    await writeFile(join(output,'backup-trades.csv'),'\uFEFF'+lines.join('\r\n')+'\r\n');
  }
  await writeFile(join(output,backupHoldout?'backup-holdout.json':'selection-study.json'),
    JSON.stringify(summary,null,2)+'\n');
  process.exit(0);
}

if(mode==='--multi-entry'){
  const rule='range30Retest';
  prepareSignals(data,[rule]);
  const byDay=new Map();
  for(const event of data){
    if(!byDay.has(event.day))byDay.set(event.day,[]);
    byDay.get(event.day).push(event);
  }
  function simulatePortfolio(slots,dailyRisk,slippage){
    let balance=account.balance,peak=balance,drawdown=0;
    const trades=[],skips={},byOrder={},byRank={},dailyBudgets=[];
    const skip=reason=>{skips[reason]=(skips[reason]??0)+1;};
    for(const [day,picks] of byDay){
      const dayBalance=balance,budget=dayBalance*dailyRisk;
      let busyThrough=-Infinity,filled=0,usedRisk=0;
      const signals=[];
      for(const event of picks.filter(item=>item.rank<=slots)){
        const signal=event.signals[rule];
        if(!signal?.filters.smart){
          skip(signal?'filter_rejected':'no_retest');
          continue;
        }
        signals.push({event,signal,time:event.bars[signal.at][0]});
      }
      signals.sort((a,b)=>a.time-b.time||a.event.rank-b.event.rank);
      for(const {event,signal,time} of signals){
        if(time<=busyThrough){skip('overlapping_position');continue;}
        const risk=Math.min(account.risk,budget/(slots*balance));
        const result=simulate(event,signal,'stop4',balance,slippage,false,risk);
        if(result.skip){skip(result.skip);continue;}
        const {trade,points}=result;
        const stopRisk=trade.cost-trade.qty*trade.initialStop*(1-slippage)*(1-account.fee);
        usedRisk+=stopRisk;
        if(usedRisk>budget+1e-8)throw Error('Daily planned risk exceeded');
        busyThrough=trade.exitTime;
        filled++;
        for(const equity of points){
          peak=Math.max(peak,equity);
          drawdown=Math.max(drawdown,(peak-equity)/peak);
        }
        balance+=trade.pnl;
        for(const [groups,key] of [[byOrder,filled],[byRank,event.rank]]){
          const group=groups[key]??={count:0,pnl:0};
          group.count++;
          group.pnl+=trade.pnl;
        }
        trades.push({...trade,order:filled,candidateRank:event.rank,stopRisk});
      }
      if(filled)dailyBudgets.push({day:date(day),dayBalance,budget,usedRisk});
    }
    const pnl=balance-account.balance;
    const best=trades.length?Math.max(...trades.map(trade=>trade.pnl)):null;
    return {count:trades.length,pnl,returnPct:pnl/account.balance*100,drawdown,
      withoutBest:best===null?null:pnl-best,byOrder,byRank,skips,trades,dailyBudgets};
  }
  const scenarios=[.01,.05].flatMap(dailyRisk=>[1,2,3].map(slots=>({
    dailyRisk,slots,base:simulatePortfolio(slots,dailyRisk,account.slippage),
    stress:simulatePortfolio(slots,dailyRisk,account.slippage*2),
  })));
  await writeFile(join(output,'multi-entry.json'),JSON.stringify({
    start:date(start),end:date(end),account,selected:events.length,fetched:data.length,missing,scenarios,
  },null,2)+'\n');
  process.exit(0);
}

if(mode==='--execution-study'){
  const rules=['range30','range30Retest'];
  prepareSignals(data,rules);
  const runs=rules.flatMap(rule=>(quotesPath?[false,true]:[false]).map(requireQuote=>{
    const profile={rule,filter:'smart',exit:'stop4',requireQuote};
    return {profile,base:run(profile,data),stress:run(profile,data,account.slippage*2)};
  }));
  const matched=quotesPath?rules.map(rule=>{
    const available=data.filter(event=>{
      const signal=event.signals[rule];
      return signal?.filters.smart&&entryQuote(event,signal);
    });
    const profile={rule,filter:'smart',exit:'stop4'};
    return {rule,available:available.length,withoutFilter:run(profile,available),
      withFilter:run({...profile,requireQuote:true},available)};
  }):[];
  await writeFile(join(output,'execution-study.json'),JSON.stringify({
    start:date(start),end:date(end),candidateDays:data.length,missing,quotesProvided:!!quotesPath,
    account,spreadLimitBps:10,quoteMaxAgeMs:10000,runs,matched,
  },null,2)+'\n');
  process.exit(0);
}

if(mode==='--candidate-ablation'||mode==='--candidate-holdout'){
  const holdout=mode==='--candidate-holdout';
  if(holdout&&end>Date.UTC(2025,6,10))throw Error('Holdout overlaps an already studied archive');
  const main={rule:'range30',filter:'smart',exit:'stop4'};
  const variants=[
    main,{...main,rule:'range'},{...main,filter:'none'},{...main,exit:'base'},
  ];
  const prepared=holdout?[main]:variants;
  prepareSignals(data,[...new Set(prepared.map(profile=>profile.rule))]);
  const runs=prepared.map((profile,i)=>({
    name:['candidate','no_delay','no_structure','stop3'][i],
    profile,slippage:account.slippage,result:run(profile,data),
  }));
  const mainResult=runs[0].result;
  if(holdout){
    runs.push({name:'stress',profile:main,slippage:account.slippage*2,
      result:run(main,data,account.slippage*2)});
  }

  const filledDays=new Set(mainResult.trades.map(trade=>Date.parse(trade.day)));
  let shared=data.filter(event=>filledDays.has(event.day));
  let pairedCandidate,pairedBaseline;
  for(;;){
    pairedCandidate=run(main,shared);
    pairedBaseline=run({...main,exit:'base'},shared);
    const candidateDays=new Set(pairedCandidate.trades.map(trade=>Date.parse(trade.day)));
    const baselineDays=new Set(pairedBaseline.trades.map(trade=>Date.parse(trade.day)));
    const intersection=shared.filter(event=>candidateDays.has(event.day)&&baselineDays.has(event.day));
    if(intersection.length===shared.length)break;
    shared=intersection;
  }
  runs.push({name:'paired_stop4',profile:main,slippage:account.slippage,result:pairedCandidate},
    {name:'paired_stop3',profile:{...main,exit:'base'},slippage:account.slippage,result:pairedBaseline});
  const byDay=new Map(data.map(event=>[date(event.day),event]));
  for(const sample of runs){
    let stops5=0,stops15=0,postStop2r=0;
    const moves5=[],moves15=[];
    for(const trade of sample.result.trades){
      const event=byDay.get(trade.day);
      const entryIndex=(trade.entryTime-event.bars[0][0])/minute;
      moves5.push((event.bars[entryIndex+4][4]/trade.entry-1)*100);
      moves15.push((event.bars[entryIndex+14][4]/trade.entry-1)*100);
      if(!['Стоп','Стоп с гэпом'].includes(trade.reason)||trade.stop!==trade.initialStop)continue;
      const minutes=(trade.exitTime-trade.entryTime)/minute;
      stops5+=Number(minutes<5);
      stops15+=Number(minutes<15);
      const after=(trade.exitTime-event.bars[0][0])/minute+1;
      const horizon=(trade.entryTime-event.bars[0][0])/minute+180;
      postStop2r+=Number(event.bars.slice(after,horizon).some(bar=>bar[2]>=trade.entry+2*(trade.entry-trade.initialStop)));
    }
    const median=values=>{
      if(!values.length)return null;
      values.sort((a,b)=>a-b);
      return (values[Math.floor((values.length-1)/2)]+values[Math.floor(values.length/2)])/2;
    };
    sample.diagnostics={stops5,stops15,postStop2r,medianMove5Pct:median(moves5),medianMove15Pct:median(moves15)};
  }
  const stress=runs.find(sample=>sample.name==='stress');
  const stats=mainResult.stats;
  const checks=holdout?{
    sample:stats.count>=50,pnl:stats.pnl>0,withoutBest:stats.withoutBest>0,
    withoutBestSymbol:stats.withoutBestSymbol>0,stress:stress.result.stats.pnl>=0,
    drawdown:stats.drawdown<=.10,
    baselineDrawdown:shared.length===stats.count&&stats.count>0&&stats.drawdown<=pairedBaseline.stats.drawdown,
  }:null;
  const result={start:date(start),end:date(end),instruments,account,missing,candidateDays:data.length,
    checks,accepted:checks?Object.values(checks).every(Boolean):null,runs};
  await writeFile(join(output,'candidate.json'),JSON.stringify(result,null,2)+'\n');
  const header=['run','day_utc','symbol','status','entry_utc','exit_candle_utc','entry','exit_price',
    'initial_stop','quantity','net_pnl_usdt','net_r','reason'];
  const quote=value=>value===undefined?'':typeof value==='number'?String(value):'"'+value.replaceAll('"','""')+'"';
  const lines=[header.join(',')];
  for(const sample of runs){
    const filled=new Map(sample.result.trades.map(trade=>[trade.day,trade]));
    const skipped=new Map(sample.result.skipped.map(item=>[item.day,item]));
    for(let day=start;day<end;day+=DAY){
      const iso=date(day),trade=filled.get(iso),skip=skipped.get(iso),event=daily.get(day);
      if(sample.name.startsWith('paired_')&&!trade)continue;
      const row=trade?[sample.name,iso.slice(0,10),trade.symbol,'filled',date(trade.entryTime),
        date(trade.exitTime),trade.entry,trade.exitPrice,trade.initialStop,trade.qty,trade.pnl,trade.netR,trade.reason]:
        [sample.name,iso.slice(0,10),event?.symbol,'skipped',...Array(8).fill(undefined),
          skip?.reason??(event?'missing_minute_window':'no_daily_candidate')];
      lines.push(row.map(quote).join(','));
    }
  }
  await writeFile(join(output,'candidate-days.csv'),'\uFEFF'+lines.join('\r\n')+'\r\n');
  process.exit(0);
}

if(mode==='--batch'){
  const longRules=[...rules,'range30'];
  prepareSignals(data,longRules);
  for(const event of data)Object.assign(event.signals,{
    breakdown:failedPumpSignal(event,false),failedRetest:failedPumpSignal(event,true),
    failedRetest5:failedPumpSignal(event,true,5),structure15:structureShortSignal(event),
  });
  const profiles=[];
  for(const rule of longRules){
    for(const filter of Object.keys(filters)){
      for(const exit of [...exits,...Object.keys(pumpVariants)]){
        profiles.push({rule,filter,exit});
      }
    }
  }
  for(const rule of ['breakdown','failedRetest','failedRetest5','structure15']){
    for(const exit of ['short2r','shortAtr'])profiles.push({rule,filter:'none',exit});
  }
  const compact=({stats,skips,reasons,months})=>({stats,skips,reasons,months});
  const results=profiles.map(profile=>({
    profile,base:compact(run(profile,data)),stress:compact(run(profile,data,account.slippage*2)),
  }));
  await writeFile(join(output,'batch.json'),JSON.stringify({
    start:date(start),end:date(end),account,missing,candidateDays:data.length,results,
  },null,2)+'\n');
  process.exit(0);
}

if(mode==='--retest-validation'){
  for(const event of data)event.signals={
    failedRetest:failedPumpSignal(event,true),
    failedRetest5:failedPumpSignal(event,true,5),
  };
  const profiles=[
    {rule:'failedRetest',filter:'none',exit:'short2r'},
    {rule:'failedRetest5',filter:'none',exit:'short2r'},
    {rule:'failedRetest',filter:'none',exit:'shortAtr'},
    {rule:'failedRetest5',filter:'none',exit:'shortAtr'},
  ];
  const results=profiles.map(profile=>({
    profile,base:run(profile,data),stress:run(profile,data,account.slippage*2),
  }));
  const paired=['failedRetest','failedRetest5'].map(rule=>{
    let common=data;
    for(;;){
      const base=run({rule,filter:'none',exit:'short2r'},common);
      const buffered=run({rule,filter:'none',exit:'shortAtr'},common);
      const ordinaryDays=new Set(base.trades.map(trade=>Date.parse(trade.day)));
      const bufferedDays=new Set(buffered.trades.map(trade=>Date.parse(trade.day)));
      const intersection=common.filter(event=>ordinaryDays.has(event.day)&&bufferedDays.has(event.day));
      if(intersection.length===common.length)return {rule,base,buffered};
      common=intersection;
    }
  });
  await writeFile(join(output,'retest-validation.json'),JSON.stringify({
    start:date(start),end:date(end),account,missing,candidateDays:data.length,results,paired,
  },null,2)+'\n');
  process.exit(0);
}

if(mode==='--failed-pump'){
  for(const event of data)event.signals={
    breakdown:failedPumpSignal(event,false),failedRetest:failedPumpSignal(event,true),
  };
  const periods={train,control,previouslyViewed:final};
  const results=[];
  for(const rule of ['breakdown','failedRetest']){
    for(const [period,events] of Object.entries(periods)){
      for(const slippage of [account.slippage,account.slippage*2]){
        results.push({rule,period,slippage,...run({rule,filter:'none',exit:'short2r'},events,slippage)});
      }
    }
  }
  await writeFile(join(output,'failed-pump.json'),JSON.stringify({
    start:date(start),controlStart:date(controlStart),lastPeriodStart:date(finalStart),end:date(end),
    account,missing,results,
  },null,2)+'\n');
  process.exit(0);
}

prepareSignals([...train,...control]);
const baseline={rule:'manual',filter:'none',exit:'base'};
const audit=[];
const record=(profile,stage,result)=>{
  audit.push({profile,stage,...result});
  return result.stats;
};
const freeze={};
for(const [mode,useRules] of [['manual',['manual']],['automatic',rules.slice(1)]]){
  const candidates=[];
  for(const rule of useRules){
    for(const filter of Object.keys(filters)){
      for(const exit of exits){
        if(filter!=='none'&&exit!=='base')continue;
        const profile={rule,filter,exit};
        const stats=record(profile,'train',run(profile,train));
        if(stats.count>=15&&stats.pnl>0&&stats.drawdown<=admission.drawdown)candidates.push({profile,stats});
      }
    }
  }
  const shortlist=candidates.sort((a,b)=>b.stats.pnl-a.stats.pnl).slice(0,5);
  const checked=shortlist.map(({profile})=>({profile,stats:record(profile,'control',run(profile,control))}));
  freeze[mode]=checked.filter(({stats})=>stats.count>=10&&stats.pnl>0&&stats.drawdown<=admission.drawdown)
    .sort((a,b)=>b.stats.pnl-a.stats.pnl)[0]?.profile??null;
}
const params={start:date(start),controlStart:date(controlStart),finalStart:date(finalStart),end:date(end),
  account,admission,instruments,manifestErrors:manifest.errors,candidateDays:events.length,
  coverage:{train:train.length,control:control.length,final:final.length},missing,freeze};
await writeFile(join(output,'parameters.json'),JSON.stringify(params,null,2)+'\n');
prepareSignals(final);
const baselineFinal=record(baseline,'final-baseline',run(baseline,final));
record(baseline,'control-baseline',run(baseline,control));
const decisions={};
for(const [mode,profile] of Object.entries(freeze)){
  if(!profile){decisions[mode]={accepted:false,reason:'no positive control candidate'};continue;}
  const finalRun=run(profile,final);
  const result=record(profile,'final-'+mode,finalRun);
  const stress=record(profile,'stress-'+mode,run(profile,final,account.slippage*2));
  const referenceProfile={...profile,exit:'base'};
  const days=new Set(finalRun.trades.map(trade=>Date.parse(trade.day)));
  const referenceRun=profile.exit==='base'?null:run(referenceProfile,final.filter(event=>days.has(event.day)));
  const reference=referenceRun?record(referenceProfile,'final-same-entry-'+mode,referenceRun):null;
  const sameEntries=!referenceRun||referenceRun.trades.length===finalRun.trades.length;
  const checks={
    sample:result.count>=admission.trades,pnl:result.pnl>0,withoutBest:result.withoutBest>0,
    stress:stress.pnl>=0,drawdown:result.drawdown<=admission.drawdown,
    baselineDrawdown:sameEntries&&(!reference||result.drawdown<=reference.drawdown),
  };
  decisions[mode]={profile,checks,accepted:Object.values(checks).every(Boolean),result,stress,reference};
}
// Compare exits using only dates on which all variants can execute their shared signal.
for(const [stage,period] of [['paired-train',train],['paired-control',control]]){
  for(const rule of rules){
    const profiles=exits.map(exit=>({rule,filter:'none',exit}));
    let common=period;
    for(;;){
      const samples=profiles.map(profile=>run(profile,common));
      const filled=samples.map(sample=>new Set(sample.trades.map(trade=>Date.parse(trade.day))));
      const intersection=common.filter(event=>filled.every(days=>days.has(event.day)));
      if(intersection.length===common.length){
        profiles.forEach((profile,index)=>record(profile,stage,samples[index]));
        break;
      }
      common=intersection;
    }
  }
}
const summary={...params,baselineFinal,decisions,runs:audit.map(({trades,skipped,...row})=>row)};
await writeFile(join(output,'results.json'),JSON.stringify(summary,null,2)+'\n');
const header=['stage','rule','filter','exit_profile','symbol','entry_utc','exit_utc','entry','exit_price','initial_stop','quantity',
  'net_pnl_usdt','net_r','funding','starting_balance','exit_reason'];
const csv=[header.join(',')];
for(const {profile,stage,trades} of audit){
  for(const t of trades){
    csv.push([stage,profile.rule,profile.filter,profile.exit,t.symbol,date(t.entryTime),date(t.exitTime),t.entry,t.exitPrice,
      t.initialStop,t.qty,t.pnl,t.netR,t.funding??0,t.balanceBefore,'"'+t.reason.replaceAll('"','""')+'"'].join(','));
  }
}
await writeFile(join(output,'trades.csv'),'\uFEFF'+csv.join('\r\n')+'\r\n');
console.log(JSON.stringify({coverage:params.coverage,missing:missing.length,baselineFinal,decisions},null,2));
