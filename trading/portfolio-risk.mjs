// Research-only Spot long portfolio risk. Stop risk excludes gap losses.
// Correlation is used as a concentration flag, never as a diversification credit.
export function assessPortfolio({equity,positions,candidate,correlations,now,maxAgeMs=900000,maxRisk=0.02,maxCorrelatedRisk=0.01,threshold=0.7}={}){
  if(!Number.isFinite(equity)||equity<=0||!Array.isArray(positions)||!Number.isSafeInteger(now)||now<=0||
    !Number.isFinite(maxAgeMs)||maxAgeMs<=0||![maxRisk,maxCorrelatedRisk].every(x=>Number.isFinite(x)&&x>0&&x<=1)||
    !Number.isFinite(threshold)||threshold<0||threshold>1)throw new RangeError('Invalid portfolio risk configuration');
  function risk(p){
    if(!p||p.category!=='spot'||! /^[A-Z0-9]{2,30}$/.test(p.symbol)||![p.price,p.stop,p.qty].every(x=>Number.isFinite(x)&&x>0)||p.stop>=p.price)throw new RangeError('Invalid spot long exposure');
    const amount=(p.price-p.stop)*p.qty;
    if(!Number.isFinite(amount))throw new RangeError('Invalid stop risk');
    return amount;
  }
  const candidateRisk=risk(candidate),existing=positions.map(p=>({symbol:p.symbol,risk:risk(p)}));
  const totalRisk=candidateRisk+existing.reduce((sum,p)=>sum+p.risk,0);
  let correlatedRisk=candidateRisk;
  const unknown=new Set(),related=new Set(),reasons=[];
  const valid=correlations?.category==='spot'&&Number.isSafeInteger(correlations.asOf)&&correlations.asOf<=now&&now-correlations.asOf<=maxAgeMs&&
    Array.isArray(correlations.symbols)&&new Set(correlations.symbols).size===correlations.symbols.length&&Array.isArray(correlations.matrix);
  for(const p of existing){
    if(p.symbol===candidate.symbol){correlatedRisk+=p.risk;related.add(p.symbol);continue;}
    const i=valid?correlations.symbols.indexOf(candidate.symbol):-1,j=valid?correlations.symbols.indexOf(p.symbol):-1;
    const a=i>=0&&j>=0?correlations.matrix[i]?.[j]:null;
    const b=i>=0&&j>=0?correlations.matrix[j]?.[i]:null;
    if(!Number.isFinite(a)||a< -1||a>1||a!==b){
      unknown.add(p.symbol);correlatedRisk+=p.risk;
    }else if(a>=threshold){related.add(p.symbol);correlatedRisk+=p.risk;}
  }
  if(!Number.isFinite(totalRisk)||!Number.isFinite(correlatedRisk))throw new RangeError('Portfolio risk overflow');
  if(totalRisk/equity>maxRisk)reasons.push('TOTAL_STOP_RISK');
  if(correlatedRisk/equity>maxCorrelatedRisk)reasons.push('CORRELATED_STOP_RISK');
  if(unknown.size)reasons.push('CORRELATION_UNAVAILABLE');
  return {allowed:reasons.length===0,reasons,totalRisk,correlatedRisk,candidateRisk,
    totalRiskFraction:totalRisk/equity,correlatedRiskFraction:correlatedRisk/equity,
    related:[...related].sort(),unknown:[...unknown].sort()};
}
