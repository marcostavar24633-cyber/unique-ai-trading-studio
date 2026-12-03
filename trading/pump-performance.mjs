// Realized-only statistics; not mark-to-market drawdown or time-based Sharpe.
export function pumpPerformance(journal,initialWallet){
 if(!Array.isArray(journal)||!Number.isFinite(initialWallet)||initialWallet<=0)throw new RangeError('Invalid performance input');
 const exits=journal.filter(e=>e.type==='exit');
 let equity=initialWallet,peak=equity,drawdown=0,grossProfit=0,grossLoss=0,previous=-1;
 const symbols=new Map();
 for(const e of exits){
  if(!Number.isFinite(e.net)||!Number.isSafeInteger(e.time)||e.time<previous||typeof e.symbol!=='string'||!e.symbol)throw new Error('Invalid exit event');
  previous=e.time;equity+=e.net;peak=Math.max(peak,equity);
  drawdown=Math.max(drawdown,(peak-equity)/peak);
  grossProfit+=Math.max(0,e.net);grossLoss+=Math.max(0,-e.net);
  const s=symbols.get(e.symbol)??{symbol:e.symbol,trades:0,wins:0,net:0};
  s.trades++;s.wins+=Number(e.net>0);s.net+=e.net;symbols.set(e.symbol,s);
 }
 return {trades:exits.length,realizedNet:grossProfit-grossLoss,grossProfit,grossLoss,
 profitFactor:grossLoss>0?grossProfit/grossLoss:null,
 realizedMaxDrawdown:drawdown,expectancy:exits.length?(grossProfit-grossLoss)/exits.length:null,
 sharpeRatio:null,sharpeReason:'Requires regularly sampled portfolio equity including unrealized PnL',
 symbols:[...symbols.values()].map(s=>({...s,winRate:s.wins/s.trades})).sort((a,b)=>b.net-a.net||a.symbol.localeCompare(b.symbol))};
}
