import {validateHistory} from './candles.mjs';
import {pumpCorrection} from './pump-correction.mjs';

// Single-position research simulation. Not a Bybit cross-margin liquidation model.
export function backtestPump(rows,{duration=300000,pumpBars=12,correctionBars=12,
 pumpPct=10,minRetracement=.25,maxRetracement=.65,initialEquity=1000,
 allocation=.1,leverage=5,fee=.00055,slippage=.0005,target=.04,
 trailing=.02,activation=.02,maintenance=.005}={}){
 validateHistory(rows);
 if(!Number.isSafeInteger(duration)||duration<=0||
 rows.some((r,i)=>r[0]%duration!==0||(i&&r[0]-rows[i-1][0]!==duration))||
 ![pumpBars,correctionBars].every(n=>Number.isSafeInteger(n)&&n>=2&&n<=300)||
 ![initialEquity,allocation,leverage,fee,slippage,target,trailing,activation,maintenance].every(Number.isFinite)||
 initialEquity<=0||allocation<=0||allocation>1||leverage<1||leverage>5||
 fee<0||fee>.05||slippage<0||slippage>.05||target<=0||trailing<=0||trailing>=1||
 activation<=0||maintenance<0||maintenance>=.5) throw new RangeError('Invalid backtest inputs');
 let equity=initialEquity,position=null,pending=null,peakEquity=equity,maxDrawdown=0;
 const trades=[];
 function exit(price,time,reason){
  const fill=price*(1-slippage),gross=(fill-position.entry)*position.qty;
  const costs=position.entryFee+fill*position.qty*fee;
  const net=gross-costs;
  equity+=net;
  trades.push({...position,exit:fill,exitTime:time,reason,net,equity});
  position=null;
 }
 function observe(value){
  peakEquity=Math.max(peakEquity,value);
  maxDrawdown=Math.max(maxDrawdown,(peakEquity-value)/peakEquity);
 }
 for(let i=pumpBars+correctionBars+1;i<rows.length;i++){
  const [time,open,high,low,close]=rows[i];
  if(pending&&!position&&equity>0){
   const entry=open*(1+slippage),qty=equity*allocation*leverage/entry;
   position={entry,qty,entryTime:time,entryFee:entry*qty*fee,high:entry,signalTime:pending.signalTime};
  }
  pending=null;
  if(position){
   const p=position;
   // Account equity approximation; no funding, risk tiers or other positions.
   const liquidation=Math.max(0,(p.entry*p.qty+p.entryFee-equity)/(p.qty*(1-maintenance)));
   const trail=p.high>=p.entry*(1+activation)?p.high*(1-trailing):0;
   const adverse=Math.max(liquidation,trail);
   const tp=p.entry*(1+target);
   if(adverse>0&&low<=adverse){
    observe(equity+(Math.min(open,adverse)-p.entry)*p.qty-p.entryFee);
    exit(Math.min(open,adverse),time,liquidation>=trail?'margin-threshold':'trailing');
   }else if(high>=tp){
    observe(equity+(low-p.entry)*p.qty-p.entryFee);
    exit(tp,time,'target');
   }else{
    observe(equity+(low-p.entry)*p.qty-p.entryFee);
    p.high=Math.max(p.high,high);
   }
  }
  observe(position?equity+(close-position.entry)*position.qty-position.entryFee:equity);
  if(!position&&equity>0&&i<rows.length-1)
   pending=pumpCorrection(rows.slice(Math.max(0,i-pumpBars-correctionBars),i+1),
    {duration,cutoff:time+duration,pumpBars,correctionBars,pumpPct,minRetracement,maxRetracement});
 }
 if(position){exit(rows.at(-1)[4],rows.at(-1)[0]+duration,'end-of-data');observe(equity);}
 return {initialEquity,equity,net:equity-initialEquity,maxDrawdown,trades,
  model:'single-position synthetic account margin; funding and exchange liquidation not modeled'};
}
