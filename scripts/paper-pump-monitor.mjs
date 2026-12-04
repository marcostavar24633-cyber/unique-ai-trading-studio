import {readFile,mkdir,open,lstat,mkdtemp,realpath,rename,rm} from 'node:fs/promises';
import {constants} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {parseArgs} from 'node:util';
import {basename,dirname,join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {request,candles,pumpFundingHistory,assertLatestPumpFunding} from '../trading/bybit-pump-data.mjs';
import {confirmPullback,detectImpulses,pumpMonitorCutoff,HOUR,DAY,STEP} from '../trading/pump-pullback.mjs';
import {technical} from '../trading/analytics.mjs';
import {pumpPaperCheckpoint,readPumpPaperCheckpoint,validatePumpPaperVariant} from '../trading/pump-paper-session.mjs';

const {positionals,values}=parseArgs({
  allowPositionals:true,options:{watch:{type:'boolean'},'pause-entries':{type:'boolean'}},
});
const [requestedPath,configPath]=positionals;
if(positionals.length!==2)throw Error('Usage: paper-pump-monitor.mjs STATE VARIANT.json [--watch] [--pause-entries]');
const forcePause=values['pause-entries']===true;
const variant=JSON.parse(await readFile(configPath,'utf8'));
validatePumpPaperVariant(variant);
const requested=resolve(requestedPath);
await mkdir(dirname(requested),{recursive:true,mode:0o700});
const parent=await realpath(dirname(requested));
const path=join(parent,basename(requested));

async function listSymbols(){
  const symbols=[];
  let cursor='';
  const seen=new Set();
  do{
    if(seen.has(cursor))throw Error('Repeated instrument page');
    seen.add(cursor);
    const page=await request('instruments-info',{status:'Trading',limit:1000,...(cursor&&{cursor})});
    symbols.push(...page.list.filter(i=>i.quoteCoin==='USDT'&&i.contractType==='LinearPerpetual').map(i=>i.symbol));
    cursor=page.nextPageCursor;
  }while(cursor);
  if(!symbols.length)throw Error('Empty Bybit instrument page');
  return [...new Set(symbols)];
}

async function scanSymbols(symbols,hours){
  const found=[], failures=[];
  let index=0;
  await Promise.all(Array.from({length:10},async()=>{
    while(index<symbols.length){
      const symbol=symbols[index++];
      try{
        const rows=await candles('kline',symbol,60,hours[0]-49*HOUR,hours.at(-1));
        for(const e of detectImpulses(rows,hours[0]-DAY,false,variant.minTurnover)){
          if(e.time>=hours[0])found.push({...e,symbol,mode:'H1',bars:[],marks:[],funding:[]});
        }
      }catch(error){
        failures.push({symbol,error:error.message});
      }
    }
  }));
  return {found,failures};
}

async function scan(hours){
  const symbols=await listSymbols();
  const first=await scanSymbols(symbols,hours);
  if (!first.failures.length) return {...first,symbolCount:symbols.length};

  const retry=await scanSymbols(first.failures.map(({symbol})=>symbol),hours);
  if (retry.failures.length===symbols.length) {
    throw Error('Hourly scan failed for all '+symbols.length+' symbols. '+retry.failures[0].error);
  }
  return {found:[...first.found,...retry.found],failures:retry.failures,symbolCount:symbols.length};
}

async function advance(previous, cutoff){
  const data=structuredClone(previous);
  data.entriesPaused=forcePause || await lstat(path+'.pause-entries').then(
    ()=>true,error=>{
      if(error.code==='ENOENT')return false;
      console.error(JSON.stringify({cutoff,state:'PAUSE FILE ERROR',error:error.message}));
      return true;
    },
  );
  const closedHour=Math.floor(cutoff/HOUR)*HOUR;
  if(closedHour>data.lastHour){
    const from=Math.max(data.lastHour+HOUR,closedHour-DAY);
    const {found,failures,symbolCount}=await scan([from,closedHour]);
    data.lastHourlyScan={
      from,to:closedHour,symbolCount,succeeded:symbolCount-failures.length,
      failedSymbols:failures.map(({symbol})=>symbol).sort(),
    };
    data.events.push(...found);
    data.events.sort((a,b)=>a.time-b.time||a.symbol.localeCompare(b.symbol));
    data.errors.push(...failures.map(error=>({...error,time:cutoff,state:'SCAN ERROR'})));
    data.lastHour=closedHour;
  }
  const newCandidates=[];
  const open=new Map(data.paper?.result.open.map(p=>[p.symbol+'/'+p.impulse,p]));
  for(const event of data.events){
    const id=event.symbol+'/'+event.time;
    if(!open.has(id)&&(!event.candidate&&cutoff>event.time+DAY+STEP||event.candidate&&event.finished))continue;
    const from=event.bars.length?event.bars.at(-1)[0]+STEP:event.time;
    if(from>=cutoff)continue;
    const [bars,marks,rates]=await Promise.all([
      candles('kline',event.symbol,5,from,cutoff),candles('mark-price-kline',event.symbol,5,from,cutoff),
      pumpFundingHistory(event.symbol,from,cutoff),
    ]);
    const continuous=rows=>rows.length===(cutoff-from)/STEP&&rows.every((r,i)=>r[0]===from+i*STEP);
    if(!continuous(bars)||!continuous(marks))throw Error('Incomplete open-impulse history: '+id);
    const position=open.get(id);
    if(position) await assertLatestPumpFunding(event.symbol,Math.max(from,position.entryTime+STEP),cutoff,rates);
    event.bars.push(...bars);
    event.marks.push(...marks);
    event.funding.push(...rates);
    if(!event.candidate){
      const signal=confirmPullback(event,event.bars,variant.level,variant.retest);
      // A missed confirmation is never backfilled as a paper entry.
      if(!data.entriesPaused && signal?.signalTime===cutoff-STEP){
        const tiers=await request('risk-limit',{symbol:event.symbol});
        const candidate={time:signal.signalTime,
          atr:technical([...await candles('kline',event.symbol,5,event.time-100*STEP,event.time),...event.bars.slice(0,signal.index)]).atr,
          tiers:tiers.list.map(r=>({limit:Number(r.riskLimitValue),rate:Number(r.maintenanceMargin),
            deduction:Number(r.mmDeduction),maxLeverage:Number(r.maxLeverage)}))};
        newCandidates.push({event,candidate});
      }
    }
  }
  const fresh = pumpMonitorCutoff(Date.now())===cutoff;
  data.staleEntriesSkipped = (data.staleEntriesSkipped ?? 0) + (fresh ? 0 : newCandidates.length);
  if (fresh) {
    for (const {event,candidate} of newCandidates) event.candidate=candidate;
  }
  const candidates=data.events.filter(e=>e.candidate).map(e=>({
    symbol:e.symbol,impulse:e.time,base:e.base,peak:e.peak,turnover:e.turnover,mmr:0.05,...e.candidate,
    bars:new Map(e.bars.map(r=>[r[0],r])),marks:new Map(e.marks.map(r=>[r[0],r])),funding:new Map(e.funding),
  })).sort((a,b)=>a.time-b.time||a.symbol.localeCompare(b.symbol));
  data.paper=pumpPaperCheckpoint({start:data.start,cutoff,variant,events:data.events,candidates,previous:data.paper});
  const stillOpen=new Set(data.paper.result.open.map(p=>p.symbol+'/'+p.impulse));
  for(const event of data.events)if(event.candidate)event.finished=!stillOpen.has(event.symbol+'/'+event.time);
  return data;
}

async function loadState() {
  let file;
  try {
    file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    if (!(await file.stat()).isFile()) throw Error('Файл состояния должен быть обычным файлом');
    return JSON.parse(await file.readFile('utf8'));
  } catch(error) {
    if(error.code!=='ENOENT')throw error;
    const start=Math.floor(Date.now()/STEP)*STEP;
    return {start,lastHour:Math.floor(start/HOUR)*HOUR,events:[],errors:[],paper:null};
  } finally {
    await file?.close();
  }
}

async function saveState(state) {
  const temp=await mkdtemp(join(parent,'.paper-pump-'));
  const temporaryFile=join(temp,'state.json');
  try {
    const file=await open(temporaryFile,'wx',0o600);
    try {
      await file.writeFile(JSON.stringify(state));
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporaryFile,path);
    const directory=await open(parent,'r');
    try { await directory.sync(); } finally { await directory.close(); }
  } finally {
    await rm(temp,{recursive:true,force:true});
  }
}

const lock=await open(path+'.lock',constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW|constants.O_NONBLOCK,0o600);
try {
  if (!(await lock.stat()).isFile()) throw Error('Файл блокировки должен быть обычным файлом');
  const result=spawnSync('flock',['-n','-E','75','3'],{stdio:['ignore','ignore','pipe',lock.fd]});
  if (result.error) {
    if (result.error.code==='ENOENT') throw Error('Для наблюдателя требуется flock из util-linux');
    throw result.error;
  }
  if (result.status===75) throw Error('Эту бумажную сессию уже записывает другой процесс');
  if (result.status!==0) throw Error('Не удалось заблокировать файл бумажной сессии');
  let data=await loadState();
  if (data.paper!==null) {
    const saved=readPumpPaperCheckpoint(data.paper);
    if (JSON.stringify(saved.variant)!==JSON.stringify(variant)) {
      throw Error('Конфигурация отличается от сохранённой. Укажите исходную конфигурацию или новый файл состояния');
    }
    if (saved.start!==data.start || saved.cutoff>Math.floor(Date.now()/STEP)*STEP) {
      throw Error('Временные отметки контрольной точки не совпадают с состоянием наблюдателя');
    }
  }
  do {
    const cutoff=pumpMonitorCutoff(Date.now());
    if(cutoff>=data.start&&cutoff>(data.paper?.cutoff??-1)){
      let updated, cycleError;
      try {
        updated=await advance(data,cutoff);
        delete updated.lastCycleError;
      } catch(error) {
        cycleError=error;
        const failure={time:Date.now(),cutoff,error:error.message,
          consecutive:(data.lastCycleError?.consecutive ?? 0)+1};
        console.error(JSON.stringify({state:'API OR CHECKPOINT ERROR',...failure}));
        updated={...data,lastCycleError:failure};
      }
      try {
        await saveState(updated);
        data=updated;
        if (!cycleError) console.log(JSON.stringify({cutoff,closed:data.paper.result.trades.length,
          open:data.paper.result.open.length,scanErrors:data.errors.length}));
      } catch(error) {
        console.error(JSON.stringify({cutoff,state:'STATE SAVE ERROR',error:error.message}));
        if(!values.watch)throw error;
      }
      if(cycleError && !values.watch)throw cycleError;
    }
    if(values.watch)await delay(20000);
  } while(values.watch);
} finally {
  await lock.close();
}
