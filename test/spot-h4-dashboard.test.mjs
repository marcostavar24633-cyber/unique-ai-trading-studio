import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {renderSpotH4Dashboard} from '../trading/spot-h4-dashboard.mjs';

test('dashboard renders an empty paper session and identifies paused entries',()=>{
  const html=renderSpotH4Dashboard({cash:50,equity:50,trades:[],position:null},{paused:true});
  assert.match(html,/Входы на паузе/);
  assert.match(html,/50 USDT/);
  assert.match(html,/Исполненных сделок пока нет/);
  assert.doesNotMatch(html,/<canvas/);
});

test('dashboard renders both series and escapes journal fields',()=>{
  const last=Date.UTC(2026,1,1);
  const html=renderSpotH4Dashboard({
    lastCutoff:last,cash:38,equity:51,position:null,performance:{maxDrawdownPct:2},
    trades:[{side:'SELL',symbol:'<img src=x onerror=alert(1)>',pnl:1,time:last,price:100}],
    equityHistory:[{cutoff:last-14400000,equity:50,benchmarkEquity:49.9},{cutoff:last,equity:51,benchmarkEquity:50.5}],
  });
  assert.match(html,/<canvas id="equity-chart"/);
  assert.match(html,/Ориентир BTC/);
  assert.match(html,/&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html,/<img/);
  assert.match(html,/2%/);
  let strokes=0;
  const context=new Proxy({},{
    get:(target,key)=>target[key]??(()=>{if(key==='stroke')strokes++;}),
  });
  const canvas={clientWidth:700,clientHeight:230,getContext:()=>context};
  const source=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  runInNewContext(source,{
    devicePixelRatio:1,document:{getElementById:()=>canvas},
    ResizeObserver:class{
      constructor(draw){this.draw=draw;}
      observe(){this.draw();}
    },
  });
  assert.equal(strokes,7);
});

test('local dashboard refreshes from disk and accepts only read requests',{timeout:5000},async t=>{
  const {spawn}=await import('node:child_process');
  const {once}=await import('node:events');
  const {mkdtemp,readFile,rm,writeFile}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {fileURLToPath}=await import('node:url');
  const dir=await mkdtemp(join(tmpdir(),'spot-dashboard-server-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const stateFile=join(dir,'state.json');
  const state={version:1,lastCutoff:0,cash:50,equity:50,position:null,trades:[],missedCandles:0};
  await writeFile(stateFile,JSON.stringify(state));
  const cli=fileURLToPath(new URL('../scripts/paper-spot-h4.mjs',import.meta.url));
  const server=spawn(process.execPath,[cli,stateFile,'--serve','0']);
  t.after(()=>server.kill());
  const [chunk]=await once(server.stdout,'data');
  const url=chunk.toString().trim();
  assert.match(url,/^http:\/\/127\.0\.0\.1:[0-9]+\/$/);
  const first=await fetch(url);
  assert.equal(first.status,200);
  assert.equal(first.headers.get('cache-control'),'no-store');
  assert.match(await first.text(),/http-equiv="refresh" content="30"/);
  const updated=JSON.stringify({...state,cash:51,equity:51});
  await writeFile(stateFile,updated);
  assert.match(await (await fetch(url)).text(),/51 USDT/);
  assert.equal((await fetch(url,{method:'HEAD'})).status,200);
  assert.equal((await fetch(url,{method:'POST'})).status,405);
  assert.equal((await fetch(url+'state.json')).status,404);
  assert.equal(await readFile(stateFile,'utf8'),updated);
  await writeFile(stateFile,'corrupt');
  const unavailable=await fetch(url);
  assert.equal(unavailable.status,503);
  assert.match(await unavailable.text(),/http-equiv="refresh" content="30"/);
});

test('dashboard shows stopped monitor, exact entry filters and comparable full weeks',()=>{
  const first=Date.UTC(2026,1,1,20), end=first+7*86400000;
  const html=renderSpotH4Dashboard({
    cash:50,equity:51,lastCutoff:end,position:null,trades:[],
    signals:[{symbol:'BTCUSDT',close:105,fast:100,slow:110}],
    weekly:[{cutoff:first,equity:50,benchmarkEquity:50,missedCandles:0},
      {cutoff:end,equity:51,benchmarkEquity:50.5,missedCandles:0}],
  },{health:{ok:false,problems:['MONITOR STOPPED'],entriesPaused:true}});
  assert.match(html,/Монитор остановлен · Входы на паузе/);
  assert.match(html,/BTCUSDT<\/td><td class="gain">Да<\/td><td class="muted">Нет<\/td><td class="muted">Нет/);
  assert.match(html,/<td>2%<\/td><td>1%<\/td><td>1 п.п./);
});
