// Research settlement only. Events require actual settlement timestamps and marks.
export function settlePumpFunding(state,events,{now}={}){
 if(!Number.isSafeInteger(now)||!Array.isArray(events)||!Array.isArray(state.positions)||!Array.isArray(state.journal)||!Number.isFinite(state.wallet))throw new Error('Invalid funding input');
 let wallet=state.wallet;
 const journal=[...state.journal],positions=state.positions.map(p=>({...p}));
 const ordered=[...events].sort((a,b)=>a.time-b.time);
 for(const e of ordered){
  if(typeof e.symbol!=='string'||!Number.isSafeInteger(e.time)||e.time>now||!Number.isFinite(e.rate)||Math.abs(e.rate)>1||!Number.isFinite(e.mark)||e.mark<=0)throw new Error('Invalid funding event');
  const p=positions.find(p=>p.symbol===e.symbol);
  if(!p)continue;
  const entry=[...journal].reverse().find(j=>j.type==='entry'&&j.symbol===e.symbol);
  if(!entry||!Number.isSafeInteger(entry.time)||!Number.isFinite(p.qty)||p.qty<=0||!['long','short'].includes(p.side))throw new Error('Missing position provenance');
  if(e.time<=entry.time)continue;
  const prior=journal.find(j=>j.type==='funding'&&j.symbol===e.symbol&&j.time===e.time);
  if(prior){if(prior.rate!==e.rate||prior.mark!==e.mark)throw new Error('Conflicting funding event');continue;}
  const net=p.qty*e.mark*e.rate*(p.side==='long'?-1:1);
  wallet+=net;p.fundingNet=(p.fundingNet??0)+net;
  journal.push({type:'funding',symbol:e.symbol,time:e.time,rate:e.rate,mark:e.mark,net});
 }
 return {...state,wallet,positions,journal,halted:!!state.halted||wallet<=0};
}
