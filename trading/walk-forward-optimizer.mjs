// The evaluator receives the scored slice and, when requested, earlier rows for indicator warm-up.
export function optimizeWalkForward(rows,{candidates,evaluate,trainBars=100,validationBars=30,stepBars=30,maxWindows=10,minTrades=5,drawdownPenalty=1,holdoutBars=0,warmupBars=0,baselineParameters}={}){
  if(!Array.isArray(rows)||rows.length>10000||!Array.isArray(candidates)||!candidates.length||candidates.length>100||
    typeof evaluate!=='function'||!Number.isSafeInteger(trainBars)||trainBars<20||
    !Number.isSafeInteger(validationBars)||validationBars<10||
    !Number.isSafeInteger(stepBars)||stepBars<1||
    !Number.isSafeInteger(maxWindows)||maxWindows<1||maxWindows>30||
    !Number.isSafeInteger(holdoutBars)||holdoutBars<0||(holdoutBars>0&&holdoutBars<10)||
    !Number.isSafeInteger(warmupBars)||warmupBars<0||warmupBars>rows.length||
    (baselineParameters!==undefined&&(!holdoutBars||!baselineParameters||typeof baselineParameters!=='object'||Array.isArray(baselineParameters)))||
    !Number.isSafeInteger(minTrades)||minTrades<1||
    !Number.isFinite(drawdownPenalty)||drawdownPenalty<0||drawdownPenalty>10)
    throw new RangeError('Invalid walk-forward optimization configuration');
  const baselineConfig=baselineParameters===undefined?undefined:structuredClone(baselineParameters);
  const keys=new Set();
  for(const candidate of candidates){
    if(!candidate||typeof candidate!=='object'||Array.isArray(candidate))throw new RangeError('Invalid parameter candidate');
    const key=JSON.stringify(candidate,Object.keys(candidate).sort());
    if(keys.has(key))throw new RangeError('Duplicate parameter candidate');
    keys.add(key);
  }
  const windows=[];
  const developmentEnd=rows.length-holdoutBars;
  for(let split=warmupBars+trainBars;split+validationBars<=developmentEnd;split+=stepBars){
    windows.push({splitIndex:split,trainStart:split-trainBars,trainEnd:split,validationEnd:split+validationBars});
    if(windows.length>maxWindows)throw new RangeError('Optimization exceeds window budget');
  }
  if(!windows.length)throw new RangeError('Insufficient optimization history');
  function evaluateSlice(start,end,parameters,context){
    if(warmupBars)context.warmup=structuredClone(rows.slice(start-warmupBars,start));
    return evaluate(structuredClone(rows.slice(start,end)),structuredClone(parameters),context);
  }
  const validMetrics=value=>value&&Number.isFinite(value.returnFraction)&&value.returnFraction>=-1&&value.returnFraction<=100&&
    Number.isFinite(value.maxDrawdown)&&value.maxDrawdown>=0&&value.maxDrawdown<=1&&Number.isSafeInteger(value.closedTrades)&&value.closedTrades>=0;
  const results=candidates.map((parameters,index)=>{
    const observations=windows.map((window,i)=>{
      let train,validation;
      try{
        train=evaluateSlice(window.trainStart,window.trainEnd,parameters,{phase:'train',window:i});
        validation=evaluateSlice(window.trainEnd,window.validationEnd,parameters,{phase:'validation',window:i});
      }catch{return {window:i,valid:false,reason:'EVALUATION_ERROR'};}
      if(!validMetrics(train)||!validMetrics(validation))return {window:i,valid:false,reason:'INVALID_METRICS'};
      return {window:i,valid:true,trainReturn:train.returnFraction,validationReturn:validation.returnFraction,
        maxDrawdown:validation.maxDrawdown,closedTrades:validation.closedTrades};
    });
    const valid=observations.filter(x=>x.valid),qualified=valid.filter(x=>x.closedTrades>=minTrades);
    const mean=values=>values.length?values.reduce((s,v)=>s+v,0)/values.length:null;
    const meanReturn=mean(qualified.map(x=>x.validationReturn));
    const worstDrawdown=qualified.length?Math.max(...qualified.map(x=>x.maxDrawdown)):null;
    const positiveFraction=qualified.length?qualified.filter(x=>x.validationReturn>0).length/qualified.length:null;
    const score=qualified.length===windows.length?meanReturn-drawdownPenalty*worstDrawdown:null;
    return {parameters:structuredClone(parameters),index,windows:observations,validWindows:valid.length,
      qualifiedWindows:qualified.length,meanValidationReturn:meanReturn,worstValidationDrawdown:worstDrawdown,
      positiveValidationFraction:positiveFraction,robustScore:score,eligible:score!==null&&score>0&&positiveFraction>0.5};
  });
  results.sort((a,b)=>Number(b.eligible)-Number(a.eligible)||(b.robustScore??-Infinity)-(a.robustScore??-Infinity)||a.index-b.index);
  const winner=results.find(r=>r.eligible);
  let holdout=null;
  if(holdoutBars>0){
    const evaluateHoldout=parameters=>{
      try{
        const metrics=evaluateSlice(developmentEnd,rows.length,parameters,{phase:'holdout'});
        if(!validMetrics(metrics))return {valid:false,reason:'INVALID_METRICS'};
        const {returnFraction,maxDrawdown,closedTrades}=metrics;
        return {valid:true,returnFraction,maxDrawdown,closedTrades};
      }catch{return {valid:false,reason:'EVALUATION_ERROR'};}
    };
    holdout={startIndex:developmentEnd,endIndex:rows.length,
      ...(winner?evaluateHoldout(winner.parameters):{valid:false,reason:'NO_ELIGIBLE_PARAMETER'})};
    if(baselineConfig!==undefined){
      const baseline=evaluateHoldout(baselineConfig);
      holdout.baseline={parameters:baselineConfig,...baseline};
      holdout.delta=holdout.valid&&baseline.valid?{
        returnFraction:holdout.returnFraction-baseline.returnFraction,
        maxDrawdown:holdout.maxDrawdown-baseline.maxDrawdown,
        closedTrades:holdout.closedTrades-baseline.closedTrades,
      }:null;
      const reasons=[];
      if(!holdout.valid)reasons.push('CANDIDATE_HOLDOUT_UNAVAILABLE');
      if(!baseline.valid)reasons.push('BASELINE_HOLDOUT_UNAVAILABLE');
      if(holdout.delta){
        if(holdout.closedTrades<minTrades||baseline.closedTrades<minTrades)reasons.push('INSUFFICIENT_HOLDOUT_TRADES');
        if(holdout.returnFraction<=0||holdout.delta.returnFraction<=0)reasons.push('NO_POSITIVE_RETURN_ADVANTAGE');
        if(holdout.delta.maxDrawdown>0)reasons.push('HIGHER_DRAWDOWN');
      }
      holdout.assessment={meetsCriteria:reasons.length===0,minTrades,reasons};
    }
  }
  return {mode:'walk-forward-parameter-research',windows,
    settings:{trainBars,validationBars,stepBars,minTrades,drawdownPenalty,maxWindows,...(warmupBars?{warmupBars}:{})},winner:winner?.parameters??null,results,
    ...(holdout?{holdout}:{})};
}
