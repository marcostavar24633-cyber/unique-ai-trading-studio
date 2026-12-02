// Entry eligibility is local to a continuous observation period.
export function createLiveEntryGate({now=Date.now,maxObservationGapMs=5000}={}){
  if(typeof now!=='function'||!Number.isFinite(maxObservationGapMs)||maxObservationGapMs<=0)throw new RangeError('Invalid observation timing');
  let since=null,lastObserved=null;
  function reset(){since=null;lastObserved=null;}
  function observe(state){
    const at=now();
    if(!Number.isSafeInteger(at)||at<=0){reset();return false;}
    if(lastObserved!==null&&(at<lastObserved||at-lastObserved>maxObservationGapMs))reset();
    lastObserved=at;
    const fresh=(timestamp,limit)=>Number.isSafeInteger(timestamp)&&timestamp>0&&at-timestamp>=-5000&&at-timestamp<=limit;
    const eligible=state.enabled===true&&state.ready===true&&fresh(state.bookAt,15000)&&fresh(state.candleAt,90000)&&Number.isSafeInteger(state.subscribedAt)&&state.subscribedAt>0&&at-state.subscribedAt>=60000&&state.tapeAvailable===true;
    if(!eligible)reset();
    else if(since===null||at<since)since=at;
    return eligible;
  }
  function allows(candleOpen,state){
    return observe(state)&&Number.isSafeInteger(candleOpen)&&candleOpen>=since&&candleOpen<=now();
  }
  return {reset,observe,allows,observedSince:()=>since};
}
