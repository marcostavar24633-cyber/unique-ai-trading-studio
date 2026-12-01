// Entry eligibility is local to a continuous observation period.
export function createLiveEntryGate({now=Date.now}={}){
  let since=null;
  function reset(){since=null;}
  function observe(state){
    const at=now();
    const fresh=(timestamp,limit)=>Number.isSafeInteger(timestamp)&&timestamp>0&&at-timestamp>=-5000&&at-timestamp<=limit;
    const eligible=state.enabled===true&&state.ready===true&&fresh(state.bookAt,15000)&&fresh(state.candleAt,90000)&&Number.isSafeInteger(state.subscribedAt)&&state.subscribedAt>0&&at-state.subscribedAt>=60000&&state.tapeAvailable===true;
    if(!eligible)reset();
    else if(since===null||at<since)since=at;
    return eligible;
  }
  function allows(candleOpen,state){
    return observe(state)&&Number.isSafeInteger(candleOpen)&&candleOpen>=since&&candleOpen<=now();
  }
  return {reset,observe,allows};
}
