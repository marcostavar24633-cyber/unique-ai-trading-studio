export const spotH4Symbols=Object.freeze(['BTCUSDT','SOLUSDT']);
export const H4=4*3600000;
const week=42*H4;
const fee=.001, slip=.0005, freshMs=120000;

export function spotH4EntryConditions({close,fast,slow}){
  return {aboveEma60:close>fast,aboveEma300:close>slow,ema60AboveEma300:fast>slow};
}

export function evaluateSpotH4Signal(symbol,rows,exitSince){
  let fast=rows[0][4],slow=fast,exitSeen=false;
  for(const row of rows.slice(1)){
    fast+=(row[4]-fast)*2/61;
    slow+=(row[4]-slow)*2/301;
    if(row[0]+H4>exitSince&&row[4]<slow)exitSeen=true;
  }
  const close=rows.at(-1)[4];
  return {symbol,close,fast,slow,exitSeen,weekReturn:close/rows.at(-43)[4]-1,eligible:Object.values(spotH4EntryConditions({close,fast,slow})).every(Boolean)};
}

export async function advanceSpotH4Paper({state,cutoff,signals,quote,now=Date.now,entriesPaused=async()=>false}){
  if(cutoff<=state.lastCutoff)return state;
  const next=structuredClone(state);
  if(next.lastCutoff)next.missedCandles+=Math.max(0,(cutoff-next.lastCutoff)/H4-1);
  next.lastCutoff=cutoff;
  next.signals=signals;
  const previous=next.position&&signals.find(s=>s.symbol===next.position.symbol);
  let sold=false;
  if(previous&&previous.exitSeen){
    const {bid}=await quote(previous.symbol), price=bid*(1-slip);
    const gross=next.position.qty*price;
    const proceeds=gross*(1-fee);
    next.cash+=proceeds;
    next.trades.push({side:'SELL',symbol:previous.symbol,price,quotePrice:bid,quantity:next.position.qty,
      feeUsdt:gross*fee,slippageUsdt:next.position.qty*(bid-price),time:now(),pnl:proceeds-next.position.cost});
    next.position=null;
    sold=true;
  }
  if(!next.position){
    const best=signals.filter(s=>s.eligible).sort((a,b)=>b.weekReturn-a.weekReturn||a.symbol.localeCompare(b.symbol))[0];
    const paused=await entriesPaused();
    next.status=paused?'ENTRIES PAUSED':best?'ENTRY WINDOW PASSED':'WAITING FOR SIGNAL';
    if(!paused&&best&&now()-cutoff<=freshMs){
      const {ask}=await quote(best.symbol), price=ask*(1+slip);
      const cost=next.cash*.25;
      if(await entriesPaused())next.status='ENTRIES PAUSED';
      else if(now()-cutoff<=freshMs&&cost>=5){
        const qty=cost*(1-fee)/price;
        next.cash-=cost;
        next.position={symbol:best.symbol,price,qty,cost,time:now()};
        next.trades.push({side:'BUY',symbol:best.symbol,price,quotePrice:ask,quantity:qty,
          feeUsdt:cost*fee,slippageUsdt:(cost/price)*(price-ask),time:next.position.time,cost});
      }else if(cost<5)next.status='BELOW MINIMUM NOTIONAL';
    }
  }
  if(next.position){
    const {bid}=await quote(next.position.symbol);
    next.equity=next.cash+next.position.qty*bid*(1-slip)*(1-fee);
    next.status='POSITION OPEN';
  }else{
    next.equity=next.cash;
    if(sold)next.status='POSITION CLOSED';
  }
  const previousPeak=state.performance?.peakEquity??Math.max(50,state.equity??50);
  const peakEquity=Math.max(previousPeak,next.equity);
  next.performance={
    trackedFrom:state.performance?.trackedFrom??cutoff,
    peakEquity,
    maxDrawdownPct:Math.max(state.performance?.maxDrawdownPct??0,100*(1-next.equity/peakEquity)),
  };

  const bitcoin=signals.find(item=>item.symbol==='BTCUSDT');
  if(bitcoin){
    // Use the closed candle as the reference price and apply the same fee and modeled slippage.
    const reference=next.benchmark??{
      startedAt:cutoff, startingEquity:next.equity,
      cash:50*.75, quantity:50*.25*(1-fee)/(bitcoin.close*(1+slip)),
    };
    const equity=reference.cash+reference.quantity*bitcoin.close*(1-slip)*(1-fee);
    const returnPct=100*(equity/50-1);
    const strategyReturnPct=100*(next.equity/reference.startingEquity-1);
    next.benchmark={...reference,equity,returnPct,strategyReturnPct,excessPct:strategyReturnPct-returnPct};
  }
  next.checkedAt=now();
  next.weekly??=[];
  // Monday 00:00 in Baku is Sunday 20:00 UTC.
  if((cutoff+H4)%week===24*H4&&next.checkedAt-cutoff<=freshMs){
    next.weekly.push({cutoff,equity:next.equity,missedCandles:next.missedCandles,
      benchmarkEquity:next.benchmark?.equity});
  }
  return next;
}

export function spotH4WeeklyReturns(state){
  const weekly=state.weekly??[];
  return weekly.slice(1).flatMap((point,i)=>{
    const prior=weekly[i];
    if(point.cutoff-prior.cutoff!==week||point.missedCandles!==prior.missedCandles)return [];
    const returnPct=100*(point.equity/prior.equity-1);
    const benchmarkReturnPct=point.benchmarkEquity>0&&prior.benchmarkEquity>0
      ?100*(point.benchmarkEquity/prior.benchmarkEquity-1):null;
    return [{weekEnded:new Date(point.cutoff),returnPct,benchmarkReturnPct,
      excessPct:benchmarkReturnPct===null?null:returnPct-benchmarkReturnPct}];
  });
}

export function pairSpotH4Trades({trades,position}){
  let entry=null;
  let previousTime=0;
  const closed=[];
  for(const event of trades){
    const valid=spotH4Symbols.includes(event?.symbol)&&Number.isSafeInteger(event.time)&&
      event.time>0&&event.time<=8.64e15&&Number.isFinite(event.price)&&event.price>0;
    if(!valid)throw Error('Invalid spot H4 trade journal event');
    if(event.time<previousTime)throw Error('Inconsistent spot H4 trade journal sequence');
    previousTime=event.time;
    if(event.side==='BUY'&&!entry&&Number.isFinite(event.cost)&&event.cost>0){
      entry=event;
    }else if(event.side==='SELL'&&entry?.symbol===event.symbol&&Number.isFinite(event.pnl)){
      closed.push({entry,exit:event});
      entry=null;
    }else{
      throw Error('Inconsistent spot H4 trade journal sequence');
    }
  }
  if((entry?.symbol??null)!==(position?.symbol??null))throw Error('Trade journal and open position differ');
  return {closed,openEntry:entry};
}

export function auditSpotH4Ledger(state){
  const {closed,openEntry}=pairSpotH4Trades(state);
  const closeEnough=(actual,expected)=>Number.isFinite(actual)&&
    Math.abs(actual-expected)<=1e-8*Math.max(1,Math.abs(expected));
  let expectedCash=50, realizedPnl=0;
  const issues=[];
  for(const {entry,exit} of closed){
    const quantity=entry.cost*(1-fee)/entry.price;
    const netPnl=quantity*exit.price*(1-fee)-entry.cost;
    if(!closeEnough(exit.pnl,netPnl)){
      issues.push({code:'CLOSED PNL MISMATCH',time:new Date(exit.time),recorded:exit.pnl,expected:netPnl});
    }
    expectedCash+=netPnl;
    realizedPnl+=netPnl;
  }
  if(openEntry){
    const {position}=state;
    const quantity=openEntry.cost*(1-fee)/openEntry.price;
    if(!closeEnough(position.cost,openEntry.cost)||!closeEnough(position.price,openEntry.price)||
       !closeEnough(position.qty,quantity)||position.time!==openEntry.time){
      issues.push({code:'OPEN POSITION MISMATCH',symbol:position.symbol});
    }
    expectedCash-=openEntry.cost;
  }
  if(!closeEnough(state.cash,expectedCash)){
    issues.push({code:'CASH MISMATCH',recorded:state.cash,expected:expectedCash});
  }
  if(!state.position&&!closeEnough(state.equity,expectedCash)){
    issues.push({code:'EQUITY MISMATCH',recorded:state.equity,expected:expectedCash});
  }
  return {ok:issues.length===0,issues,closedTrades:closed.length,openSymbol:openEntry?.symbol??null,
    cash:state.cash,expectedCash,realizedPnl};
}
