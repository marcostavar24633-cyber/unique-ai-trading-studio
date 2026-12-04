import {longEntryPrices,sizeLong,validateConfig} from './risk.mjs';
import {defaults} from './paper.mjs';
import {assessPortfolio} from './portfolio-risk.mjs';
import {validateHistory} from './candles.mjs';

// Research simulator: synchronized Spot USDT candle batches only.
// Signals and correlations must be known at candle open. Stop wins ambiguous intrabar fills.
export function createPortfolioPaper(options={},checkpoint){
  const config={...defaults,...options};
  validateConfig(config);
  const {fee,slippage}=config;
  let cash=config.balance,lastTime=-1,peak=cash,maxDrawdown=0,halted=false,killSwitch=false;
  let dayStart=cash,weekStart=cash,dailyHalted=false,weeklyHalted=false;
  const positions=new Map(),journal=[];
  const day=t=>Math.floor(t/86400000),week=t=>Math.floor((day(t)+3)/7);
  const net=(p,q)=>p*q*(1-slippage)*(1-fee);
  const equity=()=>cash+[...positions.values()].reduce((sum,p)=>sum+net(p.mark,p.qty),0);
  const configKeys=['balance','fee','slippage','risk','exposure','drawdown','dailyLoss','weeklyLoss','maxRisk','maxCorrelatedRisk','threshold','maxAgeMs'];
  const savedConfig=Object.fromEntries(configKeys.filter(k=>config[k]!==undefined).map(k=>[k,config[k]]));
  function restore(raw){
    const state=structuredClone(raw);
    const fail=()=>{throw new RangeError('Invalid portfolio checkpoint');};
    if(!state||state.version!==1||!state.config||configKeys.some(k=>state.config[k]!==savedConfig[k]))fail();
    if(!['cash','peak','maxDrawdown','dayStart','weekStart'].every(k=>Number.isFinite(state[k])&&state[k]>=0)||state.peak<=0||state.maxDrawdown>1||
      !Number.isSafeInteger(state.lastTime)||state.lastTime< -1||
      !['halted','killSwitch','dailyHalted','weeklyHalted'].every(k=>typeof state[k]==='boolean')||
      !Array.isArray(state.positions)||state.positions.length>30||!Array.isArray(state.journal))fail();
    function validPosition(p){
      return p&&typeof p.symbol==='string'&&/^[A-Z0-9]{2,26}USDT$/.test(p.symbol)&&
        ['entry','stop','target','qty','cost','mark'].every(k=>Number.isFinite(p[k])&&p[k]>0)&&
        p.stop<p.entry&&p.target>p.entry&&Number.isSafeInteger(p.entryTime)&&p.entryTime>0&&p.entryTime<=state.lastTime&&
        Math.abs(p.cost-p.entry*p.qty*(1+fee))<=Math.max(1e-8,p.cost*1e-10)&&
        (p.requestedQty===undefined||(Number.isFinite(p.requestedQty)&&p.requestedQty>=p.qty));
    }
    if(!state.positions.every(validPosition)||new Set(state.positions.map(p=>p.symbol)).size!==state.positions.length||
      !state.journal.every(p=>validPosition(p)&&Number.isSafeInteger(p.exitTime)&&p.exitTime>=p.entryTime&&p.exitTime<=state.lastTime&&
        Number.isFinite(p.exitPrice)&&p.exitPrice>0&&Number.isFinite(p.pnl)&&['STOP','STOP_GAP','TARGET'].includes(p.reason)&&
        Math.abs(p.pnl-(p.exitPrice*p.qty*(1-fee)-p.cost))<=Math.max(1e-8,p.cost*1e-10)))fail();
    const expectedCash=config.balance+state.journal.reduce((sum,p)=>sum+p.pnl,0)-state.positions.reduce((sum,p)=>sum+p.cost,0);
    const expectedEquity=state.cash+state.positions.reduce((sum,p)=>sum+net(p.mark,p.qty),0);
    if(!Number.isFinite(expectedCash)||!Number.isFinite(expectedEquity)||Math.abs(expectedCash-state.cash)>Math.max(1e-7,Math.abs(expectedCash)*1e-9)||
      expectedEquity>state.peak+Math.max(1e-7,state.peak*1e-9)||
      (state.lastTime===-1&&(state.positions.length||state.journal.length)))fail();
    ({cash,lastTime,peak,maxDrawdown,halted,killSwitch,dayStart,weekStart,dailyHalted,weeklyHalted}=state);
    for(const p of state.positions)positions.set(p.symbol,p);
    journal.push(...state.journal);
  }
  if(checkpoint!==undefined)restore(checkpoint);
  function step({time,bars,signals={},correlations=null,allowEntry=false,openingLiquidity}={}){
    if(!Number.isSafeInteger(time)||time<=lastTime||time<1||!bars||typeof bars!=='object'||Array.isArray(bars))throw new RangeError('Invalid portfolio batch');
    const symbols=Object.keys(bars).sort();
    if(!symbols.length||symbols.length>30||!symbols.every(s=>/^[A-Z0-9]{2,26}USDT$/.test(s)))throw new RangeError('Invalid spot universe');
    for(const symbol of symbols){
      const row=bars[symbol];
      validateHistory([row]);
      if(row[0]!==time)throw new RangeError('Unsynchronized portfolio bars');
    }
    for(const symbol of positions.keys())if(!Object.hasOwn(bars,symbol))throw new RangeError('Missing open-position candle');
    const liquidity=openingLiquidity===undefined?null:openingLiquidity;
    if(openingLiquidity!==undefined&&(!liquidity||typeof liquidity!=='object'||Array.isArray(liquidity)||
      Object.entries(liquidity).some(([symbol,qty])=>!Object.hasOwn(bars,symbol)||!Number.isFinite(qty)||qty<0)))
      throw new RangeError('Invalid opening liquidity');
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
    // Keep entries blocked for this batch until positions through their stops are settled.
    const pendingProtectiveExit=[...positions.values()].some(position=>position.mark<=position.stop);
    for(const symbol of symbols){
      const signal=Object.hasOwn(signals,symbol)?signals[symbol]:null;
      if(!signal||positions.has(symbol))continue;
      if(allowEntry!==true||halted||killSwitch||dailyHalted||weeklyHalted){
        const reasons=['ENTRY_BLOCKED'];
        if(dailyHalted)reasons.push('DAILY_LOSS_LIMIT');
        if(weeklyHalted)reasons.push('WEEKLY_LOSS_LIMIT');
        decisions.push({symbol,allowed:false,reasons});continue;
      }
      if(pendingProtectiveExit){decisions.push({symbol,allowed:false,reasons:['PENDING_PROTECTIVE_EXIT']});continue;}
      const distance=signal.risk;
      if(!Number.isFinite(distance)||distance<=0){decisions.push({symbol,allowed:false,reasons:['INVALID_SIGNAL']});continue;}
      const open=bars[symbol][1];
      const order=sizeLong(cash,open,distance,config);
      if(!order||!Object.values(order).every(Number.isFinite)||order.cost>cash+1e-8){
        const {stop}=longEntryPrices(open,distance,slippage);
        const reason=Number.isFinite(stop)&&stop>=open?'STOP_REACHED_AT_OPEN':'INSUFFICIENT_CAPITAL';
        decisions.push({symbol,allowed:false,reasons:[reason]});continue;
      }
      const requestedQty=order.qty;
      if(liquidity){
        const available=Object.hasOwn(liquidity,symbol)?liquidity[symbol]:0;
        order.qty=Math.min(requestedQty,available);
        order.cost=order.qty*(order.entry*(1+fee));
        if(!(order.qty>0&&order.cost>0)){
          decisions.push({symbol,allowed:false,reasons:['NO_OPENING_LIQUIDITY'],
            execution:{requestedQty,filledQty:0,cancelledQty:requestedQty}});continue;
        }
      }
      const existing=[...positions.values()].map(p=>({category:'spot',symbol:p.symbol,qty:p.qty,price:p.mark,stop:p.stop}));
      const candidate={category:'spot',symbol,qty:order.qty,price:order.cost/order.qty,stop:net(order.stop,1)};
      let risk;
      try{
        risk=assessPortfolio({equity:equity(),positions:existing.map(p=>({...p,stop:net(p.stop,1)})),candidate,correlations,now:time,
          maxRisk:config.maxRisk,maxCorrelatedRisk:config.maxCorrelatedRisk,threshold:config.threshold,maxAgeMs:config.maxAgeMs});
      }catch{decisions.push({symbol,allowed:false,reasons:['INVALID_PORTFOLIO_RISK']});continue;}
      const execution=liquidity&&risk.allowed?{requestedQty,filledQty:order.qty,cancelledQty:requestedQty-order.qty}:null;
      decisions.push({symbol,allowed:risk.allowed,reasons:risk.reasons,...(execution?{execution}:{})});
      if(!risk.allowed)continue;
      cash=Math.max(0,cash-order.cost);
      positions.set(symbol,{...order,symbol,entryTime:time,mark:open,...(execution?{requestedQty}:{})});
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
  function save(){return structuredClone({version:1,config:savedConfig,cash,lastTime,peak,maxDrawdown,halted,killSwitch,dayStart,weekStart,dailyHalted,weeklyHalted,positions:[...positions.values()],journal});}
  return {step,snapshot,save,setKillSwitch(value){if(typeof value!=='boolean')throw new TypeError('Expected boolean');killSwitch=value;}};
}
