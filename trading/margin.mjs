// Synthetic isolated 1x margin model; not an exchange liquidation quote.
export function isolatedMargin(position, markPrice, {fee=0, slippage=0, maintenanceRate=.005}={}) {
  const {entry,qty,cost,funding=0,side='long'}=position;
  if (![entry,qty,cost,markPrice,funding,fee,slippage,maintenanceRate].every(Number.isFinite) ||
      Math.min(entry,qty,cost,markPrice)<=0 || fee<0 || fee>.05 || slippage<0 || slippage>.05 ||
      maintenanceRate<0 || maintenanceRate>=.5 || !['long','short'].includes(side)) throw new RangeError('Invalid margin inputs');
  const short=side==='short';
  const a=short ? (1+slippage)*(1+fee) : (1-slippage)*(1-fee);
  const b=short ? cost+qty*entry*(1-fee)+funding : funding;
  const equity=short ? b-qty*markPrice*a : b+qty*markPrice*a;
  const maintenance=qty*markPrice*maintenanceRate;
  const liquidationPrice=Math.max(0,short ? b/(qty*(a+maintenanceRate)) : -b/(qty*(a-maintenanceRate)));
  return {usedMargin:cost, equity, maintenance, liquidationPrice, liquidatable:equity<=maintenance};
}
