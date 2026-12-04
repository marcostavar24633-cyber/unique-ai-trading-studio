// Resample contiguous blocks of observed portfolio closing-equity returns.
// This is conditional on the observed sample, not a forecast or a replay of risk gates.
export function portfolioMonteCarlo(series,{initialBalance=10000,duration,paths=1000,blockSize=5,horizon,seed=42,drawdownLimit=0.1}={}){
  if(!Array.isArray(series)||series.length<30||series.length>10000||
    !Number.isFinite(initialBalance)||initialBalance<=0||
    !Number.isSafeInteger(duration)||duration<=0||
    !Number.isSafeInteger(paths)||paths<1||paths>10000||
    !Number.isSafeInteger(blockSize)||blockSize<1||blockSize>series.length||
    !Number.isSafeInteger(seed)||seed<0||seed>0xffffffff||
    !Number.isFinite(drawdownLimit)||drawdownLimit<=0||drawdownLimit>1)
    throw new RangeError('Invalid Monte Carlo input');
  horizon??=series.length;
  if(!Number.isSafeInteger(horizon)||horizon<1||horizon>10000||paths*horizon>5000000)
    throw new RangeError('Monte Carlo workload exceeds budget');
  let previous=initialBalance,lastTime=null;
  const factors=series.map(point=>{
    if(!point||!Number.isSafeInteger(point.time)||point.time<0||
      (lastTime!==null&&point.time-lastTime!==duration)||
      !Number.isFinite(point.equity)||point.equity<=0)
      throw new RangeError('Invalid or incomplete equity observations');
    const factor=point.equity/previous;
    if(!Number.isFinite(factor)||factor<=0)throw new RangeError('Invalid equity return');
    previous=point.equity;lastTime=point.time;
    return factor;
  });
  // Mulberry32: deterministic research PRNG, not cryptographic randomness.
  let state=seed>>>0;
  function random(){
    state=(state+0x6D2B79F5)>>>0;
    let t=state;
    t=Math.imul(t^(t>>>15),t|1);
    t^=t+Math.imul(t^(t>>>7),t|61);
    return ((t^(t>>>14))>>>0)/4294967296;
  }
  const returns=[],drawdowns=[],lossStreaks=[];
  let losses=0,breaches=0;
  for(let i=0;i<paths;i++){
    let equity=1,peak=1,maxDrawdown=0,done=0;
    let lossStreak=0,longestLossStreak=0;
    while(done<horizon){
      const start=Math.floor(random()*(factors.length-blockSize+1));
      for(let j=0;j<blockSize&&done<horizon;j++,done++){
        const factor=factors[start+j];
        equity*=factor;
        if(!Number.isFinite(equity)||equity<=0)throw new RangeError('Simulated equity outside numeric range');
        peak=Math.max(peak,equity);
        maxDrawdown=Math.max(maxDrawdown,(peak-equity)/peak);
        lossStreak=factor<1?lossStreak+1:0;
        longestLossStreak=Math.max(longestLossStreak,lossStreak);
      }
    }
    returns.push(equity-1);drawdowns.push(maxDrawdown);lossStreaks.push(longestLossStreak);
    if(equity<1)losses++;
    if(maxDrawdown>=drawdownLimit)breaches++;
  }
  const quantiles=values=>{
    values.sort((a,b)=>a-b);
    const q=p=>{const index=(values.length-1)*p,lo=Math.floor(index),hi=Math.ceil(index);return values[lo]+(values[hi]-values[lo])*(index-lo);};
    return {p05:q(.05),p50:q(.5),p95:q(.95)};
  };
  return {mode:'conditional-block-bootstrap',observations:series.length,paths,blockSize,horizon,seed,drawdownLimit,
    returnQuantiles:quantiles(returns),drawdownQuantiles:quantiles(drawdowns),lossStreakQuantiles:quantiles(lossStreaks),
    lossFrequency:losses/paths,drawdownBreachFrequency:breaches/paths};
}

// Comparison output may be truncated by maxPoints; reject instead of treating
// the first retained observation as the first trading bar.
export function monteCarloComparison(report,{initialBalance=10000,...options}={}){
  if(report?.mode!=='research-comparison'||!Array.isArray(report.results)||!report.results.length||report.results.length>9)
    throw new RangeError('Invalid comparison report');
  const seen=new Set();
  const results=report.results.map(row=>{
    if(typeof row?.strategy!=='string'||seen.has(row.strategy)||!Array.isArray(row.series)||
      row.series.length!==row.barsProcessed||row.series[0]?.time!==row.startTime||
      row.series.at(-1)?.time+report.duration!==row.endTime)
      throw new RangeError('Incomplete comparison equity history');
    seen.add(row.strategy);
    return {strategy:row.strategy,...portfolioMonteCarlo(row.series,{...options,initialBalance,duration:report.duration})};
  });
  return {mode:'research-monte-carlo',results};
}
