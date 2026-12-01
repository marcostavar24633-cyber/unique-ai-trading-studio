import {strategies} from './strategies.mjs';

// Descriptive out-of-sample evidence for selected strategies only.
// Never interpret selection frequency as profitability or missing windows as zero returns.
export function strategyStability(report,{minWindows=3,minTrades=15,maxDrawdown=0.05}={}){
  if(report?.mode!=='independent-windows'||!Array.isArray(report.windows)||!report.windows.length||
    !Number.isSafeInteger(minWindows)||minWindows<1||!Number.isSafeInteger(minTrades)||minTrades<1||
    !Number.isFinite(maxDrawdown)||maxDrawdown<=0||maxDrawdown>1)throw new RangeError('Invalid stability configuration');
  const groups=new Map(Object.keys(strategies).map(s=>[s,[]]));
  let end=-1,unselected=0;
  for(const w of report.windows){
    if(!w||!Number.isSafeInteger(w.controlStart)||!Number.isSafeInteger(w.controlEnd)||w.controlStart<end||w.controlEnd<=w.controlStart)throw new RangeError('Overlapping or invalid control windows');
    end=w.controlEnd;
    if(w.winner===null&&w.control===null){unselected++;continue;}
    const c=w.control;
    if(!groups.has(w.winner)||!c||c.strategy!==w.winner||c.startTime!==w.controlStart||c.endTime!==w.controlEnd||
      !Number.isFinite(c.returnFraction)||c.returnFraction< -1||!Number.isFinite(c.maxDrawdown)||c.maxDrawdown<0||c.maxDrawdown>1||
      !Number.isSafeInteger(c.closedTrades)||c.closedTrades<0)throw new RangeError('Invalid control evidence');
    groups.get(w.winner).push(c);
  }
  const rows=[...groups].map(([strategy,controls])=>{
    const windows=controls.length,closedTrades=controls.reduce((s,c)=>s+c.closedTrades,0);
    const positive=controls.filter(c=>c.returnFraction>0).length;
    const meanReturn=windows?controls.reduce((s,c)=>s+c.returnFraction,0)/windows:null;
    const worstDrawdown=windows?Math.max(...controls.map(c=>c.maxDrawdown)):null;
    const positiveFraction=windows?positive/windows:null;
    const reasons=[];
    if(windows<minWindows)reasons.push('INSUFFICIENT_WINDOWS');
    if(closedTrades<minTrades)reasons.push('INSUFFICIENT_TRADES');
    if(meanReturn!==null&&meanReturn<=0)reasons.push('NONPOSITIVE_MEAN_RETURN');
    if(positiveFraction!==null&&positiveFraction<=0.5)reasons.push('INSUFFICIENT_POSITIVE_WINDOWS');
    if(worstDrawdown!==null&&worstDrawdown>maxDrawdown)reasons.push('DRAWDOWN_LIMIT');
    return {strategy,windows,closedTrades,meanReturn,positiveFraction,worstDrawdown,eligible:reasons.length===0,reasons};
  });
  rows.sort((a,b)=>Number(b.eligible)-Number(a.eligible)||(b.meanReturn??-Infinity)-(a.meanReturn??-Infinity)||b.windows-a.windows||a.strategy.localeCompare(b.strategy));
  return {mode:'descriptive-selected-controls',totalWindows:report.windows.length,unselected,thresholds:{minWindows,minTrades,maxDrawdown},rows};
}
