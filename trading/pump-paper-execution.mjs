import {stressCrossMargin} from './cross-margin-stress.mjs';
import {crossMarginSnapshot} from './cross-margin-research.mjs';

// Virtual fills only, using explicitly supplied timestamped quotes.
export function executePumpPaper(state,plan,quotes,{now,fee=.00055,slippage=.0005,target=.04,trailing=.02,activation=.02,maxAge=30000}={}){
 if(!Number.isSafeInteger(now)||!Number.isSafeInteger(maxAge)||maxAge<0||
 ![fee,slippage,target,trailing,activation].every(Number.isFinite)||fee<0||fee>.05||slippage<0||slippage>.05||
 target<=0||trailing<=0||trailing>=1||activation<=0||
 !Array.isArray(state.positions)||!Array.isArray(state.journal)||!Array.isArray(plan.accepted)||
 !Number.isFinite(state.wallet)||(state.wallet<0&&!state.halted)||!quotes||typeof quotes!=='object'||
 (state.lastTime!==undefined&&now<=state.lastTime)) throw new RangeError('Invalid paper cycle');
 let wallet=state.wallet;
 if(state.positions.some(p=>p.side!=='long'||!Number.isFinite(p.entryFee)||p.entryFee<0)) throw new RangeError('Invalid paper position');
 const positions=[],journal=[...state.journal],rejected=[];
 const quote=symbol=>{
  const q=Object.hasOwn(quotes,symbol)?quotes[symbol]:null;
  if(!q||!Number.isFinite(q.price)||q.price<=0||!Number.isSafeInteger(q.time)||q.time>now||now-q.time>maxAge)
   throw new Error('Missing or stale quote: '+symbol);
  return q.price;
 };
 for(const p of state.positions){
  const mark=quote(p.symbol);
  positions.push({...p,mark,high:Math.max(p.high??p.entry,mark)});
 }
 const snapshot=()=>crossMarginSnapshot({wallet:Math.max(0,wallet),positions,fee,leverage:5});
 const marginExit=snapshot().liquidatable;
 for(let i=positions.length-1;i>=0;i--){
  const p=positions[i];
  const reason=marginExit?'margin-threshold':p.mark>=p.entry*(1+target)?'target':
   p.high>=p.entry*(1+activation)&&p.mark<=p.high*(1-trailing)?'trailing':null;
  if(!reason)continue;
  const fill=p.mark*(1-slippage),exitFee=fill*p.qty*fee;
  const pnl=(fill-p.entry)*p.qty-exitFee;
  wallet+=pnl;
  journal.push({type:'exit',symbol:p.symbol,time:now,fill,reason,fundingNet:p.fundingNet??0,net:pnl-p.entryFee+(p.fundingNet??0)});
  positions.splice(i,1);
 }
 for(const s of plan.accepted){
  if(state.halted||marginExit||wallet<=0||positions.length>=3||positions.some(p=>p.symbol===s.symbol)||
   journal.some(e=>e.type==='entry'&&e.symbol===s.symbol&&e.signalTime===s.signalTime)||
   !Number.isSafeInteger(s.signalTime)||s.signalTime>now||now-s.signalTime>300000||
   !Number.isFinite(s.qty)||s.qty<=0){rejected.push({symbol:s.symbol,reason:'entry-blocked'});continue;}
  const mark=quote(s.symbol),entry=mark*(1+slippage),entryFee=entry*s.qty*fee;
  if(snapshot().available<entry*s.qty/5+2*entryFee||wallet<entryFee){rejected.push({symbol:s.symbol,reason:'margin'});continue;}
  const candidate={symbol:s.symbol,side:'long',entry,mark,qty:s.qty,high:entry,entryFee};
  const risk=stressCrossMargin({wallet:wallet-entryFee,positions:[...positions,candidate],fee,leverage:5},{shocks:[.1]});
  const current=snapshot();
  if(risk.baseline.liquidatable||risk.worst.liquidatable||current.equity<=0||
     (current.equity-risk.worst.equity)/current.equity>.2){
   rejected.push({symbol:s.symbol,reason:'execution-stress'});continue;
  }
  wallet-=entryFee;
  positions.push(candidate);
  journal.push({type:'entry',symbol:s.symbol,time:now,signalTime:s.signalTime,fill:entry,qty:s.qty,fee:entryFee});
 }
 return {...state,wallet,positions,journal,rejected,lastTime:now,halted:!!state.halted||marginExit||wallet<=0,mode:'paper-only'};
}
