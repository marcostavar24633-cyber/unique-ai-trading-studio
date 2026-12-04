import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {candles,pumpFundingHistory} from '../trading/bybit-pump-data.mjs';
import {detectImpulses,DAY,HOUR,STEP,MIN_TURNOVER} from '../trading/pump-pullback.mjs';

const directory = process.argv[2] ?? 'pump-data';
const manifest = JSON.parse(await readFile(directory+'/manifest.json','utf8'));
await mkdir(directory+'/windows',{recursive:true});
const entries = Object.keys(manifest.coverage);
const coverage = {};
let index = 0;
await Promise.all(Array.from({length:8}, async () => {
  while (index < entries.length) {
    const symbol = entries[index++];
    const {rows,instrument} = JSON.parse(await readFile(directory+'/'+symbol+'.json','utf8'));
    const fixed = detectImpulses(rows,manifest.start);
    const ranges = [];
    let turnover = 0;
    for (let i=0;i<rows.length;i++) {
      if (i >= 2) turnover += rows[i-2][6];
      if (i >= 26) turnover -= rows[i-26][6];
      const row = rows[i], prev = rows[i-1];
      if (!prev || row[0] < manifest.start-HOUR) continue;
      const possible = Math.max(prev[2],row[2]) >= 1.1 * Math.min(prev[3],row[3]);
      const liquid = turnover + (rows[i-26]?.[6] ?? 0) + prev[6] >= MIN_TURNOVER;
      if (!(possible && liquid) && !fixed.some(event => event.time === row[0]+HOUR)) continue;
      const from = Math.max(rows[0][0],row[0]-26*HOUR);
      const to = Math.min(manifest.end,row[0]+2*DAY+HOUR);
      const prior = ranges.at(-1);
      if (prior && prior[1]>=from) prior[1]=to;
      else ranges.push([from,to]);
    }
    const windows = [], errors = [];
    for (const [from,to] of ranges) {
      try {
        const bars = await candles('kline',symbol,5,from,to);
        const rolling = detectImpulses(bars,manifest.start,true);
        const events = [...fixed,...rolling].filter(e => e.time>=from && e.time<=to && bars.some(b=>b[0]===e.time));
        let marks=[], funding=[];
        if (events.length) {
          marks = await candles('mark-price-kline',symbol,5,from,to);
          funding = await pumpFundingHistory(symbol,from,to);
        }
        windows.push({from,to,bars,marks,funding,gaps:(to-from)/STEP-bars.length});
      } catch(error) {
        errors.push({from,to,error:error.message});
      }
    }
    coverage[symbol] = {windows:windows.length,errors};
    if (ranges.length || fixed.length) await writeFile(directory+'/windows/'+symbol+'.json',JSON.stringify({symbol,instrument,fixed,windows,errors}));
  }
}));
await writeFile(directory+'/windows/manifest.json',JSON.stringify(coverage,null,2));
console.log(JSON.stringify({symbols:entries.length,withWindows:Object.values(coverage).filter(x=>x.windows).length,errors:Object.values(coverage).flatMap(x=>x.errors).length}));
