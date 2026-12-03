import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {validateSnapshot} from '../trading/candles.mjs';
import {backtestPump} from '../trading/pump-backtest.mjs';

const [path,...extra]=process.argv.slice(2);
if(!path||extra.length) throw new Error('Usage: node scripts/compare-pump-history.mjs <bybit-linear-history.json>');
const input=await readFile(path);
const {source,datasets}=JSON.parse(input);
const duration=300000;
if(source!=='Bybit Linear'||!Array.isArray(datasets)||!datasets.length) throw new Error('Invalid history export');
const seen=new Set();
const end=datasets[0].end,start=datasets[0].start;
if(!Number.isSafeInteger(end)||end>Date.now()||!Number.isSafeInteger(start)||start>=end) throw new Error('Invalid history range');
const histories=datasets.map(d=>{
 if(d.source!==source||d.interval!=='5m'||d.start!==start||d.end!==end||
 !/^[A-Z0-9]{2,30}$/.test(d.symbol)||seen.has(d.symbol)||!Array.isArray(d.rows)||
 d.rows.length!==(end-start)/duration||d.rows.length<1000||d.rows[0][0]!==start)
 throw new Error('Invalid dataset: '+d.symbol);
 seen.add(d.symbol);
 validateSnapshot(d.rows,duration,end,d.rows.length);
 return d;
});
const split=Math.floor(histories[0].rows.length*.7);
const candidates=[];
for(const pumpBars of [6,12,24]) for(const target of [.02,.04,.06]) for(const trailing of [.01,.02]){
 const config={pumpBars,target,trailing};
 const results=histories.map(d=>summarize(d.symbol,backtestPump(d.rows.slice(0,split),config)));
 candidates.push({config,results,net:results.reduce((s,r)=>s+r.net,0),trades:results.reduce((s,r)=>s+r.trades,0)});
}
function summarize(symbol,result){
 return {symbol,net:result.net,maxDrawdown:result.maxDrawdown,trades:result.trades.length,
 wins:result.trades.filter(t=>t.net>0).length,marginExits:result.trades.filter(t=>t.reason==='margin-threshold').length};
}
const eligible=candidates.filter(c=>c.trades>=20).sort((a,b)=>b.net-a.net);
const selected=eligible[0]??null;
const holdout=selected?histories.map(d=>summarize(d.symbol,backtestPump(d.rows.slice(split),selected.config))):[];
console.log(JSON.stringify({source,inputSha256:createHash('sha256').update(input).digest('hex'),
 start,end,splitTime:start+split*duration,candidates,selected,holdout,
 limitations:['Independent account per symbol, not a portfolio','No funding or exchange liquidation model','Holdout begins flat with fresh warmup','Minimum 20 training trades is a research filter, not evidence of profitability']},null,2));
