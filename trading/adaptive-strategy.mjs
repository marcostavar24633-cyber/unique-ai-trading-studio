import {classifyRegime} from './market-regime.mjs';
import {scoreSignal} from './signal-score.mjs';
import {strategyStability} from './strategy-stability.mjs';

const routes=Object.freeze({
  uptrend:['base','adx','force','mfi','all','pullback','volumeBreakout'],
  range:['meanReversion'],
  downtrend:[],
  transition:[]
});

// Research proposal only. Portfolio risk and live data gates must independently
// authorize any later paper execution. Historical evidence must predate the decision.
export function adaptiveStrategy(rows,{duration,cutoff,evidence,minimumScore=70,regimeOptions={},stabilityOptions={}}={}){
  if(!Number.isSafeInteger(duration)||duration<=0||!Number.isSafeInteger(cutoff)||cutoff<duration||
    !Number.isFinite(minimumScore)||minimumScore<0||minimumScore>100)throw new RangeError('Invalid adaptive configuration');
  const regime=classifyRegime(rows,{...regimeOptions,duration,cutoff});
  const blocked=(reason,candidates=[])=>({mode:'research-only',decision:'NO_TRADE',regime,strategy:null,signal:null,score:null,candidates,reasons:[reason]});
  if(!regime.available)return blocked('REGIME_UNAVAILABLE');
  if(regime.volatility==='high')return blocked('HIGH_VOLATILITY');
  const allowed=routes[regime.regime]??[];
  if(!allowed.length)return blocked('REGIME_NOT_SUPPORTED');
  if(!Array.isArray(evidence?.windows)||!evidence.windows.length)return blocked('STABILITY_UNAVAILABLE');
  if(evidence.windows.some(window=>!Number.isSafeInteger(window?.controlEnd)||window.controlEnd>regime.asOf||
    !Number.isSafeInteger(window.controlStart)||window.controlStart<0||window.controlStart%duration!==0||window.controlEnd%duration!==0))
    return blocked('FUTURE_OR_INVALID_EVIDENCE');
  let stability;
  try{stability=strategyStability(evidence,stabilityOptions);}
  catch{return blocked('STABILITY_UNAVAILABLE');}
  const eligible=stability.rows.filter(row=>row.eligible&&allowed.includes(row.strategy));
  if(!eligible.length)return blocked('NO_STABLE_STRATEGY');
  const candidates=eligible.map(row=>({strategy:row.strategy,stability:row,
    assessment:scoreSignal(rows,{duration,cutoff,strategy:row.strategy,minimumScore})}));
  const qualified=candidates.filter(c=>c.assessment.qualified&&c.assessment.asOf===regime.asOf);
  qualified.sort((a,b)=>b.assessment.score-a.assessment.score||b.stability.meanReturn-a.stability.meanReturn||a.strategy.localeCompare(b.strategy));
  const winner=qualified[0];
  if(!winner)return blocked('NO_QUALIFIED_SIGNAL',candidates);
  return {mode:'research-only',decision:'PAPER_CANDIDATE',regime,strategy:winner.strategy,
    signal:winner.assessment.signal,score:winner.assessment.score,candidates,reasons:[]};
}
