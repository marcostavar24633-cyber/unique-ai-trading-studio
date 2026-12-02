// Evaluate only on completed candles; activate the returned stop on the next candle.
export function protectiveStop(position, close, {fee=0,slippage=0,breakEvenR=1,trailR=2,trailDistanceR=1}={}) {
  const {entry,stop,qty,side='long',funding=0,initialStop=stop}=position;
  if (![entry,stop,qty,close,funding,initialStop,fee,slippage,breakEvenR,trailR,trailDistanceR].every(Number.isFinite) ||
      Math.min(entry,stop,qty,close,initialStop,breakEvenR,trailR,trailDistanceR)<=0 ||
      fee<0 || fee>.05 || slippage<0 || slippage>.05 || !['long','short'].includes(side)) throw new RangeError('Invalid protective stop inputs');
  const short=side==='short', direction=short?-1:1;
  const risk=direction*(entry-initialStop);
  if (risk<=0) throw new RangeError('Invalid initial stop');
  const gain=direction*(close-entry)/risk;
  const be=short ? (entry*(1-fee)+funding/qty)/((1+slippage)*(1+fee)) : (entry*(1+fee)-funding/qty)/((1-slippage)*(1-fee));
  let next=stop;
  const tighten=value=>{if(value>0 && direction*(close-value)>0 && direction*(value-next)>0) next=value;};
  if(gain>=breakEvenR) tighten(be);
  if(gain>=trailR) tighten(close-direction*trailDistanceR*risk);
  return next;
}
