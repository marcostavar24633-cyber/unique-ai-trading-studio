import {readFile,writeFile,rename,open,mkdir,lstat,unlink,mkdtemp,link,rm} from 'node:fs/promises';
import {dirname,resolve,join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {H4,evaluateSpotH4Signal,advanceSpotH4Paper,spotH4EntryConditions,spotH4WeeklyReturns,spotH4Symbols as symbols,pairSpotH4Trades,auditSpotH4Ledger} from '../trading/spot-h4-paper.mjs';
import {renderSpotH4Dashboard} from '../trading/spot-h4-dashboard.mjs';
const [path,option,optionArg,...extra]=process.argv.slice(2);
const archiveMode=['--backup','--restore','--archive'].includes(option);
const serve=option==='--serve';
const readOnlyActions=['--status','--check','--audit','--trades-csv','--equity-csv','--dashboard','--verify-backup'];
if(!path||extra.length||(archiveMode?!optionArg:(!serve&&optionArg)||
   (option&&!['--watch','--pause','--resume','--serve',...readOnlyActions].includes(option)))){
  throw Error('Usage: paper-spot-h4.mjs STATE.json [--watch|--status|--check|--audit|--trades-csv|--equity-csv|--dashboard|--serve [PORT]|--pause|--resume|--backup ARCHIVE|--restore ARCHIVE|--archive DIR] or ARCHIVE --verify-backup');
}
const archivePath=optionArg;
const stateFile=resolve(path), tempFile=stateFile+'.tmp', heartbeatFile=stateFile+'.heartbeat';
const cutoffNow=()=>Math.floor((Date.now()-20000)/H4)*H4;
const pauseFile=stateFile+'.pause-entries';
async function entryControl(){
  try{
    await lstat(pauseFile);
    return {paused:true,error:null};
  }catch(error){
    if(error.code==='ENOENT')return {paused:false,error:null};
    return {paused:true,error:error.message};
  }
}
if(option==='--pause'||option==='--resume'){
  validateState(JSON.parse(await readFile(stateFile,'utf8')));
  if(option==='--pause'){
    try{
      await (await open(pauseFile,'wx',0o600)).close();
    }catch(error){if(error.code!=='EEXIST')throw error;}
  }else{
    try{await unlink(pauseFile);}catch(error){if(error.code!=='ENOENT')throw error;}
  }
  console.log(JSON.stringify(await entryControl()));
  process.exit(0);
}
function validateState(state){
  if(state?.version!==1||!Number.isSafeInteger(state.lastCutoff)||state.lastCutoff<0||
     state.lastCutoff%H4||state.lastCutoff>cutoffNow()||
     !Number.isFinite(state.cash)||state.cash<0||!Number.isFinite(state.equity)||state.equity<0||
     !Array.isArray(state.trades)||!Number.isSafeInteger(state.missedCandles)||state.missedCandles<0||
     (state.weekly!==undefined&&!Array.isArray(state.weekly))||
     (state.equityHistory!==undefined&&!Array.isArray(state.equityHistory))){
    throw Error('Invalid paper H4 checkpoint');
  }
  if(state.position!==null){
    const p=state.position;
    if(!symbols.includes(p?.symbol)||![p.qty,p.cost,p.price].every(n=>Number.isFinite(n)&&n>0)){
      throw Error('Invalid paper H4 position');
    }
  }
  return state;
}
function ledgerReport(state){
  try{return auditSpotH4Ledger(state);}
  catch(error){return {ok:false,issues:[{code:'INVALID TRADE JOURNAL',message:error.message}]};}
}
function requireReconciledState(state){
  const report=ledgerReport(state);
  if(!report.ok){
    throw Error('Spot H4 ledger reconciliation failed: '+report.issues.map(issue=>issue.code).join(', '));
  }
  return state;
}
async function save(state){
  await writeFile(tempFile,JSON.stringify(state,null,2),{mode:0o600});
  await rename(tempFile,stateFile);
}
function checksum(payload){
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}
async function publishNew(destination,value){
  const dir=await mkdtemp(join(dirname(destination),'.spot-h4-'));
  const temp=join(dir,'snapshot.json');
  try{
    await writeFile(temp,JSON.stringify(value,null,2),{flag:'wx',mode:0o600});
    await link(temp,destination);
  }finally{await rm(dir,{recursive:true,force:true});}
}
async function readBackup(path){
  const archive=JSON.parse(await readFile(path,'utf8'));
  const {checksum:claimed,...payload}=archive??{};
  if(payload.format!=='treding-spot-h4'||payload.version!==1||typeof payload.paused!=='boolean'||claimed!==checksum(payload)){
    throw Error('Invalid spot H4 backup checksum or format');
  }
  requireReconciledState(validateState(payload.state));
  return payload;
}
if(option==='--verify-backup'){
  const {state,createdAt,paused}=await readBackup(stateFile);
  console.log(JSON.stringify({verified:true,createdAt,paused,
    asOf:state.lastCutoff?new Date(state.lastCutoff):null,equity:state.equity,
    position:state.position?.symbol??null,closedTrades:state.trades.filter(t=>t.side==='SELL').length},null,2));
  process.exit(0);
}
if(option==='--backup'||option==='--archive'){
  const state=requireReconciledState(validateState(JSON.parse(await readFile(stateFile,'utf8'))));
  const control=await entryControl();
  if(control.error)throw Error(control.error);
  const payload={format:'treding-spot-h4',version:1,createdAt:new Date().toISOString(),paused:control.paused,state};
  let destination=resolve(archivePath);
  if(option==='--archive'){
    await mkdir(destination,{recursive:true,mode:0o700});
    const stamp=payload.createdAt.replaceAll(':','-');
    destination=join(destination,'spot-h4-'+stamp+'-'+randomUUID()+'.json');
  }
  await publishNew(destination,{...payload,checksum:checksum(payload)});
  if(option==='--archive')await readBackup(destination);
  console.log(JSON.stringify({backup:destination,paused:payload.paused,asOf:state.lastCutoff,
    ...(option==='--archive'&&{verified:true})}));
  process.exit(0);
}
async function writerIsRunning(){
  let handle;
  try{
    handle=await open(stateFile+'.lock','r');
    const result=spawnSync('flock',['-n','-E','75','3'],{stdio:['ignore','ignore','pipe',handle.fd]});
    if(result.error)throw result.error;
    if(result.status===75)return true;
    if(result.status===0)return false;
    throw Error('Unable to check paper session lock');
  }catch(error){
    if(error.code==='ENOENT')return false;
    throw error;
  }finally{await handle?.close();}
}
async function checkSessionHealth(state,problems=[]){
  let heartbeat=null;
  const running=await writerIsRunning();
  if(!running)problems.push('MONITOR STOPPED');
  try{heartbeat=Number(await readFile(heartbeatFile,'utf8'));}
  catch(error){if(error.code!=='ENOENT')throw error;}
  const now=Date.now();
  const heartbeatAgeMs=Number.isSafeInteger(heartbeat)&&heartbeat>0&&heartbeat<=now?now-heartbeat:null;
  if(running&&(heartbeatAgeMs===null||heartbeatAgeMs>90_000))problems.push('MONITOR HEARTBEAT STALE');
  if(state&&state.lastCutoff!==cutoffNow())problems.push('H4 DATA OVERDUE');
  if(state?.lastError)problems.push('MARKET UPDATE ERROR');
  const ledger=state?ledgerReport(state):null;
  if(ledger&&!ledger.ok)problems.push('LEDGER MISMATCH');
  const control=await entryControl();
  if(control.error)problems.push('ENTRY CONTROL ERROR');
  return {ok:problems.length===0,running,heartbeatAgeMs,problems,
    asOf:state?.lastCutoff?new Date(state.lastCutoff):null,lastError:state?.lastError??null,
    entriesPaused:control.paused,ledgerIssues:ledger?.issues??[]};
}
if(option==='--check'){
  const problems=[];
  let state=null;
  try{state=validateState(JSON.parse(await readFile(stateFile,'utf8')));}
  catch(error){problems.push(error.code==='ENOENT'?'NO CHECKPOINT':'INVALID CHECKPOINT');}
  const health=await checkSessionHealth(state,problems);
  console.log(JSON.stringify(health,null,2));
  process.exit(health.ok?0:1);
}
async function writeCsv(rows){
  const csv=rows.map(row=>row.join(',')).join('\n')+'\n';
  await new Promise((resolve,reject)=>process.stdout.write(csv,error=>error?reject(error):resolve()));
}
async function dashboard(refreshSeconds){
  const state=validateState(JSON.parse(await readFile(stateFile,'utf8')));
  const health=await checkSessionHealth(state);
  return renderSpotH4Dashboard(state,{health,refreshSeconds});
}
if(serve){
  const port=optionArg===undefined?8788:Number(optionArg);
  if(!Number.isInteger(port)||port<0||port>65535||!/^[0-9]+$/.test(optionArg??'8788')){
    throw Error('Dashboard port must be an integer from 0 to 65535');
  }
  const {createServer}=await import('node:http');
  const {once}=await import('node:events');
  const server=createServer(async (req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    if(req.headers.host!=='127.0.0.1:'+server.address().port){
      res.writeHead(421).end();
      return;
    }
    if(req.url!=='/'){
      res.writeHead(404).end();
      return;
    }
    if(req.method!=='GET'&&req.method!=='HEAD'){
      res.writeHead(405,{Allow:'GET, HEAD'}).end();
      return;
    }
    try{
      const html=await dashboard(30);
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(req.method==='HEAD'?undefined:html);
    }catch(error){
      console.error('Unable to render paper dashboard:',error.message);
      res.writeHead(503,{'Content-Type':'text/html; charset=utf-8','Retry-After':'30'})
        .end(req.method==='HEAD'?undefined:'<!doctype html><html lang="ru"><meta charset="utf-8"><meta http-equiv="refresh" content="30"><title>Бумажная сессия</title><p>Состояние бумажной сессии временно недоступно.</p></html>');
    }
  });
  server.listen(port,'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port+'/'));
  await once(server,'close');
  process.exit(0);
}else if(option==='--dashboard'){
  const html=await dashboard();
  await new Promise((resolve,reject)=>process.stdout.write(html,error=>error?reject(error):resolve()));
  process.exit(0);
}
if(option==='--equity-csv'){
  const state=validateState(JSON.parse(await readFile(stateFile,'utf8')));
  const rows=[['h4_close_utc','cash_usdt','equity_usdt','btc_benchmark_usdt','drawdown_pct','missed_h4_total']];
  let previous=0;
  for(const point of state.equityHistory??[]){
    if(!Number.isSafeInteger(point?.cutoff)||point.cutoff<=previous||point.cutoff>state.lastCutoff||point.cutoff%H4||
       ![point.cash,point.equity,point.drawdownPct].every(n=>Number.isFinite(n)&&n>=0)||
       (point.benchmarkEquity!==undefined&&(!Number.isFinite(point.benchmarkEquity)||point.benchmarkEquity<=0))||
       !Number.isSafeInteger(point.missedCandles)||point.missedCandles<0){
      throw Error('Invalid spot H4 equity history point');
    }
    rows.push([new Date(point.cutoff).toISOString(),point.cash,point.equity,point.benchmarkEquity??'',
      point.drawdownPct,point.missedCandles]);
    previous=point.cutoff;
  }
  await writeCsv(rows);
  process.exit(0);
}
if(option==='--audit'){
  const state=validateState(JSON.parse(await readFile(stateFile,'utf8')));
  const report=ledgerReport(state);
  await new Promise((resolve,reject)=>process.stdout.write(JSON.stringify(report,null,2)+'\n',error=>error?reject(error):resolve()));
  process.exit(report.ok?0:1);
}
if(option==='--trades-csv'){
  const state=validateState(JSON.parse(await readFile(stateFile,'utf8')));
  const rows=[['symbol','entry_time_utc','exit_time_utc','entry_price','exit_price',
    'cost_usdt','net_pnl_usdt','net_return_pct','holding_hours','entry_quote','exit_quote','entry_fee_usdt','exit_fee_usdt','entry_slippage_usdt','exit_slippage_usdt']];
  const optional=value=>Number.isFinite(value)&&value>=0?value:'';
  for(const {entry,exit} of pairSpotH4Trades(state).closed){
    rows.push([exit.symbol,new Date(entry.time).toISOString(),new Date(exit.time).toISOString(),
      entry.price,exit.price,entry.cost,exit.pnl,100*exit.pnl/entry.cost,(exit.time-entry.time)/3600000,
      optional(entry.quotePrice),optional(exit.quotePrice),optional(entry.feeUsdt),optional(exit.feeUsdt),
      optional(entry.slippageUsdt),optional(exit.slippageUsdt)]);
  }
  await writeCsv(rows);
  process.exit(0);
}
if(option==='--status'){
  const state=validateState(JSON.parse(await readFile(stateFile,'utf8')));
  const returns=spotH4WeeklyReturns(state);
  const closed=state.trades.filter(trade=>trade.side==='SELL');
  const profitable=closed.filter(trade=>trade.pnl>0);
  const losing=closed.filter(trade=>trade.pnl<0);
  const grossProfit=profitable.reduce((sum,t)=>sum+t.pnl,0);
  const grossLoss=-losing.reduce((sum,t)=>sum+t.pnl,0);
  const comparable=returns.filter(w=>w.excessPct!==null);
  console.log(JSON.stringify({
    asOf:state.lastCutoff?new Date(state.lastCutoff):null,
    lagCandles:state.lastCutoff?(cutoffNow()-state.lastCutoff)/H4:null,
    health:state.lastError?'RETRYING':state.lastCutoff===cutoffNow()?'CURRENT':'WAITING FOR UPDATE',
    lastError:state.lastError??null,entryControl:await entryControl(),
    status:state.status,cash:state.cash,equity:state.equity,position:state.position,
    signals:(state.signals??[]).map(signal=>({...signal,conditions:spotH4EntryConditions(signal)})),
    returnPct:100*(state.equity/50-1),
    performance:state.performance??null,equityHistoryPoints:state.equityHistory?.length??0,
    benchmark:state.benchmark?{
      startedAt:new Date(state.benchmark.startedAt),equity:state.benchmark.equity,
      returnPct:state.benchmark.returnPct,strategyReturnPct:state.benchmark.strategyReturnPct,
      excessPct:state.benchmark.excessPct,
    }:null,
    closedTrades:closed.length,realizedPnl:grossProfit-grossLoss,
    tradeSummary:{profitable:profitable.length,losing:losing.length,
      flat:closed.length-profitable.length-losing.length,grossProfit,grossLoss,
      profitFactor:grossLoss>0?grossProfit/grossLoss:null,lastClosed:closed.at(-1)??null},
    missedCandles:state.missedCandles,weeksInProfit:returns.filter(w=>w.returnPct>0).length,
    completedWeeks:returns.length,comparableWeeks:comparable.length,
    weeksAheadOfBenchmark:comparable.filter(w=>w.excessPct>0).length,
    weeklyReturns:returns,
  },null,2));
  process.exit(0);
}
await mkdir(dirname(stateFile),{recursive:true,mode:0o700});
const lock=await open(stateFile+'.lock','a',0o600);
const locked=spawnSync('flock',['-n','3'],{stdio:['ignore','ignore','pipe',lock.fd]});
if(locked.error)throw locked.error;
if(locked.status!==0)throw Error('Paper state is locked by another writer');
if(option==='--restore'){
  try{
    const {state:restored,paused}=await readBackup(resolve(archivePath));
    try{
      await lstat(stateFile);
      throw Error('Restore requires a new state file');
    }catch(error){if(error.code!=='ENOENT')throw error;}
    if(paused){
      try{await (await open(pauseFile,'wx',0o600)).close();}
      catch(error){if(error.code!=='EEXIST')throw error;}
    }
    await publishNew(stateFile,restored);
    console.log(JSON.stringify({restored:stateFile,asOf:restored.lastCutoff,entryControl:await entryControl()}));
  }finally{await lock.close();}
  process.exit(0);
}
const watch=option==='--watch';
const shutdown=new AbortController();
const stop=()=>shutdown.abort();
if(watch){
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
}
async function request(path,params){
  const url=new URL('/v5/market/'+path,'https://api.bybit.com');
  url.search=new URLSearchParams({category:'spot',...params});
  const response=await fetch(url,{signal:AbortSignal.any([AbortSignal.timeout(10000),shutdown.signal])});
  assert.ok(response.ok);
  const message=await response.json();
  assert.equal(message.retCode,0);
  return message.result;
}
async function signal(symbol,cutoff,exitSince){
  const result=await request('kline',{symbol,interval:240,end:cutoff-1,limit:1000});
  assert.equal(result.symbol,symbol);
  const rows=result.list.map(r=>r.map(Number)).reverse();
  assert.equal(rows.length,1000);
  assert.ok(rows.every((r,i)=>r[0]===cutoff-(rows.length-i)*H4&&Number.isFinite(r[4])&&r[4]>0));
  return evaluateSpotH4Signal(symbol,rows,exitSince);
}
async function quote(symbol){
  const result=await request('tickers',{symbol});
  const row=result.list.find(r=>r.symbol===symbol);
  const bid=Number(row?.bid1Price),ask=Number(row?.ask1Price);
  assert.ok(Number.isFinite(bid)&&bid>0&&Number.isFinite(ask)&&ask>=bid);
  return {bid,ask};
}
let state;
try{state=requireReconciledState(validateState(JSON.parse(await readFile(stateFile,'utf8'))));}catch(e){
  if(e.code!=='ENOENT')throw e;
  state={version:1,startedAt:Date.now(),cash:50,equity:50,status:"WAITING FOR FIRST CANDLE",position:null,lastCutoff:0,trades:[],missedCandles:0};
}
async function cycle(){
  const cutoff=cutoffNow();
  if(cutoff<=state.lastCutoff)return;
  const signals=await Promise.all(symbols.map(s=>signal(s,cutoff,state.position?.symbol===s?state.lastCutoff:cutoff)));
  const next=await advanceSpotH4Paper({state,cutoff,signals,quote,entriesPaused:async()=>(await entryControl()).paused});
  if(shutdown.signal.aborted)return;
  delete next.lastError;
  next.equityHistory??=[];
  next.equityHistory.push({cutoff,cash:next.cash,equity:next.equity,benchmarkEquity:next.benchmark?.equity,
    drawdownPct:100*(1-next.equity/next.performance.peakEquity),missedCandles:next.missedCandles});
  await save(next);
  state=next;
  console.log(JSON.stringify({cutoff:new Date(cutoff),status:state.status,cash:state.cash,equity:state.equity,position:state.position?.symbol??null,trades:state.trades.length}));
}
let lastHeartbeat=0;
try{
  do{
    try{
      const now=Date.now();
      if(watch&&now-lastHeartbeat>=40_000){
        await writeFile(heartbeatFile+'.tmp',String(now),{mode:0o600});
        await rename(heartbeatFile+'.tmp',heartbeatFile);
        lastHeartbeat=now;
      }
      await cycle();
    }catch(error){
      if(shutdown.signal.aborted)break;
      const failure={time:new Date().toISOString(),cutoff:new Date(cutoffNow()).toISOString(),
        message:error.message,attempts:(state.lastError?.attempts??0)+1};
      console.error(JSON.stringify(failure));
      const withFailure={...state,lastError:failure};
      try{
        await save(withFailure);
        state=withFailure;
      }catch(saveError){
        console.error('Unable to persist health status:',saveError.message);
      }
      if(!watch)throw error;
    }
    if(watch&&!shutdown.signal.aborted){
      try{await delay(20000,undefined,{signal:shutdown.signal});}
      catch(error){if(!shutdown.signal.aborted)throw error;}
    }
  }while(watch&&!shutdown.signal.aborted);
}finally{
  await lock.close();
  process.removeListener('SIGINT',stop);
  process.removeListener('SIGTERM',stop);
}
