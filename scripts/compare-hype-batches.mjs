import {readFile} from 'node:fs/promises';

const paths=process.argv.slice(2);
if(paths.length<2)throw Error('Usage: node scripts/compare-hype-batches.mjs <older/batch.json> <newer/batch.json> [...]');
const batches=await Promise.all(paths.map(async path=>JSON.parse(await readFile(path,'utf8'))));
batches.sort((a,b)=>a.start.localeCompare(b.start));
if(batches.some((batch,i)=>i>0&&batch.start<batches[i-1].end))throw Error('Archive periods overlap');
const key=({rule,filter,exit})=>[rule,filter,exit].join('/');
const indices=batches.map(batch=>new Map(batch.results.map(row=>[key(row.profile),row])));
if(indices.some(index=>index.size!==indices[0].size))throw Error('Profile sets differ');
const rows=[];
for(const [id] of indices[0]){
  const records=indices.map(index=>index.get(id));
  if(records.some(record=>!record))throw Error('Profile missing: '+id);
  const archives=records.map((record,i)=>({
    start:batches[i].start,end:batches[i].end,...record.base.stats,
    stressPnl:record.stress.stats.pnl,
  }));
  const positive=archives.every(a=>a.pnl>0);
  const survives=archives.every(a=>a.count>=50&&a.pnl>0&&a.withoutBest>0&&a.stressPnl>=0&&a.drawdown<=.10);
  rows.push({id,positive,survives,worstPnl:Math.min(...archives.map(a=>a.pnl)),archives});
}
rows.sort((a,b)=>b.worstPnl-a.worstPnl||a.id.localeCompare(b.id));
console.log(JSON.stringify({profiles:rows.length,positive:rows.filter(r=>r.positive).length,
  survives:rows.filter(r=>r.survives).length,rows},null,2));
