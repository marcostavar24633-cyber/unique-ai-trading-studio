import {crossMarginSnapshot} from './cross-margin-research.mjs';
import {stressCrossMargin} from './cross-margin-stress.mjs';

// Plans virtual entries only. Never submits orders or mutates the account.
export function planPumpEntries(scan,account,{now,maxAge=300000,maxPositions=3,
 allocation=.1,maxStressLoss=.2,shock=.1}={}){
 if(!Number.isSafeInteger(now)||!Number.isSafeInteger(maxAge)||maxAge<0||
 !Number.isSafeInteger(maxPositions)||maxPositions<1||
 ![allocation,maxStressLoss,shock].every(x=>Number.isFinite(x)&&x>0&&x<1)||
 !Array.isArray(scan?.signals)||!Array.isArray(scan?.errors)||
 !Number.isSafeInteger(scan.cutoff)||scan.cutoff>now) throw new RangeError('Invalid gate inputs');
 const baseline=crossMarginSnapshot(account),accepted=[],rejected=[];
 let wallet=account.wallet;
 const positions=account.positions.map(p=>({...p}));
 const fee=account.fee??.00055,leverage=account.leverage??5;
 for(const signal of scan.signals){
  const {symbol,side,signalTime,referencePrice}=signal;
  let reason;
  if(!/^[A-Z0-9]{2,30}$/.test(symbol)||side!=='long'||!Number.isSafeInteger(signalTime)||
   signalTime>scan.cutoff||now-signalTime>maxAge||!Number.isFinite(referencePrice)||referencePrice<=0) reason='invalid-or-stale';
  else if(scan.errors.length||scan.nextOffset!==null) reason='incomplete-scan';
  else if(baseline.liquidatable||baseline.equity<=0) reason='account-risk';
  else if(positions.some(p=>p.symbol===symbol)) reason='duplicate';
  else if(positions.length>=maxPositions) reason='position-limit';
  else {
   const current=crossMarginSnapshot({...account,wallet,positions});
   const qty=baseline.equity*allocation*leverage/referencePrice;
   const cost=qty*referencePrice*fee;
   const candidate={symbol,side,entry:referencePrice,mark:referencePrice,qty};
   if(wallet<cost||current.available<qty*referencePrice/leverage+2*cost) reason='insufficient-margin';
   else {
    const proposed={...account,wallet:wallet-cost,positions:[...positions,candidate]};
    const stress=stressCrossMargin(proposed,{shocks:[shock]});
    if(stress.worst.liquidatable||stress.worst.equity<baseline.equity*(1-maxStressLoss)) reason='stress-limit';
    else {positions.push(candidate);wallet-=cost;accepted.push({symbol,signalTime,referencePrice,qty,mode:'paper-plan'});}
   }
  }
  if(reason) rejected.push({symbol,reason});
 }
 return {accepted,rejected,projected:crossMarginSnapshot({...account,wallet,positions})};
}
