// Research-only shared collateral model. Not Bybit UTA liquidation logic.
export function crossMarginSnapshot({wallet,positions,fee=.00055,leverage=5}){
 if(!Number.isFinite(wallet)||wallet<0||!Array.isArray(positions)||
 !Number.isFinite(fee)||fee<0||fee>.05||!Number.isFinite(leverage)||leverage<1||leverage>5)
 throw new RangeError('Invalid account');
 const symbols=new Set();
 let unrealized=0,notional=0,initialMargin=0,maintenance=0,closeFees=0;
 for(const p of positions){
  const {symbol,side,entry,mark,qty,maintenanceRate=.005}=p;
  if(typeof symbol!=='string'||!symbol||symbols.has(symbol)||!['long','short'].includes(side)||
   ![entry,mark,qty,maintenanceRate].every(Number.isFinite)||Math.min(entry,mark,qty)<=0||
   maintenanceRate<0||maintenanceRate>=.5) throw new RangeError('Invalid position');
  symbols.add(symbol);
  const value=mark*qty;
  unrealized+=(mark-entry)*qty*(side==='long'?1:-1);
  notional+=value;
  initialMargin+=value/leverage;
  maintenance+=value*maintenanceRate;
  closeFees+=value*fee;
 }
 const equity=wallet+unrealized,required=maintenance+closeFees;
 return {equity,unrealized,notional,initialMargin,maintenance,closeFees,
  available:Math.max(0,equity-initialMargin-closeFees),
  effectiveLeverage:equity>0?notional/equity:null,
  marginRatio:equity>0?required/equity:null,
  liquidatable:positions.length>0&&equity<=required};
}
