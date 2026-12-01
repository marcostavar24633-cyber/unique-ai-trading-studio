import {assessPortfolio} from './portfolio-risk.mjs';

// Context must describe the portfolio at the proposed order's opening time.
// No network calls or future candle data are used by the synchronous policy.
export function createPortfolioApproval({symbol,getContext,fee=0.001,slippage=0.0005,onDecision=()=>{}}={}){
  if(typeof symbol!=='string'||! /^[A-Z0-9]{2,30}$/.test(symbol)||typeof getContext!=='function'||typeof onDecision!=='function'||
    ![fee,slippage].every(x=>Number.isFinite(x)&&x>=0&&x<=0.05))throw new RangeError('Invalid portfolio approval configuration');
  return order=>{
    let decision;
    try{
      if(!order||!Number.isSafeInteger(order.time)||order.time<=0||![order.entry,order.stop,order.qty,order.cost].every(x=>Number.isFinite(x)&&x>0)||order.stop>=order.entry)throw new RangeError('Invalid proposed order');
      const context=getContext(order.time);
      if(!context||context.asOf!==order.time||context.category!=='spot')throw new RangeError('Missing opening portfolio context');
      const {equity,positions,correlations,maxAgeMs,maxRisk,maxCorrelatedRisk,threshold}=context;
      // Use effective entry cost and net stop proceeds to include modeled fees and slippage.
      const candidate={category:'spot',symbol,qty:order.qty,price:order.cost/order.qty,stop:order.stop*(1-slippage)*(1-fee)};
      decision=assessPortfolio({equity,positions,candidate,correlations,now:order.time,maxAgeMs,maxRisk,maxCorrelatedRisk,threshold});
    }catch{
      decision={allowed:false,reasons:['PORTFOLIO_CONTEXT_INVALID']};
    }
    try{onDecision(structuredClone(decision));}catch{return false;}
    return decision.allowed===true;
  };
}
