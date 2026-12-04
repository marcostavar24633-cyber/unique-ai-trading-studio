import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cli=fileURLToPath(new URL('../scripts/paper-spot-h4.mjs',import.meta.url));
test('spot paper status reports only complete weeks without missed candles',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-h4-status-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'state.json');
  const first=Date.parse('2025-12-07T20:00:00Z');
  const week=7*86400000;
  await writeFile(file,JSON.stringify({
    version:1,lastCutoff:first+3*week,cash:49,equity:51,position:null,status:'WAITING FOR SIGNAL',
    missedCandles:1,trades:[{side:'BUY'},{side:'SELL',pnl:3},{side:'SELL',pnl:-1}],
    weekly:[{cutoff:first,equity:50,benchmarkEquity:50,missedCandles:0},{cutoff:first+week,equity:51,benchmarkEquity:50.5,missedCandles:0},
      {cutoff:first+2*week,equity:49,missedCandles:1},{cutoff:first+3*week,equity:51,missedCandles:1}],
  }));
  const result=spawnSync(process.execPath,[cli,file,'--status'],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const report=JSON.parse(result.stdout);
  assert.equal(report.completedWeeks,2);
  assert.equal(report.weeksInProfit,2);
  assert.equal(report.closedTrades,2);
  assert.equal(report.tradeSummary.grossProfit,3);
  assert.equal(report.tradeSummary.grossLoss,1);
  assert.equal(report.tradeSummary.profitFactor,3);
  assert.equal(report.tradeSummary.lastClosed.pnl,-1);
  assert.equal(report.comparableWeeks,1);
  assert.equal(report.weeksAheadOfBenchmark,1);
  assert.ok(Math.abs(report.weeklyReturns[0].excessPct-1)<1e-10);
  assert.equal(report.weeklyReturns[1].benchmarkReturnPct,null);
  assert.equal(report.realizedPnl,2);
  assert.deepEqual(report.weeklyReturns.map(w=>w.weekEnded),[
    new Date(first+week).toISOString(),new Date(first+3*week).toISOString(),
  ]);
});

test('paper spot buys the leader, holds, and exits a missed signal without backfilling entries',async ()=>{
  const {H4,advanceSpotH4Paper,evaluateSpotH4Signal}=await import('../trading/spot-h4-paper.mjs');
  const start=Date.parse('2026-12-04T00:00:00Z');
  const initial={version:1,cash:50,position:null,lastCutoff:0,trades:[],missedCandles:0};
  const btc={symbol:'BTCUSDT',eligible:true,weekReturn:.05};
  const sol={symbol:'SOLUSDT',eligible:true,weekReturn:.1};
  const run=(state,cutoff,signals,late=30_000)=>advanceSpotH4Paper({
    state,cutoff,signals,quote:async()=>({bid:99,ask:100}),now:()=>cutoff+late,
  });
  const bought=await run(initial,start,[btc,sol]);
  assert.equal(bought.position.symbol,'SOLUSDT');
  assert.equal(bought.cash,37.5);
  assert.equal(initial.trades.length,0);
  assert.equal(await run(bought,start,[btc,sol]),bought);
  const held=await run(bought,start+H4,[btc,sol]);
  assert.equal(held.trades.length,1);
  const cutoff=start+3*H4;
  const closes=Array(43).fill(100).concat([80,130]);
  const rows=closes.map((close,i)=>[cutoff-(closes.length-i)*H4,0,0,0,close]);
  const recovered=evaluateSpotH4Signal('SOLUSDT',rows,held.lastCutoff);
  assert.ok(recovered.close>recovered.slow);
  assert.equal(recovered.exitSeen,true);
  const sold=await run(held,cutoff,[btc,recovered],180_000);
  assert.equal(sold.missedCandles,1);
  assert.equal(sold.position,null);
  assert.deepEqual(sold.trades.map(t=>t.side),['BUY','SELL']);
  assert.ok(Math.abs(sold.cash-50-sold.trades[1].pnl)<1e-10);
});

test('paper spot skips a signal when the entry window expires during the quote request',async ()=>{
  const {advanceSpotH4Paper}=await import('../trading/spot-h4-paper.mjs');
  const cutoff=Date.parse('2026-12-04T00:00:00Z');
  let now=cutoff+20_000;
  const next=await advanceSpotH4Paper({
    state:{cash:50,position:null,lastCutoff:0,trades:[],missedCandles:0},
    cutoff,signals:[{symbol:'BTCUSDT',eligible:true,weekReturn:.05}],now:()=>now,
    quote:async()=>{now=cutoff+121_000;return {bid:99,ask:100};},
  });
  assert.equal(next.status,'ENTRY WINDOW PASSED');
  assert.equal(next.cash,50);
  assert.equal(next.trades.length,0);
});

test('paper comparison keeps a fixed BTC holding and records the peak-to-trough drawdown',async ()=>{
  const {H4,advanceSpotH4Paper}=await import('../trading/spot-h4-paper.mjs');
  const start=Date.parse('2026-12-04T00:00:00Z');
  const initial={cash:50,position:null,lastCutoff:0,trades:[],missedCandles:0};
  const run=(state,cutoff,close,eligible,bid)=>advanceSpotH4Paper({
    state,cutoff,signals:[{symbol:'BTCUSDT',eligible,close,weekReturn:0}],
    quote:async()=>({bid,ask:100}),now:()=>cutoff+20_000,
  });
  const first=await run(initial,start,100,true,99);
  const high=await run(first,start+H4,120,false,120);
  const low=await run(high,start+2*H4,90,false,90);
  assert.equal(low.benchmark.startedAt,start);
  assert.equal(low.benchmark.quantity,first.benchmark.quantity);
  assert.equal(low.performance.peakEquity,high.equity);
  assert.ok(Math.abs(low.performance.maxDrawdownPct-100*(1-low.equity/high.equity))<1e-10);
  assert.ok(Math.abs(low.benchmark.equity-(37.5+first.benchmark.quantity*90*.9995*.999))<1e-10);
  assert.ok(Math.abs(low.benchmark.excessPct-(low.benchmark.strategyReturnPct-low.benchmark.returnPct))<1e-10);
});

test('invalid spot checkpoint fails before requesting exchange data and stays unchanged',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-h4-invalid-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'state.json');
  const input='{"version":1,"cash":-10}';
  await writeFile(file,input);
  const result=spawnSync(process.execPath,[cli,file],{encoding:'utf8'});
  assert.equal(result.status,1);
  assert.match(result.stderr,/Invalid paper H4 checkpoint/);
  const {readFile}=await import('node:fs/promises');
  assert.equal(await readFile(file,'utf8'),input);
});

test('spot paper status distinguishes API retry from a missing entry signal',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-h4-health-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'state.json');
  const fixture=join(dir,'unavailable.mjs');
  await writeFile(fixture,"globalThis.fetch = async () => { throw Error('simulated outage'); };");
  const cycle=spawnSync(process.execPath,['--import',fixture,cli,file],{encoding:'utf8'});
  assert.equal(cycle.status,1);
  const status=spawnSync(process.execPath,[cli,file,'--status'],{encoding:'utf8'});
  assert.equal(status.status,0,status.stderr);
  const report=JSON.parse(status.stdout);
  assert.equal(report.asOf,null);
  assert.equal(report.health,'RETRYING');
  assert.equal(report.lastError.message,'simulated outage');
  assert.equal(report.lastError.attempts,1);
  assert.equal(report.cash,50);
  await writeFile(fixture,`
    globalThis.fetch = async url => {
      const cutoff=Number(url.searchParams.get('end'))+1;
      const symbol=url.searchParams.get('symbol');
      const list=Array.from({length:1000},(_,i)=>[cutoff-(i+1)*14400000,100,100,100,100]);
      return Response.json({retCode:0,result:{symbol,list}});
    };
  `);
  const retry=spawnSync(process.execPath,['--import',fixture,cli,file],{encoding:'utf8'});
  assert.equal(retry.status,0,retry.stderr);
  const resumed=JSON.parse(spawnSync(process.execPath,[cli,file,'--status'],{encoding:'utf8'}).stdout);
  assert.equal(resumed.health,'CURRENT');
  assert.equal(resumed.lastError,null);
  assert.equal(resumed.status,'WAITING FOR SIGNAL');
  assert.equal(resumed.closedTrades,0);
});

test('pause blocks fresh entries but closes an existing paper position',async ()=>{
  const {H4,advanceSpotH4Paper}=await import('../trading/spot-h4-paper.mjs');
  const cutoff=Date.parse('2026-12-04T00:00:00Z');
  const signal={symbol:'BTCUSDT',eligible:true,weekReturn:.05,close:100};
  const state={cash:50,equity:50,position:null,lastCutoff:0,trades:[],missedCandles:0};
  const quote=async()=>({bid:99,ask:100});
  const first=await advanceSpotH4Paper({state,cutoff,signals:[signal],quote,now:()=>cutoff+20_000});
  const paused=await advanceSpotH4Paper({
    state:first,cutoff:cutoff+H4,signals:[{...signal,exitSeen:true}],quote,
    now:()=>cutoff+H4+20_000,entriesPaused:async()=>true,
  });
  assert.equal(paused.position,null);
  assert.deepEqual(paused.trades.map(t=>t.side),['BUY','SELL']);
  assert.equal(await advanceSpotH4Paper({state:paused,cutoff:cutoff+H4,signals:[signal],quote}),paused);
  let checks=0;
  const duringQuote=await advanceSpotH4Paper({
    state,cutoff,signals:[signal],quote,now:()=>cutoff+20_000,
    entriesPaused:async()=>++checks>1,
  });
  assert.equal(duringQuote.status,'ENTRIES PAUSED');
  assert.equal(duringQuote.position,null);
});

test('operator can pause and resume across CLI processes without rewriting trading state',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-h4-pause-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'state.json');
  const original=JSON.stringify({
    version:1,cash:50,equity:50,lastCutoff:0,position:null,trades:[],missedCandles:0,
  });
  await writeFile(file,original);
  const run=option=>{
    const report=spawnSync(process.execPath,[cli,file,option],{encoding:'utf8'});
    assert.equal(report.status,0,report.stderr);
    return JSON.parse(report.stdout);
  };
  assert.equal(run('--pause').paused,true);
  assert.equal(run('--pause').paused,true);
  assert.equal(run('--status').entryControl.paused,true);
  assert.equal(run('--resume').paused,false);
  assert.equal(run('--resume').paused,false);
  assert.equal(run('--status').entryControl.paused,false);
  const {readFile}=await import('node:fs/promises');
  assert.equal(await readFile(file,'utf8'),original);
});

test('SIGTERM cancels a quote request and releases the paper session without recording an outage',async t=>{
  const {spawn}=await import('node:child_process');
  const {once}=await import('node:events');
  const {readFile}=await import('node:fs/promises');
  const dir=await mkdtemp(join(tmpdir(),'spot-h4-stop-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'state.json');
  const original=JSON.stringify({
    version:1,cash:50,equity:50,lastCutoff:0,position:null,trades:[],missedCandles:0,
  });
  await writeFile(file,original);
  const fixture=join(dir,'waiting.mjs');
  await writeFile(fixture,`
    globalThis.fetch=async (url,{signal})=>{
      console.log('request pending');
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('request was not cancelled')),5_000);
        signal.addEventListener('abort',()=>{clearTimeout(timer);reject(signal.reason);},{once:true});
      });
    };
  `);
  const child=spawn(process.execPath,['--import',fixture,cli,file,'--watch']);
  t.after(()=>child.kill('SIGKILL'));
  const exited=once(child,'exit');
  await once(child.stdout,'data');
  child.kill('SIGTERM');
  assert.deepEqual(await exited,[0,null]);
  assert.equal(await readFile(file,'utf8'),original);
  const lock=spawnSync('flock',['-n',file+'.lock','true']);
  assert.equal(lock.status,0);
});

test('backup restores an open position and entry pause and refuses existing or altered files',async t=>{
  const {readFile}=await import('node:fs/promises');
  const dir=await mkdtemp(join(tmpdir(),'spot-h4-backup-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const source=join(dir,'source.json');
  const destination=join(dir,'restored.json');
  const archive=join(dir,'backup.json');
  const corrupt=join(dir,'altered.json');
  const fillTime=Date.UTC(2025,11,7,20);
  const state={version:1,cash:37.5,equity:51,lastCutoff:0,missedCandles:0,
    position:{symbol:'BTCUSDT',qty:12.5*.999/62500,cost:12.5,price:62500,time:fillTime},
    trades:[{side:'BUY',symbol:'BTCUSDT',cost:12.5,price:62500,time:fillTime}]};
  await writeFile(source,JSON.stringify(state));
  const run=(...args)=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});
  assert.equal(run(source,'--pause').status,0);
  assert.equal(run(source,'--backup',archive).status,0);
  assert.equal(run(source,'--backup',archive).status,1);
  const verification=run(archive,'--verify-backup');
  assert.equal(verification.status,0,verification.stderr);
  const checked=JSON.parse(verification.stdout);
  assert.equal(checked.verified,true);
  assert.equal(checked.paused,true);
  assert.equal(checked.position,'BTCUSDT');
  assert.equal(checked.equity,51);
  assert.equal(run(destination,'--restore',archive).status,0);
  assert.deepEqual(JSON.parse(await readFile(destination,'utf8')),state);
  const status=JSON.parse(run(destination,'--status').stdout);
  assert.equal(status.entryControl.paused,true);
  assert.equal(status.position.symbol,'BTCUSDT');
  assert.match(run(destination,'--restore',archive).stderr,/requires a new state file/);
  const edited=JSON.parse(await readFile(archive,'utf8'));
  edited.state.cash=40;
  await writeFile(corrupt,JSON.stringify(edited));
  const rejected=join(dir,'rejected.json');
  assert.match(run(rejected,'--restore',corrupt).stderr,/Invalid spot H4 backup/);
  await assert.rejects(readFile(rejected),{code:'ENOENT'});
  assert.match(run(corrupt,'--verify-backup').stderr,/Invalid spot H4 backup/);
});

test('scheduled archive creates distinct verified copies without changing the source',async t=>{
  const {readFile,readdir,stat}=await import('node:fs/promises');
  const dir=await mkdtemp(join(tmpdir(),'spot-h4-archive-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const stateFile=join(dir,'state.json');
  const destination=join(dir,'archives');
  const state=JSON.stringify({
    version:1,cash:50,equity:50,position:null,lastCutoff:0,trades:[],missedCandles:0,
  });
  await writeFile(stateFile,state);
  const run=()=>{
    const result=spawnSync(process.execPath,[cli,stateFile,'--archive',destination],{encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  const first=run(), second=run();
  assert.equal(first.verified,true);
  assert.equal(second.verified,true);
  assert.notEqual(first.backup,second.backup);
  assert.equal((await readdir(destination)).length,2);
  assert.equal((await stat(first.backup)).mode&0o777,0o600);
  assert.equal(await readFile(stateFile,'utf8'),state);
});

test('health check distinguishes a live monitor, a stale heartbeat and a stopped writer',async t=>{
  const {spawn}=await import('node:child_process');
  const {once}=await import('node:events');
  const dir=await mkdtemp(join(tmpdir(),'spot-h4-check-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'state.json');
  const fixture=join(dir,'health-watch.mjs');
  await writeFile(fixture,`
    globalThis.fetch=async url=>{
      const cutoff=Number(url.searchParams.get('end'))+1;
      const symbol=url.searchParams.get('symbol');
      const list=Array.from({length:1000},(_,i)=>[cutoff-(i+1)*14400000,100,100,100,100]);
      return Response.json({retCode:0,result:{symbol,list}});
    };
  `);
  const child=spawn(process.execPath,['--import',fixture,cli,file,'--watch']);
  t.after(()=>child.kill('SIGKILL'));
  const exited=once(child,'exit');
  await once(child.stdout,'data');
  const check=()=>{
    const result=spawnSync(process.execPath,[cli,file,'--check'],{encoding:'utf8'});
    return {code:result.status,...JSON.parse(result.stdout)};
  };
  const healthy=check();
  assert.equal(healthy.code,0);
  assert.equal(healthy.running,true);
  await writeFile(file+'.heartbeat',String(Date.now()-120_000));
  assert.deepEqual(check().problems,['MONITOR HEARTBEAT STALE']);
  child.kill('SIGTERM');
  assert.deepEqual(await exited,[0,null]);
  const stopped=check();
  assert.equal(stopped.code,1);
  assert.deepEqual(stopped.problems,['MONITOR STOPPED']);
});

test('CSV export pairs closed trades, preserves net profit and leaves an open position out',async t=>{
  const {readFile}=await import('node:fs/promises');
  const dir=await mkdtemp(join(tmpdir(),'spot-h4-csv-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'state.json');
  const start=Date.UTC(2026,1,1);
  const position={symbol:'SOLUSDT',price:100,qty:.1,cost:10};
  const state={version:1,cash:40,equity:50,lastCutoff:0,missedCandles:0,position,trades:[
    {side:'BUY',symbol:'BTCUSDT',time:start,price:50_000,cost:10},
    {side:'SELL',symbol:'BTCUSDT',time:start+4*3600000,price:52_000,pnl:.4},
    {side:'BUY',symbol:'SOLUSDT',time:start+8*3600000,price:100,cost:10},
  ]};
  const original=JSON.stringify(state);
  await writeFile(file,original);
  const exportCsv=()=>spawnSync(process.execPath,[cli,file,'--trades-csv'],{encoding:'utf8'});
  const exportResult=exportCsv();
  assert.equal(exportResult.status,0,exportResult.stderr);
  const [header,row,...extra]=exportResult.stdout.trim().split('\n');
  assert.match(header,/net_pnl_usdt/);
  assert.deepEqual(row.split(','),['BTCUSDT','2026-02-01T00:00:00.000Z','2026-02-01T04:00:00.000Z','50000','52000','10','0.4','4','4','','','','','','']);
  assert.deepEqual(extra,[]);
  assert.equal(await readFile(file,'utf8'),original);
  state.trades[1].symbol='SOLUSDT';
  await writeFile(file,JSON.stringify(state));
  const rejected=exportCsv();
  assert.equal(rejected.status,1);
  assert.equal(rejected.stdout,'');
  assert.match(rejected.stderr,/Inconsistent spot H4 trade journal/);
});

test('equity CSV records each processed H4 once, including sessions started before the export existed',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-h4-equity-csv-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'state.json');
  const fixture=join(dir,'equity-data.mjs');
  const cutoff=Date.UTC(2025,11,7,20);
  await writeFile(file,JSON.stringify({
    version:1,cash:50,equity:50,position:null,lastCutoff:cutoff-14400000,trades:[],missedCandles:0,
  }));
  await writeFile(fixture,`
    Date.now=()=>${cutoff}+30000;
    globalThis.fetch=async url=>{
      const end=Number(url.searchParams.get('end'))+1;
      const symbol=url.searchParams.get('symbol');
      const list=Array.from({length:1000},(_,i)=>[end-(i+1)*14400000,100,100,100,100]);
      return Response.json({retCode:0,result:{symbol,list}});
    };
  `);
  const run=(...options)=>{
    const result=spawnSync(process.execPath,['--import',fixture,cli,file,...options],{encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    return result.stdout.trim();
  };
  assert.equal(run('--equity-csv').split('\n').length,1);
  run();
  run();
  const [,row,...rest]=run('--equity-csv').split('\n');
  const [stamp,cash,equity,benchmark,drawdown,missed]=row.split(',');
  assert.equal(stamp,'2025-12-07T20:00:00.000Z');
  assert.equal(Number(cash),50);
  assert.equal(Number(equity),50);
  assert.ok(Number(benchmark)>49.9&&Number(benchmark)<50);
  assert.equal(Number(drawdown),0);
  assert.equal(Number(missed),0);
  assert.deepEqual(rest,[]);
});

test('monitor persists audited buy and sell fills across separate runs',async t=>{
  const {readFile}=await import('node:fs/promises');
  const dir=await mkdtemp(join(tmpdir(),'spot-h4-fills-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'state.json');
  const fixture=join(dir,'fills.mjs');
  const cutoff=Date.UTC(2025,11,7,20), H4=14400000;
  async function cycle(time,sell){
    await writeFile(fixture,`
      Date.now=()=>${time}+30000;
      globalThis.fetch=async url=>{
        const symbol=url.searchParams.get('symbol');
        const end=Number(url.searchParams.get('end'))+1;
        if(url.pathname.endsWith('/tickers')){
          return Response.json({retCode:0,result:{list:[{symbol,bid1Price:'80',ask1Price:'121'}]}});
        }
        const list=Array.from({length:1000},(_,i)=>{
          const close=symbol==='BTCUSDT'&&i===0?${sell?80:120}:100;
          return [end-(i+1)*${H4},close,close,close,close];
        });
        return Response.json({retCode:0,result:{symbol,list}});
      };
    `);
    const result=spawnSync(process.execPath,['--import',fixture,cli,file],{encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(await readFile(file,'utf8'));
  }
  const bought=await cycle(cutoff,false);
  assert.equal(bought.position.symbol,'BTCUSDT');
  const [entry]=bought.trades;
  assert.equal(entry.quotePrice,121);
  assert.equal(entry.feeUsdt,.0125);
  assert.ok(entry.price>entry.quotePrice&&entry.slippageUsdt>0);
  const closed=await cycle(cutoff+H4,true);
  assert.equal(closed.position,null);
  assert.equal(closed.trades.length,2);
  const exit=closed.trades[1];
  assert.equal(exit.quotePrice,80);
  assert.ok(exit.price<exit.quotePrice&&exit.slippageUsdt>0);
  assert.ok(Math.abs(closed.cash-50-exit.pnl)<1e-10);
  const csv=spawnSync(process.execPath,[cli,file,'--trades-csv'],{encoding:'utf8'});
  assert.equal(csv.status,0,csv.stderr);
  const [header,row]=csv.stdout.trim().split('\n').map(line=>line.split(','));
  assert.equal(Number(row[header.indexOf('entry_quote')]),121);
  assert.equal(Number(row[header.indexOf('exit_fee_usdt')]),exit.feeUsdt);
});

test('ledger audit reconstructs PnL and detects a balance edited to match a wrong trade result',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-h4-audit-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'state.json');
  const time=Date.UTC(2026,1,1);
  const cost=12.5, entry=100, exit=110;
  const qty=cost*.999/entry;
  const pnl=qty*exit*.999-cost;
  const state={version:1,cash:50+pnl,equity:50+pnl,position:null,lastCutoff:0,missedCandles:0,
    trades:[{side:'BUY',symbol:'BTCUSDT',time,price:entry,cost},
      {side:'SELL',symbol:'BTCUSDT',time:time+14400000,price:exit,pnl}]};
  const check=async()=>{
    await writeFile(file,JSON.stringify(state));
    const result=spawnSync(process.execPath,[cli,file,'--audit'],{encoding:'utf8'});
    return {status:result.status,...JSON.parse(result.stdout)};
  };
  assert.equal((await check()).status,0);
  state.trades[1].pnl+=1;
  state.cash+=1;
  state.equity+=1;
  const mismatched=await check();
  assert.equal(mismatched.status,1);
  assert.deepEqual(mismatched.issues.map(issue=>issue.code),['CLOSED PNL MISMATCH','CASH MISMATCH','EQUITY MISMATCH']);
  state.trades.pop();
  state.position={symbol:'BTCUSDT',time,price:entry,cost,qty};
  state.cash=50-cost;
  assert.equal((await check()).status,0);
  state.position.qty*=2;
  assert.deepEqual((await check()).issues.map(issue=>issue.code),['OPEN POSITION MISMATCH']);
});

test('monitor and restore reject an inconsistent ledger before changing state',async t=>{
  const {createHash}=await import('node:crypto');
  const {readFile}=await import('node:fs/promises');
  const dir=await mkdtemp(join(tmpdir(),'spot-h4-guard-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'state.json');
  const fixture=join(dir,'network.mjs');
  const state={version:1,cash:42,equity:42,lastCutoff:0,missedCandles:0,position:null,trades:[]};
  const original=JSON.stringify(state);
  await writeFile(file,original);
  await writeFile(fixture,"globalThis.fetch=async()=>{console.log('unexpected fetch');throw Error('network');};");
  const boot=spawnSync(process.execPath,['--import',fixture,cli,file],{encoding:'utf8'});
  assert.equal(boot.status,1);
  assert.match(boot.stderr,/ledger reconciliation failed: CASH MISMATCH, EQUITY MISMATCH/);
  assert.equal(boot.stdout,'');
  assert.equal(await readFile(file,'utf8'),original);
  const check=JSON.parse(spawnSync(process.execPath,[cli,file,'--check'],{encoding:'utf8'}).stdout);
  assert.ok(check.problems.includes('LEDGER MISMATCH'));
  assert.equal(check.ledgerIssues.length,2);

  const payload={format:'treding-spot-h4',version:1,createdAt:new Date().toISOString(),paused:true,state};
  const checksum=createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const archive=join(dir,'archive.json'), target=join(dir,'restored.json');
  await writeFile(archive,JSON.stringify({...payload,checksum}));
  const restore=spawnSync(process.execPath,[cli,target,'--restore',archive],{encoding:'utf8'});
  assert.equal(restore.status,1);
  assert.match(restore.stderr,/ledger reconciliation failed/);
  await assert.rejects(readFile(target),{code:'ENOENT'});
  await assert.rejects(readFile(target+'.pause-entries'),{code:'ENOENT'});
});
