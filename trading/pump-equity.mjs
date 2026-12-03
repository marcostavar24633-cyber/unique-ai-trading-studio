import {crossMarginSnapshot} from './cross-margin-research.mjs';
export function recordPumpEquity(state,{interval=60000,limit=10080}={}){
 const time=state.lastTime;
 if(!Number.isSafeInteger(time)||!Number.isSafeInteger(interval)||interval<=0||!Number.isSafeInteger(limit)||limit<2)throw new RangeError('Invalid sampling');
 const equity=crossMarginSnapshot({wallet:Math.max(0,state.wallet),positions:state.positions}).equity+Math.min(0,state.wallet);
 const history=[...(state.equityHistory??[])];
 const bucket=Math.floor(time/interval)*interval;
 if(history.length&&history.at(-1).time>bucket)throw new Error('Equity time regression');
 const point={time:bucket,observedAt:time,equity};
 if(history.at(-1)?.time===bucket)history[history.length-1]=point;else history.push(point);
 const peak=Math.max(state.equityPeak??1000,equity);
 return {...state,equityHistory:history.slice(-limit),equityPeak:peak,
 equityMaxDrawdown:Math.max(state.equityMaxDrawdown??0,(peak-equity)/peak)};
}
export function equityStatistics(history,{interval=60000}={}){
 if(!Array.isArray(history)||!Number.isSafeInteger(interval)||interval<=0)throw new RangeError('Invalid equity history');
 const returns=[];
 for(let i=0;i<history.length;i++){
  const p=history[i];
  if(!Number.isFinite(p.equity)||!Number.isSafeInteger(p.time)||(i&&p.time<=history[i-1].time))throw new Error('Invalid equity point');
  if(i&&p.time-history[i-1].time===interval&&history[i-1].equity>0&&p.equity>0)returns.push(p.equity/history[i-1].equity-1);
 }
 const mean=returns.length?returns.reduce((a,b)=>a+b,0)/returns.length:0;
 const variance=returns.length>1?returns.reduce((a,b)=>a+(b-mean)**2,0)/(returns.length-1):0;
 const complete=returns.length===history.length-1;
 return {samples:history.length,returns:returns.length,sharpeRatio:complete&&returns.length>=60&&variance>0?mean/Math.sqrt(variance)*Math.sqrt(365*86400000/interval):null,annualization:'365-day, zero risk-free rate',complete};
}
