import {crossMarginSnapshot} from './cross-margin-research.mjs';

export function stressCrossMargin(account,{shocks=[.05,.1,.2,.3]}={}){
 if(!Array.isArray(shocks)||!shocks.length||shocks.some(x=>!Number.isFinite(x)||x<=0||x>=1))
  throw new RangeError('Invalid shocks');
 const baseline=crossMarginSnapshot(account);
 const scenarios=[];
 for(const shock of [...new Set(shocks)].sort((a,b)=>a-b)){
  for(const mode of ['market-down','market-up','all-adverse']){
   const positions=account.positions.map(p=>{
    const direction=mode==='market-down'?-1:mode==='market-up'?1:p.side==='long'?-1:1;
    return {...p,mark:p.mark*(1+direction*shock)};
   });
   const snapshot=crossMarginSnapshot({...account,positions});
   scenarios.push({mode,shock,...snapshot,equityLoss:baseline.equity-snapshot.equity});
  }
 }
 return {baseline,scenarios,worst:scenarios.reduce((a,b)=>a.equity<=b.equity?a:b),
  model:'Static synthetic mark shocks; no funding, fills, risk tiers or exchange liquidation'};
}
