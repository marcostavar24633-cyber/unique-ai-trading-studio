import {readFile,writeFile} from 'node:fs/promises';
import {validateSnapshot} from '../trading/candles.mjs';
// Input files: raw Bybit v5 kline response pages saved from an authorized data source.
const [output,...paths]=process.argv.slice(2);
if(!output||!paths.length)throw new Error('Usage: node scripts/import-pump-history.mjs output.json page1.json page2.json ...');
const groups=new Map(),duration=300000;
for(const path of paths){
 const body=JSON.parse(await readFile(path,'utf8'));
 const r=body.result;
 if(body.retCode!==0||r?.category!=='linear'||!/^[A-Z0-9]+USDT$/.test(r.symbol)||!Array.isArray(r.list)||!r.list.length)throw new Error('Invalid Bybit page: '+path);
 const group=groups.get(r.symbol)??new Map();
 for(const raw of r.list){
  if(!Array.isArray(raw)||raw.length<6||raw.slice(0,6).some(v=>typeof v!=='string'||!v.trim()))throw new Error('Invalid candle');
  const row=raw.slice(0,6).map(Number);
  const old=group.get(row[0]);
  if(old&&JSON.stringify(old)!==JSON.stringify(row))throw new Error('Conflicting candle');
  group.set(row[0],row);
 }
 groups.set(r.symbol,group);
}
const start=Math.max(...[...groups.values()].map(g=>Math.min(...g.keys())));
const end=Math.min(Math.floor(Date.now()/duration)*duration,...[...groups.values()].map(g=>Math.max(...g.keys())+duration));
const count=(end-start)/duration;
if(!Number.isSafeInteger(count)||count<1000)throw new Error('Insufficient common coverage');
const datasets=[...groups].map(([symbol,g])=>{
 const rows=[...g.values()].filter(r=>r[0]>=start&&r[0]<end).sort((a,b)=>a[0]-b[0]);
 if(rows.length!==count||rows[0][0]!==start)throw new Error('Incomplete history: '+symbol);
 validateSnapshot(rows,duration,end,count);
 return {source:'Bybit Linear',symbol,interval:'5m',start,end,rows};
});
await writeFile(output,JSON.stringify({source:'Bybit Linear',provenance:'User-supplied raw pages; source and interval not independently authenticated',datasets}),{flag:'wx'});
