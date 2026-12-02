import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

test('Demo holds its state lock while the local HTTP server runs', {skip:process.platform!=='linux',timeout:10000}, async()=>{
 const directory=await mkdtemp(join(tmpdir(),'trading-demo-lock-'));
 const holder=createServer().listen(0,'127.0.0.1');
 await once(holder,'listening');
 const port=holder.address().port;
 await new Promise(resolve=>holder.close(resolve));
 const script=fileURLToPath(new URL('../scripts/demo-terminal.mjs',import.meta.url));
 const preload='data:text/javascript,'+encodeURIComponent('setInterval(()=>globalThis.gc(),50).unref()');
 const launch=()=>spawn(process.execPath,['--expose-gc','--import',preload,script],{
  env:{...process.env,BYBIT_DEMO_API_KEY:'fixture',BYBIT_DEMO_API_SECRET:'fixture',
   TRADING_DEMO_EXECUTION:'1',TRADING_DEMO_STATE:join(directory,'demo.json'),
   TRADING_DEMO_PORT:String(port)},stdio:['ignore','pipe','pipe']
 });
 const children=[];
 try{
  const owner=launch();
  children.push(owner);
  const started=await Promise.race([
   once(owner.stdout,'data').then(([chunk])=>String(chunk)),
   once(owner,'exit').then(()=>{throw Error('Local Demo fixture failed to start');})
  ]);
  assert.match(started,/Локальный терминал Bybit Demo/);
  await delay(250);
  const contender=launch();
  children.push(contender);
  let stderr='';
  contender.stderr.setEncoding('utf8').on('data',chunk=>{stderr+=chunk;});
  const [code]=await once(contender,'close');
  assert.equal(code,1);
  assert.match(stderr,/Файл состояния занят/);
 }finally{
  await Promise.all(children.map(async child=>{
   if(child.exitCode!==null||child.signalCode!==null)return;
   const stopped=once(child,'exit');
   child.kill();
   await stopped;
  }));
  await rm(directory,{recursive:true,force:true});
 }
});
