import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {pumpPaperCheckpoint} from '../trading/pump-paper-session.mjs';
import {HOUR,STEP,pumpMonitorCutoff} from '../trading/pump-pullback.mjs';

const exec=promisify(execFile);

test('paper observer preserves checkpoint on repeated API failures and clears the error after recovery',
  {skip:process.platform!=='linux'},async t=>{
  const directory=await mkdtemp(join(tmpdir(),'pump-observer-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));

  let catalogueAvailable=false, requests=0, failAllCandles=true, failSecondSymbol=false;
  const candleRequests=new Map();
  const server=createServer((request,response)=>{
    requests++;
    const url=new URL(request.url,'http://127.0.0.1');
    const instruments=url.pathname.endsWith('/instruments-info');
    const symbol=url.searchParams.get('symbol');
    response.setHeader('content-type','application/json');
    if (instruments) {
      const list=catalogueAvailable ? ['FIRSTUSDT','SECONDUSDT'].map(symbol=>({
        symbol,quoteCoin:'USDT',contractType:'LinearPerpetual',
      })) : [];
      response.end(JSON.stringify({retCode:0,result:{list}}));
      return;
    }
    const count=(candleRequests.get(symbol)??0)+1;
    candleRequests.set(symbol,count);
    const valid=!failAllCandles && (symbol==='FIRSTUSDT'||(!failSecondSymbol && count>1));
    response.end(JSON.stringify({retCode:0,result:{symbol,list:valid?[]:null}}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve())));

  const configPath=join(directory,'variant.json');
  const statePath=join(directory,'state.json');
  const clockPath=join(directory,'clock.mjs');
  const variant={level:0.382,tp:0.05};
  const now=Date.parse('2026-11-10T12:06:00Z');
  const cutoff=pumpMonitorCutoff(now);
  const start=cutoff-STEP;
  const paper=pumpPaperCheckpoint({start,cutoff:start,variant,events:[],candidates:[]});
  await Promise.all([
    writeFile(configPath,JSON.stringify(variant)),
    writeFile(clockPath,`Date.now = () => ${now};\n`),
    writeFile(statePath,JSON.stringify({
      start,lastHour:Math.floor(cutoff/HOUR)*HOUR-HOUR,events:[],errors:[],paper,
    })),
  ]);

  const run=(script,...args)=>exec(process.execPath,['--import',clockPath,
    fileURLToPath(new URL('../scripts/'+script,import.meta.url)),...args],{
    env:{...process.env,BYBIT_PUBLIC_BASE:'http://127.0.0.1:'+server.address().port},
    timeout:5000,
  });
  const observe=()=>run('paper-pump-monitor.mjs',statePath,configPath);
  const health=()=>run('paper-pump-status.mjs',statePath,'--health');

  const initialState=await readFile(statePath,'utf8');
  await writeFile(configPath,JSON.stringify({...variant,tp:0.04}));
  await assert.rejects(observe(),/Конфигурация отличается/);
  assert.equal(await readFile(statePath,'utf8'),initialState);

  await writeFile(configPath,JSON.stringify(variant));
  const corrupted=JSON.stringify({...JSON.parse(initialState),paper:{...paper,checksum:'damaged'}});
  await writeFile(statePath,corrupted);
  await assert.rejects(observe(),/действительной контрольной точки/);
  assert.equal(await readFile(statePath,'utf8'),corrupted);
  assert.equal(requests,0);
  await writeFile(statePath,initialState);

  await assert.rejects(observe(),/Empty Bybit instrument page/);
  await assert.rejects(observe(),/Empty Bybit instrument page/);
  const saved=JSON.parse(await readFile(statePath,'utf8'));
  assert.deepEqual(saved.paper,paper);
  assert.equal(saved.lastCycleError.consecutive,2);
  await assert.rejects(health(),error=>{
    assert.equal(error.code,2);
    const status=JSON.parse(error.stdout);
    assert.equal(status.monitor.lagCandles,1);
    assert.equal(status.monitor.lastCycleError.consecutive,2);
    return true;
  });

  catalogueAvailable=true;
  await assert.rejects(observe(),/Hourly scan failed for all 2 symbols/);
  const failedScan=JSON.parse(await readFile(statePath,'utf8'));
  assert.deepEqual(failedScan.paper,paper);
  assert.equal(failedScan.lastHour,saved.lastHour);
  assert.deepEqual(Object.fromEntries(candleRequests),{FIRSTUSDT:2,SECONDUSDT:2});

  failAllCandles=false;
  candleRequests.clear();
  const pausePath=statePath+'.pause-entries';
  await writeFile(pausePath,'');
  await observe();
  const status=JSON.parse((await health()).stdout);
  assert.deepEqual(Object.fromEntries(candleRequests),{FIRSTUSDT:1,SECONDUSDT:2});
  assert.equal(status.monitor.scanErrors,0);
  assert.equal(status.asOf,new Date(cutoff).toISOString());
  assert.equal(status.monitor.freshness,'current');
  assert.equal(status.monitor.lastCycleError,null);
  assert.equal(status.monitor.entriesPaused,true);
  assert.equal(JSON.parse(await readFile(statePath,'utf8')).paper.result.admission,0);

  await rm(pausePath);
  await writeFile(clockPath,`Date.now = () => ${now+STEP};\n`);
  await observe();
  assert.equal(JSON.parse((await health()).stdout).monitor.entriesPaused,false);

  failSecondSymbol=true;
  await writeFile(clockPath,`Date.now = () => ${now+HOUR};\n`);
  await observe();
  await assert.rejects(health(),error=>{
    assert.equal(error.code,2);
    const {monitor}=JSON.parse(error.stdout);
    assert.equal(monitor.freshness,'current');
    assert.equal(monitor.lastCycleError,null);
    assert.equal(monitor.lastHourlyScan.symbolCount,2);
    assert.equal(monitor.lastHourlyScan.succeeded,1);
    assert.deepEqual(monitor.lastHourlyScan.failedSymbols,['SECONDUSDT']);
    return true;
  });

  failSecondSymbol=false;
  await writeFile(clockPath,`Date.now = () => ${now+2*HOUR};\n`);
  await observe();
  const recovered=JSON.parse((await health()).stdout).monitor;
  assert.equal(recovered.lastHourlyScan.succeeded,2);
  assert.deepEqual(recovered.lastHourlyScan.failedSymbols,[]);

});
