// Entry eligibility is local to a continuous observation period.
export const entryFeedStatuses = Object.freeze([
  'clock_invalid', 'disabled', 'stream_not_ready', 'book_stale',
  'candle_stale', 'warming_up', 'trades_unavailable', 'ready',
]);

export function entryFeedStatus(state, at) {
  if (!Number.isSafeInteger(at) || at <= 0) return 'clock_invalid';
  if (state.enabled !== true) return 'disabled';
  if (state.ready !== true) return 'stream_not_ready';
  const fresh = (timestamp, limit) => Number.isSafeInteger(timestamp) &&
    timestamp > 0 && at - timestamp >= -5000 && at - timestamp <= limit;
  if (!fresh(state.bookAt, 15000)) return 'book_stale';
  if (!fresh(state.candleAt, 90000)) return 'candle_stale';
  if (!Number.isSafeInteger(state.subscribedAt) || state.subscribedAt <= 0 ||
      at - state.subscribedAt < 60000) return 'warming_up';
  return state.tapeAvailable === true ? 'ready' : 'trades_unavailable';
}

export function createLiveEntryGate({now=Date.now,maxObservationGapMs=5000}={}){
  if(typeof now!=='function'||!Number.isFinite(maxObservationGapMs)||maxObservationGapMs<=0)throw new RangeError('Invalid observation timing');
  let since=null,lastObserved=null;
  function reset(){since=null;lastObserved=null;}
  function observe(state){
    const at=now();
    if(!Number.isSafeInteger(at)||at<=0){reset();return false;}
    if(lastObserved!==null&&(at<lastObserved||at-lastObserved>maxObservationGapMs))reset();
    lastObserved=at;
    const eligible = entryFeedStatus(state, at) === 'ready';
    if(!eligible)reset();
    else if(since===null||at<since)since=at;
    return eligible;
  }
  function allows(candleOpen,state){
    return observe(state)&&Number.isSafeInteger(candleOpen)&&candleOpen>=since&&candleOpen<=now();
  }
  return {reset,observe,allows,observedSince:()=>since};
}
