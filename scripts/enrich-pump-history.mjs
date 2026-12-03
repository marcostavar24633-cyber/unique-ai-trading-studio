import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {request} from '../trading/bybit-pump-data.mjs';
import {detectImpulses,HOUR} from '../trading/pump-pullback.mjs';

const directory=process.argv[2]??'pump-data';
const manifest=JSON.parse(await readFile(directory+'/manifest.json','utf8'));
const coverage=JSON.parse(await readFile(directory+'/windows/manifest.json','utf8'));
await mkdir(directory+'/derivatives',{recursive:true});
const symbols=Object.keys(coverage).filter(s=>coverage[s].windows);
let index=0;
await Promise.all(Array.from({length:8},async()=>{
  while(index<symbols.length){
    const symbol=symbols[index++];
    const {fixed,windows}=JSON.parse(await readFile(directory+'/windows/'+symbol+'.json','utf8'));
    const times=[...fixed,...windows.flatMap(w=>detectImpulses(w.bars,manifest.start,true))].map(e=>e.time);
    if(!times.length)continue;
    const errors=[];
    let tiers=[];
    try {
      const result=await request('risk-limit',{symbol});
      tiers=result.list.map(r=>({limit:Number(r.riskLimitValue),rate:Number(r.maintenanceMargin),deduction:Number(r.mmDeduction),maxLeverage:Number(r.maxLeverage)}));
    } catch(error) {
      errors.push({endpoint:'risk-limit',message:error.message});
    }
    const oi=[];
    const blocks=[...new Set(times.map(time=>Math.floor(time/(7*24*HOUR))*7*24*HOUR))];
    for(const start of blocks){
      try{
        const result=await request('open-interest',{symbol,intervalTime:'1h',startTime:start-HOUR,endTime:Math.min(manifest.end,start+7*24*HOUR),limit:200});
        oi.push(...result.list.map(r=>[Number(r.timestamp),Number(r.openInterest)]));
      }catch(error){
        errors.push({endpoint:'open-interest',start,message:error.message});
      }
    }
    oi.sort((a,b)=>a[0]-b[0]);
    await writeFile(directory+'/derivatives/'+symbol+'.json',JSON.stringify({tiers,oi,errors}));
  }
}));
