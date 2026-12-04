import {comparePortfolioAlgorithms} from './portfolio-comparison.mjs';
import {defaults} from './paper.mjs';

// Scenario results are hypothetical sensitivity tests, not market forecasts.
// Shocks begin strictly inside the holdout; calibration candles stay unchanged.
export function stressPortfolio(series,options={},{
  costPolicy='recalibrate-per-scenario',
  scenarios=[
    {id:'higher-costs',feeMultiplier:2,slippageMultiplier:3},
    {id:'market-gap',shockFraction:0.1,shockOffset:5},
    {id:'combined',feeMultiplier:2,slippageMultiplier:3,shockFraction:0.1,shockOffset:5}
  ]
}={}){
  if(!['recalibrate-per-scenario','fixed-calibration'].includes(costPolicy))throw new RangeError('Invalid stress cost policy');
  if(!Array.isArray(scenarios)||!scenarios.length||scenarios.length>10)throw new RangeError('Invalid stress scenario count');
  const config={...defaults,...options.config};
  const baselineCalibration={...defaults,...(options.calibrationConfig??options.config)};
  const first=Object.values(series??{})[0]?.rows;
  if(!Array.isArray(first)||!Number.isSafeInteger(options.calibrationBars))throw new RangeError('Invalid stress history');
  const symbols=Object.keys(series).sort();
  const {volumeParticipation:baselineParticipation,calibrationVolumeParticipation=baselineParticipation??null}=options;
  const ids=new Set();
  const prepared=scenarios.map(s=>{
    if(!s||typeof s.id!=='string'||!/^[a-z0-9-]{1,40}$/.test(s.id)||s.id==='baseline'||ids.has(s.id))throw new RangeError('Invalid stress scenario identity');
    ids.add(s.id);
    const {feeMultiplier=1,slippageMultiplier=1,shockFraction=0,shockOffset=0,shockSymbols=symbols,shockBars=null}=s;
    const volumeParticipation=s.volumeParticipation===undefined?baselineParticipation:s.volumeParticipation;
    if(volumeParticipation!==undefined&&(!Number.isFinite(volumeParticipation)||volumeParticipation<0||volumeParticipation>(baselineParticipation??1)))
      throw new RangeError('Invalid stress volume participation');
    if(![feeMultiplier,slippageMultiplier,shockFraction].every(Number.isFinite)||feeMultiplier<1||slippageMultiplier<1||
      shockFraction<0||shockFraction>=0.9||!Number.isSafeInteger(shockOffset)||shockOffset<0||
      config.fee*feeMultiplier>0.05||config.slippage*slippageMultiplier>0.05)throw new RangeError('Invalid stress parameters');
    if(!Array.isArray(shockSymbols)||!shockSymbols.length||new Set(shockSymbols).size!==shockSymbols.length||
      ![...shockSymbols].every(symbol=>symbols.includes(symbol)))throw new RangeError('Invalid shock markets');
    const shockIndex=options.calibrationBars+shockOffset;
    if(shockFraction>0&&shockIndex>=first.length)throw new RangeError('Shock outside evaluation window');
    if(shockBars!==null&&(!shockFraction||!Number.isSafeInteger(shockBars)||shockBars<1||shockIndex+shockBars>=first.length))
      throw new RangeError('Invalid shock duration or recovery outside evaluation window');
    return {id:s.id,feeMultiplier,slippageMultiplier,shockFraction,shockIndex,shockBars,shockSymbols:shockFraction?[...shockSymbols].sort():[],
      ...(volumeParticipation===undefined?{}:{volumeParticipation})};
  });
  const baseline=comparePortfolioAlgorithms(series,options);
  const baseByStrategy=new Map(baseline.results.map(r=>[r.strategy,r]));
  const results=prepared.map(s=>{
    const shocked=new Set(s.shockSymbols);
    const recoveryIndex=s.shockBars===null?first.length:s.shockIndex+s.shockBars;
    const stressed=Object.fromEntries(Object.entries(series).map(([symbol,item])=>[symbol,{...item,rows:item.rows.map((row,i)=>{
      if(i<s.shockIndex||i>=recoveryIndex||!shocked.has(symbol))return row.slice();
      return [row[0],...row.slice(1,5).map(price=>price*(1-s.shockFraction)),row[5]];
    })}]));
    const executionConfig={...config,fee:config.fee*s.feeMultiplier,slippage:config.slippage*s.slippageMultiplier};
    const calibrationConfig=costPolicy==='fixed-calibration'?baselineCalibration:{...baselineCalibration,
      fee:baselineCalibration.fee*s.feeMultiplier,slippage:baselineCalibration.slippage*s.slippageMultiplier};
    const comparison=comparePortfolioAlgorithms(stressed,{...options,config:executionConfig,calibrationConfig,
      volumeParticipation:s.volumeParticipation,calibrationVolumeParticipation});
    return {scenario:s,shockTime:s.shockFraction?first[s.shockIndex][0]:null,
      recoveryTime:s.shockBars===null?null:first[recoveryIndex][0],evidenceSummary:comparison.evidenceSummary,
      results:comparison.results.map(r=>{
        const base=baseByStrategy.get(r.strategy);
        return {strategy:r.strategy,returnFraction:r.returnFraction,maxDrawdown:r.maxDrawdown,equity:r.equity,
          closedTrades:r.closedTrades,openPositions:r.openPositions,...(r.execution?{execution:r.execution}:{}),
          returnDelta:r.returnFraction-base.returnFraction,drawdownDelta:r.maxDrawdown-base.maxDrawdown};
      })};
  });
  const summary=baseline.results.map(base=>{
    const variants=results.map(s=>s.results.find(r=>r.strategy===base.strategy));
    return {strategy:base.strategy,baselineReturn:base.returnFraction,worstScenarioReturn:Math.min(...variants.map(r=>r.returnFraction)),
      worstScenarioDrawdown:Math.max(...variants.map(r=>r.maxDrawdown)),profitableScenarios:variants.filter(r=>r.returnFraction>0).length};
  });
  const hasHigherCosts=scenario=>scenario.feeMultiplier>1||scenario.slippageMultiplier>1;
  const combinedEffects=[];
  for(const combined of results){
    const {scenario}=combined;
    if(!scenario.shockFraction||!hasHigherCosts(scenario)||scenario.volumeParticipation!==baselineParticipation)continue;
    const costs=results.find(({scenario:other})=>other.shockFraction===0&&
      other.volumeParticipation===baselineParticipation&&
      other.feeMultiplier===scenario.feeMultiplier&&other.slippageMultiplier===scenario.slippageMultiplier);
    const gap=results.find(({scenario:other})=>!hasHigherCosts(other)&&
      other.volumeParticipation===baselineParticipation&&
      other.shockFraction===scenario.shockFraction&&other.shockIndex===scenario.shockIndex&&other.shockBars===scenario.shockBars&&
      other.shockSymbols.join(',')===scenario.shockSymbols.join(','));
    if(!costs||!gap)continue;
    combinedEffects.push({combinedId:scenario.id,costsId:costs.scenario.id,gapId:gap.scenario.id,
      results:combined.results.map(row=>{
        const cost=costs.results.find(result=>result.strategy===row.strategy);
        const shock=gap.results.find(result=>result.strategy===row.strategy);
        return {strategy:row.strategy,costReturnDelta:cost.returnDelta,gapReturnDelta:shock.returnDelta,
          returnInteraction:row.returnDelta-cost.returnDelta-shock.returnDelta,
          costDrawdownDelta:cost.drawdownDelta,gapDrawdownDelta:shock.drawdownDelta,
          drawdownInteraction:row.drawdownDelta-cost.drawdownDelta-shock.drawdownDelta};
      })});
  }
  return {mode:'hypothetical-stress',costPolicy,baseline,scenarios:results,summary,combinedEffects};
}
