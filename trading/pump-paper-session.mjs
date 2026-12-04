import {createHash} from 'node:crypto';
import {FIB,STEP} from './pump-pullback.mjs';
import {replayPump,validatePumpRiskSettings} from './pump-portfolio.mjs';

export function validatePumpPaperVariant(variant) {
  if (!variant || !FIB.includes(variant.level) || !((variant.tp>0&&variant.tp<=0.20) ||
      (variant.activation>=0.01&&variant.activation<=0.10&&
        ((variant.distance>=0.005&&variant.distance<=0.05)||variant.atrMultiple>0)))) throw Error('Invalid paper settings');
  if (variant.minTurnover!==undefined && (!Number.isFinite(variant.minTurnover) || variant.minTurnover<=0)) {
    throw Error('Invalid minimum 24h turnover');
  }
  if (variant.retest!==undefined && typeof variant.retest!=='boolean') throw Error('Invalid retest setting');
  validatePumpRiskSettings(variant);
}

export function readPumpPaperCheckpoint(checkpoint) {
  const {checksum,...state}=checkpoint ?? {};
  if (state.version!==1 || createHash('sha256').update(JSON.stringify(state)).digest('hex')!==checksum) {
    throw Error('Файл не содержит действительной контрольной точки бумажной сессии');
  }
  return state;
}

export function pumpPaperCheckpoint({start, cutoff, variant, events, candidates, previous}) {
  validatePumpPaperVariant(variant);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(cutoff) || cutoff%STEP || cutoff<start) {
    throw Error('Invalid paper settings');
  }
  const usable = candidates.filter(c=>c.time<cutoff);
  const detected=events.filter(e=>e.mode==='H1'&&e.time<=cutoff);
  const id = item=>item.symbol+'/'+(item.impulse ?? item.time);
  const seen=new Set(), journal=[{state:'SCANNING',time:start}];
  for(const event of detected){
    journal.push({state:'PUMP DETECTED',symbol:event.symbol,impulse:event.time,time:event.time});
    journal.push({state:'WAITING PULLBACK',symbol:event.symbol,impulse:event.time,time:event.time});
  }
  const eligible=usable.filter(c=>{
    if(seen.has(id(c)))return false;
    seen.add(id(c));
    journal.push({state:'ENTRY CONFIRMED',symbol:c.symbol,impulse:c.impulse,time:c.time});
    return true;
  });
  const result=replayPump(eligible,variant,cutoff,{keepOpen:true,onEvent:event=>{
    journal.push(event);
    if(event.state==='EXIT')journal.push({state:'SCANNING',time:event.time,symbol:event.symbol});
  }});
  journal.sort((a,b)=>a.time-b.time);
  const payload = {version:1,start,cutoff,variant,journal,result};
  const checksum=createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  if (previous) {
    if (previous.cutoff>cutoff || previous.start!==start ||
      JSON.stringify(previous.variant)!==JSON.stringify(variant)) throw Error('Checkpoint does not match this paper run');
    const restored=pumpPaperCheckpoint({start,cutoff:previous.cutoff,variant,events,candidates});
    if(restored.checksum!==previous.checksum)throw Error('Historical data changed since last checkpoint');
  }
  return {...payload,checksum};
}
