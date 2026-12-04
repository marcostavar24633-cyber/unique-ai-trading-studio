import {mkdir,readFile,writeFile,rename,rm} from 'node:fs/promises';
import {rsi,technical,structure} from '../trading/analytics.mjs';
import {DAY,STEP,FIB,depth,confirmPullback,detectImpulses} from '../trading/pump-pullback.mjs';
import {pumpMetrics,replayPump} from '../trading/pump-portfolio.mjs';

import {pumpPaperCheckpoint,validatePumpPaperVariant} from '../trading/pump-paper-session.mjs';

const directory = process.argv[2] ?? 'pump-data';
const output = process.argv[3] ?? 'pump-results';
const read = async file => JSON.parse(await readFile(file,'utf8'));
const paperVariant = process.argv[4]==='--paper' ? await read(process.argv[5]) : null;
if (paperVariant) validatePumpPaperVariant(paperVariant);
const manifest = await read(directory+'/manifest.json');
const windowsManifest = await read(directory+'/windows/manifest.json');
const {start,end} = manifest;
const events = [], candidates = new Map(), hourlyCoverage = {}, derivativeErrors = {};
for (const symbol of Object.keys(manifest.coverage)) {
  const {rows} = await read(directory+'/'+symbol+'.json');
  const gaps = rows.reduce((total,row,i) => total + (i ? (row[0]-rows[i-1][0])/3600000-1 : 0),0);
  hourlyCoverage[symbol] = {rows:rows.length,gaps,first:rows[0]?.[0],last:rows.at(-1)?.[0]};
  if (!windowsManifest[symbol]?.windows && !windowsManifest[symbol]?.errors.length && !detectImpulses(rows,start).length) continue;
  const bundle = await read(directory+'/windows/'+symbol+'.json');
  const derivatives = await read(directory+'/derivatives/'+symbol+'.json').catch(error=>{
    if(error.code!=='ENOENT')throw error;
    return {tiers:[],oi:[],errors:[]};
  });
  const {tiers,oi,errors}=derivatives;
  if(errors.length)derivativeErrors[symbol]=errors;
  const mmr = 0.05;
  function observe(event, mode, window) {
    const {time,peak,base,turnover,gain}=event;
    const series=window?.bars ?? [];
    const offset=series.findIndex(row=>row[0]===time);
    const post=offset>=0?series.slice(offset,offset+2*DAY/STEP):[];
    const gap=post.findIndex((row,i)=>row[0]!==time+i*STEP);
    if(gap>=0)post.length=gap;
    const day=post.slice(0,DAY/STEP);
    const pre=offset>=0?series.slice(Math.max(0,offset-100),offset):[];
    const snapshot=technical(pre);
    const volume=pre.at(-1)?.[5];
    const total=pre.slice(-20).reduce((sum,r)=>sum+r[5],0);
    const vwap=total?pre.slice(-20).reduce((sum,r)=>sum+r[6],0)/total:null;
    const levels=FIB.map(level=>{
      const hit=day.findIndex(r=>depth(event,r[3])>=level);
      const after=hit>=0?day.slice(hit+1):[];
      const continuation=after.some(row=>row[2]>peak);
      const falls=after.some(row=>row[3]<=base);
      return {level,minutes:hit<0?null:hit*5+5,continuation,falls,signal:confirmPullback(event,post,level,paperVariant?.retest)};
    });
    const funding=window?.funding.filter(row=>row[0]<=time).sort((a,b)=>a[0]-b[0]).at(-1)?.[1];
    const openInterest=oi.findLast(row=>row[0]<=time&&row[0]>=time-3600000)?.[1];
    const priorInterest=oi.findLast(row=>row[0]<=time-3600000&&row[0]>=time-7200000)?.[1];
    events.push({symbol,mode,time,peak,base,turnover,gain,openInterest,
      openInterestChange:priorInterest&&openInterest?openInterest/priorInterest-1:null,complete:day.length===DAY/STEP,
      observed:day.length*5,depth:day.length?Math.max(0,...day.map(r=>depth(event,r[3]))):null,
      peakRenewed:day.some(r=>r[2]>peak),baseBroken:day.some(r=>r[3]<=base),
      rsi:rsi(pre.map(r=>r[4])),atr:snapshot.atr,ema20:snapshot.e20,ema50:snapshot.e50,
      vwap,volume,relativeVolume:total>volume?volume/((total-volume)/19):null,
      structure:pre.length>=5?structure(pre).split('\n')[0]:null,funding,levels});
    if (mode!=='H1' || !window) return;
    const bars = new Map(series.map(row=>[row[0],row]));
    const marks = new Map(window.marks.map(row=>[row[0],row]));
    const rates = new Map(window.funding);
    for(const result of levels){
      if(!result.signal)continue;
      const at=result.signal.signalTime;
      const atr=technical(series.slice(Math.max(0,offset-100),offset+result.signal.index)).atr;
      if(!candidates.has(result.level)) candidates.set(result.level,[]);
      candidates.get(result.level).push({symbol,time:at,impulse:time,base,peak,turnover,atr,mmr,tiers,bars,marks,funding:rates});
    }
  }
  for(const event of detectImpulses(rows,start,false,paperVariant?.minTurnover)) observe(event,'H1',bundle.windows.find(w=>event.time>=w.from&&event.time<w.to));
  for(const window of bundle.windows){
    for(const event of detectImpulses(window.bars,start,true)) observe(event,'rolling60',window);
  }
}
events.sort((a,b)=>a.time-b.time||a.symbol.localeCompare(b.symbol));
const levels = {};
for(const mode of ['H1','rolling60']){
  const rows=events.filter(e=>e.mode===mode);
  levels[mode]=FIB.map((level,i)=>{
    const reached=rows.filter(e=>e.levels[i].minutes!==null);
    const completeReached=reached.filter(e=>e.complete);
    const continuation=completeReached.filter(e=>e.levels[i].continuation).length;
    return {level,impulses:rows.length,complete:rows.filter(e=>e.complete).length,reached:reached.length,
      hitRate:rows.some(e=>e.complete)?completeReached.length/rows.filter(e=>e.complete).length:null,
      continuation,continuationRate:completeReached.length?continuation/completeReached.length:null,
      falls:completeReached.filter(e=>e.levels[i].falls).length,
      noReversal:completeReached.filter(e=>!e.levels[i].signal).length,
      incomplete:rows.filter(e=>!e.complete).length};
  });
}
const features={};
const featureNames=['rsi','atrPct','priceVwap','priceEma20','relativeVolume','funding','openInterestChange','depth'];
for(const [group,renewed] of [['renewed',true],['notRenewed',false]]){
  const cases=events.filter(e=>e.mode==='H1'&&e.complete&&e.peakRenewed===renewed)
    .map(e=>({...e,atrPct:e.atr/e.base,priceVwap:e.vwap?e.peak/e.vwap-1:null,priceEma20:e.peak/e.ema20-1}));
  features[group]=Object.fromEntries(featureNames.map(key=>{
    const values=cases.map(e=>e[key]).filter(Number.isFinite).sort((a,b)=>a-b);
    return [key,{samples:values.length,median:values.length?values[Math.floor((values.length-1)/2)]:null}];
  }));
}
const dayCount=Math.round((end-start)/DAY);
const boundaries=[start,start+Math.floor(dayCount*0.5)*DAY,start+Math.floor(dayCount*0.75)*DAY,end];
const periods=['train','validation','test'];
const baseline={name:'baseline',level:0.382,tp:0.05,sl:0.03,timeLimit:DAY};
const grid=[baseline];
for(const level of FIB){
  for(const tp of [0.02,0.05,0.10,0.15,0.20])grid.push({name:'tp',level,tp});
  for(const activation of [0.01,0.03,0.05,0.075,0.10]){
    for(const distance of [0.005,0.01,0.02,0.03,0.05])grid.push({name:'trail',level,activation,distance});
  }
  grid.push({name:'atr',level,activation:0.03,atrMultiple:2});
  grid.push({name:'partial',level,activation:0.03,distance:0.03,partial:0.05});
  grid.push({name:'protective',level,activation:0.03,distance:0.03,sl:0.03});
  grid.push({name:'timed',level,activation:0.03,distance:0.03,timeLimit:DAY});
  grid.push({name:'emergency',level,activation:0.03,distance:0.03,emergency:0.08});
  for (const [allocation,maxPositions,exposure] of [[0.1,1,0.2],[0.2,2,0.4],[0.25,3,0.65]]) {
    grid.push({name:'portfolio',level,activation:0.03,distance:0.03,allocation,maxPositions,exposure});
  }
}
for(const list of candidates.values())list.sort((a,b)=>a.time-b.time||a.symbol.localeCompare(b.symbol));
if(paperVariant){
  const variant=paperVariant;
  const cutoff=process.argv[6]?Date.parse(process.argv[6]):end;
  if(cutoff>end)throw Error('Paper cutoff exceeds downloaded history');
  await mkdir(output,{recursive:true});
  const path=output+'/paper-checkpoint.json';
  const previous=await read(path).catch(error=>{
    if(error.code!=='ENOENT')throw error;
  });
  const checkpoint=pumpPaperCheckpoint({start,cutoff,variant,events,candidates:candidates.get(variant.level)??[],previous});
  const temp=path+'.'+process.pid+'.tmp';
  try {
    await writeFile(temp,JSON.stringify(checkpoint,null,2),{flag:'wx'});
    await rename(temp,path);
  } finally {
    await rm(temp,{force:true});
  }
  console.log(JSON.stringify({cutoff:checkpoint.cutoff,closed:checkpoint.result.trades.length,open:checkpoint.result.open.length}));
  process.exit(0);
}
function evaluate(variant,period) {
  const from=boundaries[period], to=boundaries[period+1];
  const list=(candidates.get(variant.level) ?? []).filter(c=>c.impulse>=from&&c.time<to);
  const result=replayPump(list,variant,to);
  return {metrics:pumpMetrics(result,from,to),trades:result.trades};
}
const trials=grid.map(variant=>({variant,train:evaluate(variant,0).metrics}));
const score=m=>m.capitalReturn-m.maxDrawdown;
const top=trials.filter(t=>t.variant.name!=='baseline'&&t.train.trades>=5)
  .sort((a,b)=>score(b.train)-score(a.train)).slice(0,10);
const familyLeaders = [...new Set(grid.map(v=>v.name))].map(name=> {
  const best = trials.filter(t=>t.variant.name===name)
    .sort((a,b)=>score(b.train)-score(a.train)).find(t=>t.train.trades>=5);
  return best ? {...best,validation:evaluate(best.variant,1).metrics} : {name,insufficient:true};
});
for(const t of top)t.validation=evaluate(t.variant,1).metrics;
const winner=top.filter(t=>t.validation.trades>=3).sort((a,b)=>score(b.validation)-score(a.validation))[0];
const reports=[baseline,...(winner?[winner.variant]:[])].map(variant=>({variant,periods:Object.fromEntries(periods.map((name,i)=>[name,evaluate(variant,i)]))}));
const ranking=[...new Set(events.filter(e=>e.mode==='H1').map(e=>e.symbol))].map(symbol=>{
  const rows=events.filter(e=>e.mode==='H1'&&e.symbol===symbol);
  const turnovers=rows.map(e=>e.turnover).sort((a,b)=>a-b);
  return {symbol,impulses:rows.length,meanTurnover:turnovers.reduce((a,b)=>a+b,0)/rows.length};
}).sort((a,b)=>b.meanTurnover-a.meanTurnover).slice(0,20);
function csv(rows,headers){
  const cell=value=>value==null?'':'"'+String(value).replaceAll('"','""')+'"';
  return headers.join(',')+'\n'+rows.map(row=>headers.map(key=>cell(row[key])).join(',')).join('\n')+'\n';
}
await mkdir(output,{recursive:true});
await writeFile(output+'/events.csv',csv(events.map(e=>({...e,time:new Date(e.time).toISOString(),
  ...Object.fromEntries(e.levels.flatMap(o=>[[`fib_${o.level}_minutes`,o.minutes],[`fib_${o.level}_renewed`,o.continuation],[`fib_${o.level}_fell`,o.falls]]))
})),['symbol','mode','time','base','peak','turnover','gain','complete','observed','depth','peakRenewed','baseBroken',
  'rsi','atr','ema20','ema50','vwap','volume','relativeVolume','structure','funding','openInterest','openInterestChange',...FIB.flatMap(f=>[`fib_${f}_minutes`,`fib_${f}_renewed`,`fib_${f}_fell`])]));
const trades=reports.flatMap(r=>Object.entries(r.periods).flatMap(([period,v])=>v.trades.map(t=>({...t,
  strategy:r.variant.name,period,entryTime:new Date(t.entryTime).toISOString(),exitTime:new Date(t.exitTime).toISOString()}))));
await writeFile(output+'/trades.csv',csv(trades,['strategy','period','symbol','entryTime','exitTime','entry','exit','margin','pnl','roi','mae','mfe','fundingPaid','reason']));
const stress=winner?evaluate({...winner.variant,slippage:0.0015},2).metrics:null;
await writeFile(output+'/metrics.json',JSON.stringify({manifest,windowsManifest,hourlyCoverage,derivativeErrors,boundaries,ranking,levels,features,trials,top,familyLeaders,reports,stress},null,2));
console.log(JSON.stringify({period:new Date(start)+' — '+new Date(end),symbols:manifest.instruments,levels,ranking,reports:reports.map(r=>({variant:r.variant,periods:Object.fromEntries(periods.map(p=>[p,r.periods[p].metrics]))})),stress},null,2));

const pct=value=>value==null?'—':(100*value).toFixed(2)+'%';
const number=value=>value==null?'—':value.toFixed(2);
const iso=time=>new Date(time).toISOString();
const completeDepths=events.filter(e=>e.mode==='H1'&&e.complete).map(e=>e.depth).sort((a,b)=>a-b);
const depthSummary=[0.1,0.25,0.5,0.75,0.9].map(p=>pct(completeDepths[Math.floor(p*(completeDepths.length-1))])).join(' / ');
const report=[
  '# Pump Pullback Continuation — историческое исследование',
  '',
  'Срез UTC — '+iso(start)+' → '+iso(end)+'. Данные Bybit V5, источник '+manifest.source+'.',
  'Инструменты — '+manifest.instruments+', выгружено H1 — '+Object.keys(manifest.coverage).length
    +', свечей H1 с прогревом — '+Object.values(manifest.coverage).reduce((a,b)=>a+b,0)+'.',
  'Ошибки H1/каталога — '+manifest.errors.length+'. Ошибки окон — '
    +Object.values(windowsManifest).reduce((sum,w)=>sum+w.errors.length,0)+'. Ошибки обогащения по символам — '+Object.keys(derivativeErrors).length+'.',
  'Наблюдений H1 со значением OI — '+events.filter(e=>e.mode==='H1'&&e.openInterest!=null).length+'.',
  '',
  '## Условия',
  '',
  'Рост закрытого окна ≥10% от открытия. Оборот ≥5 млн USDT за 24 часа, предшествующие началу импульса. Основание — открытие окна, вершина — его максимум. Перекрывающиеся и соседние пампы объединяются по времени, берётся первый обнаруженный. Скользящий час проверяется каждые 5 минут.',
  'Подтверждение LONG — после касания глубины закрытая зелёная M5 превышает максимум предыдущей M5. Отмена при потере основания, обновлении вершины до входа или истечении 24 часов. Вход — следующее открытие M5, с ограничением гэпа 1% к закрытию сигнальной свечи и лимитом участия 1% предыдущего оборота M5.',
  '',
  '## Откаты и продолжение за 24 часа',
  '',
  'Частоты рассчитаны по полностью наблюдаемым событиям. Падение — цена вернулась к основанию после касания. Обновление вершины и падение могут произойти в одном наблюдении. Обновление вершины в той же M5, что и первое касание, исключено из числителя.',
  'Квантили максимальной глубины H1 за 24 часа (10-й, 25-й, 50-й, 75-й, 90-й процентили) — '+depthSummary+'. Глубина более 100% означает пробой основания.',
  '',
  '| Окно | Уровень | Импульсы | Полные | Незавершённые | Касания всего | Частота касания | Обновление пика после касания | Падение после касания | Без подтверждения |',
  '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  ...Object.entries(levels).flatMap(([mode,rows])=>rows.map(r=>`| ${mode} | ${pct(r.level)} | ${r.impulses} | ${r.complete} | ${r.incomplete} | ${r.reached} | ${pct(r.hitRate)} | ${pct(r.continuationRate)} | ${r.falls} | ${r.noReversal} |`)),
  '',
  '## Индикаторы при закрытии H1',
  '',
  '| Показатель | С обновлением вершины | Без обновления |',
  '|---|---:|---:|',
  ...featureNames.map(key=>{
    const a=features.renewed[key],b=features.notRenewed[key];
    const format=['rsi','relativeVolume'].includes(key)?number:pct;
    return `| ${key} | ${format(a.median)} (n=${a.samples}) | ${format(b.median)} (n=${b.samples}) |`;
  }),
  '',
  '## Рейтинг H1 по среднему историческому обороту перед импульсом',
  '',
  '| Контракт | Импульсы | Оборот, млн USDT |','|---|---:|---:|',
  ...ranking.map(r=>`| ${r.symbol} | ${r.impulses} | ${number(r.meanTurnover/1e6)} |`),
  '',
  '## Результаты симуляции H1',
  '',
  'Границы обучения, валидации и теста (UTC) — '+boundaries.map(iso).join(' → ')+'.',
  'Сетка оценивается на обучении по доходности капитала минус максимальная просадка. До 10 вариантов с минимумом 5 закрытых сделок проходят на валидацию. Конфигурация выбирается среди вариантов с минимумом 3 закрытых сделок на валидации. После выбора используется отдельный тест.',
  '',
  '| Вариант | Сегмент | Закрыто | Цензурировано | Win rate | PF | P&L, USDT | Ожидание, USDT | Sharpe | Макс. просадка | MAE | MFE | Ликвидации | Доход на капитал | Доход на маржу |',
  '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  ...reports.flatMap(r=>Object.entries(r.periods).map(([period,{metrics:m}])=>
    `| ${r.variant.name} | ${period} | ${m.trades} | ${m.censored} | ${pct(m.winRate)} | ${number(m.profitFactor)} | ${number(m.net)} | ${number(m.expectancy)} | ${number(m.sharpe)} | ${pct(m.maxDrawdown)} | ${pct(m.medianMAE)} | ${pct(m.medianMFE)} | ${m.liquidations} | ${pct(m.capitalReturn)} | ${pct(m.marginReturn)} |`)),
  '',
  winner?'Выбранный набор параметров — `'+JSON.stringify(winner.variant)+'`. Доходность на тесте при проскальзывании 0,15% на сторону — '+pct(stress.capitalReturn)+'.':'По заданным критериям конфигурация для независимой проверки не выбрана.',
  'Одного исторического среза недостаточно для вывода об устойчивости. Реальные сделки не проводились.',
  '',
  '### Чувствительность и сравнение семейств',
  '',
  '| Семейство | Сделки на обучении | Доход на обучении | Сделки на валидации | Доход на валидации |','|---|---:|---:|---:|---:|',
  ...familyLeaders.map(t=>t.insufficient?`| ${t.name} | — | — | — | — |`:
    `| ${t.variant.name} | ${t.train.trades} | ${pct(t.train.capitalReturn)} | ${t.validation.trades} | ${pct(t.validation.capitalReturn)} |`),
  '',
  '## Модель и ограничения',
  '',
  'LONG, x5, виртуальный кошелёк 10 000 USDT, комиссия 0,055% и проскальзывание 0,05% на сторону. Сделки делят баланс и доступную маржу. Funding берётся из истории, переоценка и порог ликвидации используют M5 mark price. Внутри одной M5 учитывается неблагоприятный порядок касаний. Одновременные минимумы mark price разных монет дают консервативную оценку совместного падения.',
  'Уровни maintenance margin и скидка по уровням риска взяты из текущего справочника Bybit, где он доступен. Для отсутствующих уровней используется 5%. Маржинальная модель не воспроизводит все правила UTA, ликвидационный движок биржи и исторические изменения требований. Позиции на границе имеющихся данных переоцениваются и помечаются как цензурированные. P&L закрытых сделок исключает такие записи. Доход на капитал включает оценку позиций на границах данных.',
  'Состав рынка ограничен контрактами, возвращёнными API. Исторический фильтр ликвидности исключает будущий оборот. Отсутствие снятых с торгов инструментов, истории уровней маржи и полной истории OI может сместить результаты. Точные отметки, покрытие, ошибки запросов и распределение P&L лежат в metrics.json. Значения индикаторов, длительность и глубина каждого наблюдения лежат в events.csv.',
  'Шкала MAE/MFE в таблице — медиана. На выходной свече экстремумы могут включать движение после исполнения. Sharpe рассчитан по дневному marked-to-market и особенно чувствителен к коротким сегментам.',
  '',
  '## Воспроизведение',
  '',
  '```bash',
  'node --test',
  'node scripts/download-pump-history.mjs pump-data '+iso(end)+' '+dayCount,
  'node scripts/download-pump-windows.mjs pump-data',
  'node scripts/enrich-pump-history.mjs pump-data',
  'node scripts/research-pump-pullback.mjs pump-data pump-results',
  '```',
  '',
  'Код исследования — scripts/{download-pump-history,download-pump-windows,enrich-pump-history,research-pump-pullback}.mjs и trading/{bybit-pump-data,pump-pullback,pump-portfolio,pump-paper-session}.mjs. Тесты — test/pump-pullback.test.mjs. CI — .github/workflows/bybit-impulse-research.yml.',
];
await writeFile(output+'/REPORT.md',report.join('\n')+'\n');
