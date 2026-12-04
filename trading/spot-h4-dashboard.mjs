import {spotH4EntryConditions,spotH4WeeklyReturns} from './spot-h4-paper.mjs';

const escapeHtml=value=>String(value).replace(/[&<>"']/g,char=>({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;',
})[char]);
const amount=value=>Number.isFinite(value)?value.toLocaleString('ru-RU',{maximumFractionDigits:2}):'—';
const quote=value=>Number.isFinite(value)?value.toLocaleString('ru-RU',{maximumFractionDigits:8}):'—';
const baku=new Intl.DateTimeFormat('ru-RU',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Baku'});
const stamp=time=>Number.isSafeInteger(time)&&time>0&&time<=8.64e15?baku.format(time):'—';

export function renderSpotH4Dashboard(state,{paused=false,health,refreshSeconds=0}={}){
  const closed=state.trades.filter(trade=>trade.side==='SELL');
  const history=(state.equityHistory??[]).filter(point=>Number.isSafeInteger(point?.cutoff)&&Number.isFinite(point.equity))
    .map(point=>[point.cutoff,point.equity,Number.isFinite(point.benchmarkEquity)?point.benchmarkEquity:null]);
  const messages={
    'MONITOR STOPPED':'Монитор остановлен',
    'MONITOR HEARTBEAT STALE':'Монитор не обновляет отметку активности',
    'H4 DATA OVERDUE':'Новая H4 ещё не обработана',
    'MARKET UPDATE ERROR':'Ошибка обновления Bybit',
    'ENTRY CONTROL ERROR':'Ошибка управления входами',
    'LEDGER MISMATCH':'Журнал сделок не сходится с балансом',
  };
  const notices=health?.problems.map(problem=>messages[problem]??'Ошибка мониторинга')??[];
  if(health?.entriesPaused??paused)notices.push('Входы на паузе');
  if(!notices.length)notices.push(health?.ok?'Монитор работает':'Снимок сессии');
  const signalRows=(state.signals??[]).map(signal=>{
    const verdicts=Object.values(spotH4EntryConditions(signal)).map(passed=>`<td class="${passed?'gain':'muted'}">${passed?'Да':'Нет'}</td>`).join('');
    return `<tr><td>${escapeHtml(signal.symbol??'—')}</td>${verdicts}</tr>`;
  }).join('');
  const percent=n=>Number.isFinite(n)?amount(n)+'%':'—';
  const weeks=spotH4WeeklyReturns(state).slice(-12).reverse().map(week=>
    `<tr><td>${stamp(week.weekEnded.getTime())}</td><td>${percent(week.returnPct)}</td><td>${percent(week.benchmarkReturnPct)}</td><td>${Number.isFinite(week.excessPct)?amount(week.excessPct)+' п.п.':'—'}</td></tr>`).join('');
  const position=state.position?escapeHtml(state.position.symbol):'Нет позиции';
  const tradeRows=state.trades.slice(-25).reverse().map(t=>`<tr><td>${stamp(t.time)}</td><td>${escapeHtml(t.symbol??'—')}</td><td>${t.side==='BUY'?'Покупка':t.side==='SELL'?'Продажа':'—'}</td><td>${quote(t.price)}</td><td class="${t.pnl>0?'gain':t.pnl<0?'loss':''}">${amount(t.pnl)}</td></tr>`).join('');
  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
${Number.isSafeInteger(refreshSeconds)&&refreshSeconds>0?`<meta http-equiv="refresh" content="${refreshSeconds}">`:''}
<title>BTC / SOL · Бумажная сессия</title>
<style>
:root{color-scheme:dark;--surface:#141b27;--line:#283348;--muted:#a5b1c6;--green:#57e4b7;--blue:#8ba9ff;--loss:#ffa6a1}
*{box-sizing:border-box}body{margin:0;background:#0d121c;color:#f1f5ff;font:15px system-ui,sans-serif}
main{width:min(1120px,100%);margin:auto;padding:clamp(18px,4vw,48px)}
header{display:flex;align-items:end;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:24px}
h1{font-size:clamp(26px,5vw,43px);margin:0;letter-spacing:-.04em}h2{font-size:17px;margin:0 0 14px}
p{margin:6px 0;color:var(--muted)}.status{border:1px solid var(--line);border-radius:20px;padding:7px 12px;color:var(--green)}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
article,section{background:var(--surface);border:1px solid var(--line);border-radius:15px;padding:17px}
article span{display:block;color:var(--muted);margin-bottom:8px}article strong{font-size:23px}
section{margin-top:14px}.legend{display:flex;gap:18px;color:var(--muted);margin-bottom:9px}
.legend span:before{content:'';display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:7px;background:var(--green)}
.legend span+span:before{background:var(--blue)}canvas{width:100%;height:230px;display:block}
.table{overflow:auto}table{width:100%;border-collapse:collapse;white-space:nowrap}th,td{text-align:left;padding:10px;border-bottom:1px solid var(--line)}
th{color:var(--muted);font-weight:500}.gain{color:var(--green)}.loss{color:var(--loss)}.muted{color:var(--muted)}
</style></head>
<body><main><header><div><h1>BTC / SOL · H4</h1><p>Бумажная сессия · ${stamp(state.lastCutoff)} по Баку</p></div><div class="status${health?.problems.length?' loss':''}">${notices.join(' · ')}</div></header>
<div class="stats">
<article><span>Капитал</span><strong>${amount(state.equity)} USDT</strong></article>
<article><span>Свободные средства</span><strong>${amount(state.cash)} USDT</strong></article>
<article><span>Макс. просадка</span><strong>${state.performance?amount(state.performance.maxDrawdownPct)+'%':'—'}</strong></article>
<article><span>Закрытые сделки</span><strong>${closed.length}</strong></article>
</div>
<section><h2>История капитала</h2>
${history.length>=2?`<div class="legend"><span>Стратегия</span><span>Ориентир BTC</span></div><canvas id="equity-chart" aria-label="График капитала в USDT" role="img"></canvas>`:'<p>Для графика нужны две сохранённые отметки H4.</p>'}
</section>
<section><h2>Условия входа</h2>${signalRows?`<div class="table"><table><thead><tr><th>Инструмент</th><th>Цена выше EMA 60</th><th>Цена выше EMA 300</th><th>EMA 60 выше EMA 300</th></tr></thead><tbody>${signalRows}</tbody></table></div>`:'<p>Сигналы ещё не рассчитаны.</p>'}</section>
<section><h2>Полные недели</h2>${weeks?`<div class="table"><table><thead><tr><th>Неделя завершилась</th><th>Стратегия</th><th>Ориентир BTC</th><th>Разница</th></tr></thead><tbody>${weeks}</tbody></table></div>`:'<p>Полных недель пока нет.</p>'}</section>
<section><h2>Позиция</h2><p>${position}${state.position?' · цена входа '+quote(state.position.price)+' USDT':''}</p></section>
<section><h2>Журнал исполнений</h2>${tradeRows?`<div class="table"><table><thead><tr><th>Время по Баку</th><th>Инструмент</th><th>Сторона</th><th>Цена</th><th>Результат, USDT</th></tr></thead><tbody>${tradeRows}</tbody></table></div>`:'<p>Исполненных сделок пока нет.</p>'}</section>
</main>
<script>
const data=${JSON.stringify(history)};
const canvas=document.getElementById('equity-chart');
if(canvas){
  const draw=()=>{
    const width=canvas.clientWidth,height=canvas.clientHeight,ratio=devicePixelRatio||1;
    canvas.width=width*ratio;canvas.height=height*ratio;
    const ctx=canvas.getContext('2d');ctx.scale(ratio,ratio);
    let min=Infinity,max=-Infinity;
    for(const point of data)for(const value of point.slice(1))if(value!==null){min=Math.min(min,value);max=Math.max(max,value);}
    const pad=Math.max((max-min)*.1,.02), left=54,right=width-12,top=12,bottom=height-28;
    const first=data[0][0],last=data.at(-1)[0];
    const x=time=>left+(right-left)*(time-first)/Math.max(1,last-first);
    const y=value=>bottom-(bottom-top)*(value-min+pad)/(max-min+2*pad);
    ctx.font='11px system-ui';ctx.textBaseline='middle';
    for(let i=0;i<5;i++){
      const value=min-pad+(max-min+2*pad)*i/4, v=y(value);
      ctx.strokeStyle='#283348';ctx.beginPath();ctx.moveTo(left,v);ctx.lineTo(right,v);ctx.stroke();
      ctx.fillStyle='#a5b1c6';ctx.fillText(value.toFixed(2),3,v);
    }
    for(const [index,color] of [[1,'#57e4b7'],[2,'#8ba9ff']]){
      ctx.strokeStyle=color;ctx.lineWidth=2;ctx.beginPath();
      let previous=null;
      for(const row of data){
        if(row[index]===null){previous=null;continue;}
        const point=[x(row[0]),y(row[index])];
        if(previous===null||row[0]-previous>14400000)ctx.moveTo(...point);else ctx.lineTo(...point);
        previous=row[0];
      }
      ctx.stroke();
    }
    const format=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',timeZone:'Asia/Baku'});
    ctx.fillStyle='#a5b1c6';ctx.textAlign='left';ctx.fillText(format.format(first),left,height-9);
    ctx.textAlign='right';ctx.fillText(format.format(last),right,height-9);
  };
  new ResizeObserver(draw).observe(canvas);
}
</script></body></html>`;
}
