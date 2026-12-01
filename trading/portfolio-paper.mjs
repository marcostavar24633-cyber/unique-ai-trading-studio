import {sizeLong,validateConfig} from './risk.mjs';
import {defaults} from './paper.mjs';
import {assessPortfolio} from './portfolio-risk.mjs';
import {validateHistory} from './candles.mjs';

// Research simulator: synchronized Spot USDT candle batches only.
// Signals and correlations must be known at candle open. Stop wins ambiguous intrabar fills.
export function createPortfolioPaper(options={}){
  const config={...defaults,...options};
  validateConfig(config);
  const {fee,slippage}=config;
  let cash=config.balance,lastTime=-1,peak=cash,maxDrawdown=0,halted=false,killSwitch=false;
  let dayStart=cash,weekStart=cash,dailyHalted=false,weeklyHalted=false;
  const positions=new Map(),journal=[];
  const day=t=>Math.floor(t/86400000),week=t=>Math.floor((day(t)+3)/7);
  const net=(p,q)=>p*q*(1-slippage)*(1-fee);
  const equity=()=>cash+[...positions.values()].reduce((sum,p)=>sum+net(p.mark,p.qty),0);
  function step({time,bars,signals={},correlations=null,allowEntry=false}={}){
    if(!Number.isSafeInteger(time)||time<=lastTime||time<1||!bars||typeof bars!=='object'||Array.isArray(bars))throw new RangeError('Invalid portfolio batch');
    const symbols=Object.keys(bars).sort();
    if(!symbols.length||symbols.length>30||!symbols.every(s=>/^[A-Z0-9]{2,26}USDT$/.test(s)))throw new RangeError('Invalid spot universe');
    for(const symbol of symbols){
      const row=bars[symbol];
      validateHistory([row]);
      if(row[0]!==time)throw new RangeError('Unsynchronized portfolio bars');
    }
    for(const symbol of positions.keys())if(!Object.hasOwn(bars,symbol))throw new RangeError('Missing open-position candle');
    const previousEquity=equity();
    if(lastTime<0||day(time)!==day(lastTime)){dayStart=previousEquity;dailyHalted=false;}
    if(lastTime<0||week(time)!==week(lastTime)){weekStart=previousEquity;weeklyHalted=false;}
    const decisions=[];
    // Opening marks only. Do not fund new orders with proceeds from later intrabar exits.
    for(const [symbol,p] of positions)p.mark=bars[symbol][1];
    function markRisk(){
      const value=equity();
      peak=Math.max(peak,value);
      maxDrawdown=Math.max(maxDrawdown,(peak-value)/peak);
      halted||=maxDrawdown>=config.drawdown;
      dailyHalted||=dayStart>0&&(dayStart-value)/dayStart>=config.dailyLoss;
      weeklyHalted||=weekStart>0&&(weekStart-value)/weekStart>=config.weeklyLoss;
    }
    markRisk();
    for(const symbol of symbols){
      const signal=Object.hasOwn(signals,symbol)?signals[symbol]:null;
      if(!signal||positions.has(symbol))continue;
      if(allowEntry!==true||halted||killSwitch||dailyHalted||weeklyHalted){
        decisions.push({symbol,allowed:false,reasons:['ENTRY_BLOCKED']});continue;
      }
      const distance=signal.risk;
      if(!Number.isFinite(distance)||distance<=0){decisions.push({symbol,allowed:false,reasons:['INVALID_SIGNAL']});continue;}
      const order=sizeLong(cash,bars[symbol][1],distance,config);
      if(!order||!Object.values(order).every(Number.isFinite)||order.cost>cash+1e-8){
        decisions.push({symbol,allowed:false,reasons:['INSUFFICIENT_CAPITAL']});continue;
      }
      // A position already beyond its stop at the open blocks new risk until resolved.
      const existing=[...positions.values()].map(p=>({category:'spot',symbol:p.symbol,qty:p.qty,price:p.mark,stop:p.stop}));
      if(existing.some(p=>p.price<=p.stop)){decisions.push({symbol,allowed:false,reasons:['PENDING_PROTECTIVE_EXIT']});continue;}
      const candidate={category:'spot',symbol,qty:order.qty,price:order.cost/order.qty,stop:net(order.stop,1)};
      let risk;
      try{
        risk=assessPortfolio({equity:equity(),positions:existing.map(p=>({...p,stop:net(p.stop,1)})),candidate,correlations,now:time,
          maxRisk:config.maxRisk,maxCorrelatedRisk:config.maxCorrelatedRisk,threshold:config.threshold,maxAgeMs:config.maxAgeMs});
      }catch{decisions.push({symbol,allowed:false,reasons:['INVALID_PORTFOLIO_RISK']});continue;}
      decisions.push({symbol,allowed:risk.allowed,reasons:risk.reasons});
      if(!risk.allowed)continue;
      cash=Math.max(0,cash-order.cost);
      positions.set(symbol,{...order,symbol,entryTime:time,mark:bars[symbol][1]});
      markRisk();
    }
    for(const [symbol,p] of positions){
      const [,open,high,low,close]=bars[symbol];
      let price=null,reason=null;
      if(open<=p.stop){price=open;reason='STOP_GAP';}
      else if(open>=p.target){price=p.target;reason='TARGET';}
      else if(low<=p.stop){price=p.stop;reason='STOP';}
      else if(high>=p.target){price=p.target;reason='TARGET';}
      if(price!==null){
        const proceeds=net(price,p.qty);
        cash+=proceeds;
        journal.push({...p,exitTime:time,exitPrice:price*(1-slippage),pnl:proceeds-p.cost,reason});
        positions.delete(symbol);
      }else p.mark=close;
    }
    lastTime=time;markRisk();
    return decisions;
  }
  function snapshot(){return structuredClone({cash,equity:equity(),lastTime,peak,maxDrawdown,halted,killSwitch,dailyHalted,weeklyHalted,positions:[...positions.values()],journal});}
  return {step,snapshot,setKillSwitch(value){if(typeof value!=='boolean')throw new TypeError('Expected boolean');killSwitch=value;}};
}
