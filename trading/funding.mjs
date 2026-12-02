// Positive funding: longs pay shorts. Negative funding reverses the flow.
// Returns signed USDT cash flow, not a fee estimate.
export function fundingCashflow({side,qty,markPrice,rate}) {
 if (!['long','short'].includes(side)||![qty,markPrice,rate].every(Number.isFinite)||qty<=0||markPrice<=0) throw new RangeError('Invalid funding inputs');
 const flow=(side==='short'?1:-1)*qty*markPrice*rate;
 if(!Number.isFinite(flow)) throw new RangeError('Funding overflow');
 return flow;
}
